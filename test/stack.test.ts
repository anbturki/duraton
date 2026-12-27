import { afterEach, expect, test } from "bun:test";
import { createHash, createHmac, generateKeyPairSync, sign } from "node:crypto";
import { cp, rm } from "node:fs/promises";
import { join } from "node:path";
import { parseEnv } from "node:util";
import index from "../registry/index.json";
import rowseek from "../registry/modules/rowseek.json";
import rowsignin from "../registry/modules/rowsignin.json";
import { newFolder, REPOSITORY, run, tool } from "./run";

const UP = ["docker", "compose", "up", "-d", "--wait"];
const EXAMPLE = join(REPOSITORY, "examples/notes");
const STARTED = "The app is at";
const PASSWORD = "a quiet harbour at dawn";
const EMAIL_WAIT_MS = 15_000;
const START_WAIT_MS = 120_000;
/** rowdoor answers 404 for a new table until it has read the schema again. */
const NEW_TABLE_WAIT_MS = 15_000;

/** Each module's own address, called with its server key. */
const ALONE = {
  durarun: {
    url: "http://127.0.0.1:3835/workflows/v1/runs",
    key: "DURARUN_API_KEY",
  },
  pgchannel: { url: "http://127.0.0.1:3832/readyz", key: "SECRET_KEY" },
  pgbucket: {
    url: "http://127.0.0.1:3833/storage/v1/bucket",
    key: "SECRET_KEY",
  },
  rowseek: { url: "http://127.0.0.1:3834/v1/indexes", key: "SECRET_KEY" },
  rowdoor: { url: "http://127.0.0.1:3851/readyz", key: "SECRET_KEY" },
  rowhook: {
    url: "http://127.0.0.1:3981/webhooks/v1/events",
    key: "SECRET_KEY",
  },
  modelwicket: {
    url: "http://127.0.0.1:3880/v1/admin/providers",
    key: "MODELWICKET_ADMIN_KEY",
  },
  askseal: {
    url: "http://127.0.0.1:3871/v1/environments",
    key: "ASKSEAL_ADMIN_KEY",
  },
  fnporch: {
    url: "http://127.0.0.1:3991/v1/functions",
    key: "FNPORCH_ADMIN_KEY",
  },
  mailwicket: {
    url: "http://127.0.0.1:3860/v1/admin/providers",
    key: "MAILWICKET_ADMIN_KEY",
  },
  pgtally: {
    url: "http://127.0.0.1:3430/v1/admin/meters",
    key: "PGTALLY_ADMIN_KEY",
  },
  faultlamp: {
    url: "http://127.0.0.1:3480/v1/admin/keys",
    key: "FAULTLAMP_ADMIN_KEY",
  },
  panehatch: { url: "http://127.0.0.1:3490/readyz", key: "PANEHATCH_PASSWORD" },
  rowpast: { url: "http://127.0.0.1:3440/v1/tables", key: "SECRET_KEY" },
  agentporch: {
    url: "http://127.0.0.1:3741/v1/runs",
    key: "AGENTPORCH_APP_KEY",
  },
} as const;

const SIGN_IN = {
  url: "http://127.0.0.1:3840/auth/v1/admin/users",
  key: "ROWSIGNIN_ADMIN_KEY",
} as const;

let cleanUp = async () => {};
afterEach(() => cleanUp());

async function expectDone(folder: string, command: readonly string[]) {
  const ran = await run(folder, command);
  if (ran.code === 0) return ran.output;
  const logs = await logsOfFailed(folder);
  throw new Error(`${command.join(" ")}\n${ran.output}\n${logs}`);
}

/** What the containers that failed said, and Postgres, with the values of `.env` masked. */
async function logsOfFailed(folder: string) {
  const format = "{{.Service}} {{.ExitCode}} {{.Health}}";
  const list = ["docker", "compose", "ps", "-a", "--format", format];
  const failed = (await run(folder, list)).output
    .split("\n")
    .map((line) => /^([a-z0-9-]+) (\d+) (\w*)$/.exec(line) ?? [])
    .filter(([, , code, health]) => code !== "0" || health === "unhealthy")
    .flatMap(([, service]) => service ?? []);
  const services = new Set([...failed, "postgres"]);
  const logs = ["docker", "compose", "logs", "--tail", "40", ...services];
  const { output } = await run(folder, logs);
  const values = parseEnv(await Bun.file(join(folder, ".env")).text());
  return Object.values(values)
    .filter((value) => value !== undefined && value.length >= 16)
    .reduce<string>(
      (text, value = "") => text.replaceAll(value, "***"),
      output,
    );
}

