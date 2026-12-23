import { createStorageClient } from "pgbucket";
import { createRealtimeClient } from "pgchannel";
import { createSearchClient } from "rowseek";
import { APP_URL, BUCKET, env, GATEWAY_URL, INDEX } from "./config";

const WAIT_MS = 30_000;
const say = (line: string) => process.stdout.write(`${line}\n`);

function expect(isTrue: boolean, message: string): asserts isTrue {
  if (!isTrue) throw new Error(`Not as expected: ${message}`);
}

async function post<Answer>(
  path: string,
  body: object,
  token?: string,
): Promise<Answer> {
  const answer = await fetch(`${APP_URL}${path}`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...(token && { authorization: `Bearer ${token}` }),
    },
    body: JSON.stringify(body),
  });
  if (!answer.ok) throw new Error(`${path} answered ${answer.status}`);
  return (await answer.json()) as Answer;
}

const within = <T>(work: Promise<T>, what: string): Promise<T> =>
  Promise.race([
    work,
    new Promise<never>((_, reject) =>
      setTimeout(
        () => reject(new Error(`No ${what} in time`)),
        WAIT_MS,
      ).unref(),
    ),
  ]);

const user = `alice-${crypto.randomUUID().slice(0, 8)}`;
const { token } = await post<{ token: string }>("/sign-in", { name: user });
say(`1. ${user} signed in: one token for every module`);

const apiKey = env("PUBLISHABLE_KEY");
const accessToken = async () => token;
const realtime = createRealtimeClient({
  url: GATEWAY_URL,
  apiKey,
  accessToken,
});
const storage = createStorageClient({ url: GATEWAY_URL, apiKey, accessToken });
const search = createSearchClient({
  url: `${GATEWAY_URL}/search`,
  accessToken,
});

const inserted = Promise.withResolvers<Readonly<Record<string, unknown>>>();
const counted = Promise.withResolvers<Readonly<Record<string, unknown>>>();
const live = Promise.withResolvers<void>();
const table = { schema: "public", table: "notes" };
realtime
  .channel(`notes:${user}`, { config: { private: true } })
  .on("postgres_changes", { event: "INSERT", ...table }, (change) =>
    inserted.resolve(change.new),
  )
  .on("postgres_changes", { event: "UPDATE", ...table }, (change) =>
    counted.resolve(change.new),
  )
  .on("system", {}, ({ status, message }) => {
    if (status === "ok") live.resolve();
    else live.reject(new Error(message));
  })
  .subscribe((state, error) => {
    if (error) live.reject(new Error(`${state}: ${error.message}`));
  });
await within(live.promise, "live channel");

const note = await post<{ id: string }>(
  "/notes",
  { title: "Harbour repair", body: "Ask for a second quote before March" },
  token,
);
const arrived = await within(inserted.promise, "live row");
expect(String(arrived.id) === String(note.id), "the row that arrived");
say(`2. pgchannel: note ${note.id} arrived live`);

const path = `${user}/quote.txt`;
await storage
  .from(BUCKET)
  .upload(path, new Blob(["1200 euro"], { type: "text/plain" }));
const link = await storage.from(BUCKET).createSignedUrl(path);
const file = await (await fetch(link.url)).text();
expect(file === "1200 euro", "the file behind the signed link");
say(`3. pgbucket: ${path} uploaded and read back through a signed link`);

const query = { mode: "keyword", text: "quotes" } as const;
const deadline = Date.now() + WAIT_MS;
let hits = (await search.query(INDEX, query)).data;
while (!hits.length && Date.now() < deadline) {
  await Bun.sleep(200);
  hits = (await search.query(INDEX, query)).data;
}
expect(hits.length === 1, "one hit");
expect(hits[0]?.row.title === "Harbour repair", "the note in the results");
say(`4. rowseek: "${query.text}" found "${hits[0].row.title}"`);

await post(`/notes/${note.id}/count`, {}, token);
const updated = await within(counted.promise, "result of the workflow");
expect(updated.words === 7, "the number of words");
say(
  `5. durarun: the workflow counted ${updated.words} words, and the change arrived live`,
);

const other = await post<{ token: string }>("/sign-in", {
  name: `bob-${crypto.randomUUID()}`,
});
const bob = { accessToken: async () => other.token };
const bobSearch = createSearchClient({ url: `${GATEWAY_URL}/search`, ...bob });
const bobStorage = createStorageClient({ url: GATEWAY_URL, apiKey, ...bob });
const seen = (await bobSearch.query(INDEX, query)).data;
expect(seen.length === 0, "nothing for another user");
const stolen = await bobStorage
  .from(BUCKET)
  .createSignedUrl(path)
  .then(
    () => true,
    () => false,
  );
expect(!stolen, "no link for another user");
say("6. Another user finds neither the note nor the file");

await realtime.disconnect();