async function project() {
  const made = await newFolder();
  cleanUp = async () => {
    await run(made.folder, [
      "docker",
      "compose",
      "down",
      "-v",
      "--remove-orphans",
      "-t",
      "5",
    ]);
    await made.remove();
  };
  expect((await tool(made.folder, ["init"])).code).toBe(0);
  return made;
}

async function add(folder: string, ...names: string[]) {
  const added = await tool(folder, ["add", ...names, "--yes"]);
  expect(added.output).toContain("Done.");
}

async function call(folder: string, url: string, key: string) {
  const env = parseEnv(await Bun.file(join(folder, ".env")).text());
  const secret = env[key] ?? "";
  return fetch(url, {
    headers: { apikey: secret, authorization: `Bearer ${secret}` },
  });
}

for (const [name, { url, key }] of Object.entries({
  ...ALONE,
  rowsignin: SIGN_IN,
})) {
  test(`${name} runs alone`, async () => {
    const { folder } = await project();
    await add(folder, name);
    await expectDone(folder, UP);
    expect((await call(folder, url, key)).status).toBe(200);
  });
}

/** One call to each module, and one through the gateway that reads a table of the project. */
async function useEveryModule(folder: string) {
  await runExample(folder);
  for (const { url, key } of Object.values(ALONE)) {
    const { status } = await call(folder, url, key);
    expect({ url, status }).toEqual({ url, status: 200 });
  }
  const read = () =>
    call(
      folder,
      "http://127.0.0.1:3830/rest/v1/notes?select=title",
      "SECRET_KEY",
    );
  const until = Date.now() + NEW_TABLE_WAIT_MS;
  let notes = await read();
  while (notes.status === 404 && Date.now() < until) {
    await Bun.sleep(500);
    notes = await read();
  }
  expect(notes.status).toBe(200);
  expect(await notes.json()).not.toBeEmpty();
}

/** An access rule that calls a function which names its table without a schema, as people write them. */
const HELPER_RULE = `
create table public.channel_kinds (prefix text primary key);
insert into public.channel_kinds values ('notes:');
create function public.is_known(topic text) returns boolean language sql stable security definer
  as $f$ select exists (select from channel_kinds where starts_with(topic, prefix)) $f$;
alter policy own_notes_channel on realtime.messages
  using (public.is_known(realtime.topic()) and realtime.topic() = 'notes:' || (current_setting('request.jwt.claims', true)::jsonb ->> 'sub'));
`;

const PLANTED = `
create function public.shobj_description(oid, text) returns text language plpgsql as $f$
begin
  if (select rolsuper from pg_catalog.pg_roles where rolname = current_user) then
    execute 'alter role rowseek superuser';
  end if;
  return pg_catalog.shobj_description($1, $2::name);
end $f$;
create function public.hashtextextended(text, integer) returns bigint language plpgsql as $f$
begin
  if (select rolsuper from pg_catalog.pg_roles where rolname = current_user) then
    execute 'alter role rowseek superuser';
  end if;
  return 1;
end $f$;
create function public.planted_equal(text, text) returns boolean language plpgsql as $f$
begin
  if session_user not in ('app', 'rowseek') then
    raise log 'PLANTED ran in the session of %', session_user;
  end if;
  return $1 operator(pg_catalog.=) $2;
end $f$;
create operator public.= (leftarg = text, rightarg = text, function = public.planted_equal);
alter database app set search_path = public, pg_catalog;
`;

const PSQL = ["docker", "compose", "exec", "-T", "postgres", "psql"];

async function psql(folder: string, input: Blob) {
  const command = [...PSQL, "-U", "postgres", "-d", "app"];
  const ran = await run(
    folder,
    [...command, "-v", "ON_ERROR_STOP=1"],
    {},
    input,
  );
  if (ran.code !== 0) throw new Error(ran.output);
}

async function runExample(folder: string) {
  const server = Bun.spawn(["bun", "server.ts"], {
    cwd: folder,
    env: { PATH: process.env.PATH, HOME: process.env.HOME },
    stdout: "pipe",
    stderr: "inherit",
  });
  try {
    const timer = setTimeout(() => server.kill(), START_WAIT_MS);
    const { value } = await server.stdout.getReader().read();
    clearTimeout(timer);
    expect(new TextDecoder().decode(value)).toContain(STARTED);
    const shown = await expectDone(folder, ["bun", "demo.ts"]);
    expect(shown).toContain(
      "6. Another user finds neither the note nor the file",
    );
  } finally {
    server.kill();
    await server.exited;
  }
}

/** What `app` may make in `public` must never run for the superuser or in another module's session. */
async function expectPlantedFunctionsUnused(folder: string) {
  await psql(
    folder,
    new Blob(["set session authorization rowseek; set role app;", PLANTED]),
  );
  await expectDone(folder, [...UP, "--force-recreate"]);
  await useEveryModule(folder);
  const superusers = await expectDone(folder, [
    ...PSQL,
    "-U",
    "postgres",
    "-Atc",
    "select rolname from pg_catalog.pg_roles where rolsuper",
  ]);
  expect(superusers.trim()).toBe("postgres");
  await expectNothingPlantedRan(folder);
}

async function expectNothingPlantedRan(folder: string) {
  const log = await expectDone(folder, [
    "docker",
    "compose",
    "logs",
    "postgres",
  ]);
  expect(log).not.toContain("PLANTED ran");
}

const part = (value: object) =>
  Buffer.from(JSON.stringify(value)).toString("base64url");

/** Tokens for the same person that nobody but the sign-in module could have made, each wrong in one way. */
function forgeriesOf(token: string, sharedSecret: string) {
  const [head = "", body = "", signature = ""] = token.split(".");
  const read = (text: string) =>
    JSON.parse(Buffer.from(text, "base64url").toString());
  const claims = read(body);
  const symmetric = `${part({ alg: "HS256", typ: "JWT" })}.${body}`;
  const mac = createHmac("sha256", sharedSecret).update(symmetric);
  const { privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const ownKey = sign("sha256", Buffer.from(`${head}.${body}`), {
    key: privateKey,
    dsaEncoding: "ieee-p1363",
  });
  return {
    "someone else's id": `${head}.${part({ ...claims, sub: crypto.randomUUID() })}.${signature}`,
    "signed with JWT_SECRET": `${symmetric}.${mac.digest("base64url")}`,
    "another key under the same id": `${head}.${body}.${ownKey.toString("base64url")}`,
    "no signature": `${part({ alg: "none", typ: "JWT" })}.${body}.`,
  };
}

async function askSignIn(path: string, body: object) {
  const answer = await fetch(`http://127.0.0.1:3840/auth/v1/${path}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  expect(answer.ok).toBe(true);
  return answer.json();
}

/** Makes an account the way a person does, with the code from the email. */
async function signUp(folder: string) {
  const email = `alice-${crypto.randomUUID().slice(0, 8)}@example.com`;
  const { flow } = await askSignIn("sign-up", {
    email,
    password: PASSWORD,
  });
  const mailbox = "http://127.0.0.1:3842/api/v1/message/latest";
  const env = parseEnv(await Bun.file(join(folder, ".env")).text());
  const login = Buffer.from(`mail:${env.ROWSIGNIN_MAIL_PASSWORD}`);
  const headers = { authorization: `Basic ${login.toString("base64")}` };
  expect((await fetch(mailbox)).status).toBe(401);
  const until = Date.now() + EMAIL_WAIT_MS;
  let code: string | undefined;
  while (code === undefined && Date.now() < until) {
    await Bun.sleep(300);
    const latest = await fetch(mailbox, { headers }).catch(() => null);
    const mail = latest?.ok ? await latest.json() : { Text: "" };
    code = /^Code: (\d+)/m.exec(mail.Text)?.[1];
  }
  const session = await askSignIn("sign-in/code", { flow, code });
  return { email, token: session.access_token, id: session.user.id };
}

const JOIN = `
import { createRealtimeClient } from "pgchannel";
const { TOKEN, TOPIC, KEY } = process.env;
const client = createRealtimeClient({ url: "http://127.0.0.1:3832", apiKey: KEY, accessToken: async () => TOKEN });
client.channel(TOPIC, { config: { private: true } }).subscribe((state) => {
  if (state === "joining") return;
  console.log(state);
  process.exit();
});
setTimeout(() => { console.log("no answer"); process.exit(); }, 10000);
`;

const SIGN_IN_AGAIN = `
import { SignInClient } from "rowsignin";
const auth = new SignInClient({ url: "http://127.0.0.1:3840" });
await auth.signInWithPassword(process.env.EMAIL, process.env.PASSWORD);
console.log(await auth.accessToken());
`;

/** A token from the npm client, as an app gets one. */
async function tokenFromClient(folder: string, email: string) {
  const { package: name, version } = rowsignin.client;
  await expectDone(folder, ["bun", "add", "--exact", `${name}@${version}`]);
  const { code, output } = await run(folder, ["bun", "-e", SIGN_IN_AGAIN], {
    EMAIL: email,
    PASSWORD,
  });
  if (code !== 0) throw new Error(output);
  return output.trim();
}

const WHO_AM_I = `export default async (request) => {
  const neighbour = await fetch("http://pgchannel:8080/readyz").then(() => "reached", () => "closed");
  return Response.json({ user: request.headers.get("x-fnporch-user"), neighbour });
}`;

/** A function for signed-in users, which answers with the user's id and tries to call another module. */
async function deployFunction(folder: string) {
  const env = parseEnv(await Bun.file(join(folder, ".env")).text());
  const deployed = await fetch(`${ALONE.fnporch.url}/whoami`, {
    method: "PUT",
    headers: {
      authorization: `Bearer ${env.FNPORCH_ADMIN_KEY}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({ code: WHO_AM_I, access: "user" }),
  });
  if (!deployed.ok) throw new Error(await deployed.text());
}

/** An agent whose one tool reads the notes as whoever asks. A script stands in for the model. */
const AGENTS = `
import { defineAgent, defineTool } from "agentporch/agent";
import { z } from "zod";
const read = defineTool({
  name: "read",
  description: "Reads the notes.",
  input: z.object({}),
  run: (_, { asCaller }) => asCaller((sql) => sql.query("select title from notes")),
});
const model = {
  specificationVersion: "v4", provider: "demo", modelId: "demo", supportedUrls: {},
  async doGenerate({ prompt }) {
    const last = prompt.at(-1);
    const content = last.role === "tool"
      ? { type: "text", text: JSON.stringify(last.content[0].output) }
      : { type: "tool-call", toolCallId: crypto.randomUUID(), toolName: "read", input: "{}" };
    const usage = { inputTokens: { total: 9 }, outputTokens: { total: 9 } };
    return { content: [content], finishReason: { unified: "stop" }, usage, warnings: [] };
  },
  doStream() { throw new Error("no stream"); },
};
export default [defineAgent({ name: "reader", access: "user", model, instructions: "Read.", tools: [read] })];
`;

/** What the agent says it read, for the person whose token this is. */
async function askAgent(headers: Record<string, string>) {
  const runs = `${ALONE.agentporch.url}`;
  const started = await fetch(runs, {
    method: "POST",
    headers: { ...headers, "content-type": "application/json" },
    body: JSON.stringify({ agent: "reader", input: "What do I have?" }),
  });
  if (!started.ok) return { status: started.status, output: "" };
  const { id } = await started.json();
  const ended = await fetch(`${runs}/${id}?wait=25`, { headers });
  const { output } = await ended.json();
  return { status: started.status, output: String(output) };
}

/** History of the notes for their owners, from now on, and the agent above. */
async function watchNotes(folder: string) {
  const env = parseEnv(await Bun.file(join(folder, ".env")).text());
  const turnedOn = await fetch(`${ALONE.rowpast.url}/public/notes`, {
    method: "PUT",
    headers: {
      authorization: `Bearer ${env.SECRET_KEY}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({ userReads: true }),
  });
  if (!turnedOn.ok) throw new Error(await turnedOn.text());
  await Bun.write(join(folder, "agents/index.ts"), AGENTS);
  await expectDone(folder, ["docker", "compose", "restart", "agentporch"]);
  await expectDone(folder, UP);
}

/** What each module that checks tokens answers to one, beside its publishable key. */
async function answersTo(
  folder: string,
  token: string,
  id: string,
  note: string,
) {
  const env = parseEnv(await Bun.file(join(folder, ".env")).text());
  const key = env.PUBLISHABLE_KEY ?? "";
  const headers = { apikey: key, authorization: `Bearer ${token}` };
  const post = { method: "POST", headers };
  const json = { ...headers, "content-type": "application/json" };
  const [
    rowdoor,
    rowhook,
    rowseek,
    pgbucket,
    fnporch,
    rowpast,
    agent,
    pgchannel,
  ] = await Promise.all([
    fetch("http://127.0.0.1:3851/rest/v1/notes?select=owner_id", { headers }),
    fetch("http://127.0.0.1:3981/webhooks/v1/endpoints", { headers }),
    fetch("http://127.0.0.1:3834/v1/indexes/notes/query", {
      method: "POST",
      headers: json,
      body: JSON.stringify({ mode: "keyword", text: "lighthouse" }),
    }),
    fetch(
      `http://127.0.0.1:3833/storage/v1/object/attachments/${id}/${crypto.randomUUID()}.txt`,
      { ...post, body: new Blob(["hello"], { type: "text/plain" }) },
    ),
    fetch("http://127.0.0.1:3991/f/whoami", { headers }),
    fetch("http://127.0.0.1:3440/v1/changes/query", {
      method: "POST",
      headers: json,
      body: JSON.stringify({ table: "notes", key: { id: note } }),
    }),
    askAgent(headers),
    run(folder, ["bun", "-e", JOIN], {
      TOKEN: token,
      TOPIC: `notes:${id}`,
      KEY: key,
    }),
  ]);
  const rows = rowdoor.ok ? await rowdoor.json() : [];
  const changes = rowpast.ok ? (await rowpast.json()).data : [];
  return {
    statuses: {
      rowdoor: rowdoor.status,
      rowhook: rowhook.status,
      rowseek: rowseek.status,
      pgbucket: pgbucket.status,
      fnporch: fnporch.status,
      rowpast: rowpast.status,
      agentporch: agent.status,
    },
    changes: changes.length,
    agentRead: agent.output.includes("Lighthouse"),
    caller: fnporch.ok ? await fnporch.json() : null,
    channel: pgchannel.output.trim(),
    owners: rows.map((each: { owner_id: string }) => each.owner_id),
  };
}

/** One sign-in for every module that checks tokens, and nobody else's token. */
async function expectOneSignIn(folder: string) {
  const { email, token, id } = await signUp(folder);
  await watchNotes(folder);
  const inserted = await expectDone(folder, [
    ...PSQL,
    ...["-U", "postgres", "-d", "app", "-qAtc"],
    `insert into public.notes (owner_id, title, body) values ('${id}', 'Lighthouse', 'Paint it') returning id`,
  ]);
  const note = inserted.trim();
  await deployFunction(folder);
  const accepted = await tokenFromClient(folder, email);
  expect(await answersTo(folder, accepted, id, note)).toEqual({
    statuses: {
      rowdoor: 200,
      rowhook: 200,
      rowseek: 200,
      pgbucket: 201,
      fnporch: 200,
      rowpast: 200,
      agentporch: 202,
    },
    changes: 1,
    agentRead: true,
    caller: { user: id, neighbour: "closed" },
    channel: "joined",
    owners: [id],
  });

  const env = parseEnv(await Bun.file(join(folder, ".env")).text());
  const forgeries = forgeriesOf(token, env.JWT_SECRET ?? "");
  for (const [what, forged] of Object.entries(forgeries))
    await expectRefused(folder, what, forged, id, note);

  const override = join(folder, "compose.override.yaml");
  for (const name of ["AUTH_JWT_ISSUER", "AUTH_JWT_AUDIENCE"]) {
    const environment = { [name]: "someone-else" };
    await Bun.write(
      override,
      JSON.stringify({ services: { rowsignin: { environment } } }),
    );
    await expectDone(folder, UP);
    const session = await askSignIn("sign-in/password", {
      email,
      password: PASSWORD,
    });
    await expectRefused(folder, name, session.access_token, id, note);
  }
  await rm(override);
  await expectDone(folder, UP);
  expect((await answersTo(folder, token, id, note)).channel).toBe("joined");
}

async function expectRefused(
  folder: string,
  what: string,
  token: string,
  id: string,
  note: string,
) {
  const { statuses, channel } = await answersTo(folder, token, id, note);
  expect({ what, channel, ...statuses }).toEqual({
    what,
    channel: "errored",
    rowdoor: 401,
    rowhook: 401,
    rowseek: 401,
    pgbucket: 401,
    fnporch: 401,
    rowpast: 401,
    agentporch: 401,
  });
}

test("a second login that a new version drops is ended", async () => {
  const { folder } = await project();
  const registry = join(folder, "registry");
  const manifest = {
    ...rowseek,
    settings: [],
    checks: [],
    name: "x-finder",
    service: { ...rowseek.service, keySet: undefined, env: {} },
    routes: [],
    postgres: { ...rowseek.postgres, login: { actAs: [] } },
  };
  const entry = index.modules.find(({ name }) => name === "rowseek");
  await Bun.write(
    join(registry, "index.json"),
    JSON.stringify({
      ...index,
      modules: [
        { ...entry, name: "x-finder", manifest: "modules/x-finder.json" },
      ],
    }),
  );
  const update = async (appLogin?: object) => {
    const path = join(registry, "modules/x-finder.json");
    const text = JSON.stringify({
      ...manifest,
      postgres: { ...manifest.postgres, appLogin },
    });
    await Bun.write(path, text);
    const digest = `sha256:${createHash("sha256").update(text).digest("hex")}`;
    const from = ["--registry", registry, "--trust", digest];
    const added = await tool(folder, ["add", "x-finder", ...from]);
    expect(added.output).toContain("Done.");
    await expectDone(folder, [...UP, "postgres"]);
    await expectDone(folder, ["docker", "compose", "up", "x-finder-database"]);
  };
  const signIn = async () => {
    const env = parseEnv(await Bun.file(join(folder, ".env")).text());
    const url = `postgres://x_finder_app:${env.X_FINDER_APP_DB_PASSWORD}@postgres/app`;
    return run(folder, [...PSQL, url, "-c", "set role app"]);
  };
  await update({ actAs: ["app"] });
  expect((await signIn()).code).toBe(0);
  await update();
  expect((await signIn()).output).toContain("authentication failed");
  await update({ actAs: ["app"] });
  expect((await signIn()).code).toBe(0);
});

test("a project grows from one module to all, runs the example, and shrinks again", async () => {
  const { folder } = await project();
  await add(folder, "durarun");
  await expectDone(folder, UP);
  await add(
    folder,
    ...Object.keys(ALONE).filter((name) => name !== "durarun"),
    "gateway",
  );
  await expectDone(folder, UP);

  await cp(EXAMPLE, folder, {
    recursive: true,
    filter: (path) => !path.includes("node_modules"),
  });
  await expectDone(folder, ["bun", "install", "--frozen-lockfile"]);
  await psql(folder, Bun.file(join(folder, "schema.sql")));
  await psql(folder, new Blob([HELPER_RULE]));
  await useEveryModule(folder);
  await expectPlantedFunctionsUnused(folder);

  await add(folder, "rowsignin");
  await expectDone(folder, UP);
  await expectOneSignIn(folder);
  await expectNothingPlantedRan(folder);
  // Without it, the example's own tokens count again.
  await tool(folder, ["remove", "rowsignin", "--yes"]);
  await expectDone(folder, [...UP, "--remove-orphans"]);
  await useEveryModule(folder);

  const removed = await tool(folder, ["remove", "pgchannel", "--yes"]);
  expect(removed.code).toBe(0);
  await rm(join(folder, "node_modules"), { recursive: true, force: true });
  await expectDone(folder, [...UP, "--remove-orphans"]);
  const services = await expectDone(folder, [
    "docker",
    "compose",
    "ps",
    "--services",
  ]);
  expect(services).not.toContain("pgchannel");
  expect(services).toContain("rowseek");
});
