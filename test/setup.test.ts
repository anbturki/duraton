import { afterEach, expect, test } from "bun:test";
import { mkdir, readdir, rm, stat } from "node:fs/promises";
import { request } from "node:http";
import { join } from "node:path";
import { parseEnv } from "node:util";
import type { PlanView, ProjectView } from "../src/setup/protocol";
import { newFolder, startTool, tool } from "./run";

const CHOSEN = ["pgchannel", "rowseek"];
/** Its end is different in every project. */
const PROJECT_NAME = /"my-backend-[0-9a-f]{4}"/;
const cleanUps: (() => Promise<unknown>)[] = [];

afterEach(async () => {
  for (const cleanUp of cleanUps.splice(0).reverse()) await cleanUp();
});

async function folder() {
  const made = await newFolder();
  cleanUps.push(made.remove);
  return made;
}

interface Sent {
  readonly method?: string;
  readonly headers?: Readonly<Record<string, string>>;
  readonly body?: string;
}

/** Not `fetch`, which does not let a caller choose `Host`. */
function send(url: URL, { method = "POST", headers = {}, body = "" }: Sent) {
  return new Promise<{ status: number; text: string; headers: object }>(
    (done, failed) => {
      const sent = request(url, { method, headers }, async (response) => {
        let text = "";
        for await (const chunk of response) text += chunk;
        done({
          status: response.statusCode ?? 0,
          text,
          headers: response.headers,
        });
      });
      sent.on("error", failed);
      sent.end(body);
    },
  );
}

async function openPage(at: string, args: readonly string[] = []) {
  const running = startTool(at, ["setup", ...args]);
  cleanUps.push(running.stop);
  const printed = await running.until(/http:\/\/127\.0\.0\.1:\d+\/\S*/);
  const address = new URL(printed);
  const { origin } = address;
  const own = { origin, "content-type": "application/json" };
  const answers: string[] = [];
  const ask = async (path: string, body: object, headers = {}) => {
    const answer = await send(new URL(path, origin), {
      headers: { ...own, ...headers },
      body: JSON.stringify(body),
    });
    answers.push(answer.text);
    return answer;
  };
  const traded = await ask("/session", { token: address.hash.slice(1) });
  const { key }: { key: string } = JSON.parse(traded.text);
  const authorization = `Bearer ${key}`;
  const call = async <Answered>(path: string, body: object = {}) => {
    const { status, text } = await ask(path, body, { authorization });
    if (status !== 200) throw new Error(`${path} ${status} ${text}`);
    const answered: Answered = JSON.parse(text);
    return answered;
  };
  return { address, own, authorization, answers, ask, call, running };
}

/** The files, with only the names of `.env`, whose values differ in every project. */
async function filesOf(root: string) {
  const files: Record<string, string> = {};
  for (const name of (await readdir(root, { recursive: true })).sort()) {
    const path = join(root, name);
    if (!(await stat(path)).isFile()) continue;
    const text = await Bun.file(path).text();
    const names = () => Object.keys(parseEnv(text)).join();
    files[name] =
      name === ".env" ? names() : text.replace(PROJECT_NAME, "same");
  }
  return files;
}

test("the page writes the same files as the commands, and only after a yes", async () => {
  const [byPage, byCommand] = await Promise.all([folder(), folder()]);
  const root = join(byPage.folder, "my-backend");
  const same = join(byCommand.folder, "my-backend");
  await Bun.write(join(byPage.folder, "app.txt"), "an app is here already");

  const page = await openPage(byPage.folder, CHOSEN);
  expect(page.address.search).toBe(`?modules=${CHOSEN.join()}`);
  const plan = await page.call<PlanView>("/plan", {
    modules: CHOSEN,
    gateway: true,
  });
  expect(await readdir(byPage.folder)).toEqual(["app.txt"]);
  await page.call("/write", { plan: plan.id, replace: [] });

  await mkdir(same);
  await tool(same, ["init"]);
  await tool(same, ["add", ...CHOSEN, "gateway", "--yes"]);
  expect(await filesOf(root)).toEqual(await filesOf(same));
  expect((await stat(join(root, ".env"))).mode & 0o777).toBe(0o600);

  // A file the person changed stays, unless they say yes to that file.
  const edited = join(root, "modules/rowseek/compose.yaml");
  const { POSTGRES_PASSWORD } = parseEnv(
    await Bun.file(join(root, ".env")).text(),
  );
  const mine = `${await Bun.file(edited).text()}# ${POSTGRES_PASSWORD} mine\n`;
  await Bun.write(edited, mine);
  const without = { modules: ["pgchannel"], gateway: false };
  const removal = await page.call<PlanView>("/plan", without);
  const theirs = removal.files.filter(({ isTheirs }) => isTheirs);
  expect(theirs.map(({ path }) => path)).toEqual([
    "modules/rowseek/compose.yaml",
  ]);
  await page.call("/write", { plan: removal.id, replace: [] });
  expect(JSON.stringify(theirs)).toContain("(hidden) mine");
  expect(await Bun.file(edited).text()).toBe(mine);
  const { modules } = await page.call<ProjectView>("/project");
  const installed = modules.filter((each) => each.installed !== null);
  expect(installed.map(({ name }) => name)).toEqual(["pgchannel"]);

  const values = parseEnv(await Bun.file(join(root, ".env")).text());
  const secrets = Object.values(values).filter(
    (value) => value && value.length > 20,
  );
  expect(secrets.length).toBeGreaterThan(5);
  const said = page.answers.join("\n") + page.running.output();
  for (const secret of secrets) expect(said).not.toContain(String(secret));

  // Written again under the same name, as the data is kept under it.
  const compose = join(root, "compose.yaml");
  const [name] = PROJECT_NAME.exec(await Bun.file(compose).text()) ?? [];
  await rm(compose);
  const choice = { modules: CHOSEN, gateway: false };
  const again = await page.call<PlanView>("/plan", choice);
  expect(JSON.stringify(again.files)).toContain(
    JSON.stringify(`name: ${name}`).slice(1, -1),
  );
  for (const text of [
    `name: "x\n  password: ${POSTGRES_PASSWORD}: [`,
    `include: [*${POSTGRES_PASSWORD}]\n`,
  ]) {
    await Bun.write(compose, text);
    const { authorization } = page;
    const broken = await page.ask("/plan", choice, { authorization });
    expect(broken.status).toBe(409);
    const add = await tool(root, ["add", "rowseek", "--yes"]);
    expect(add.code).toBe(1);
    expect(broken.text + add.output).not.toContain(String(POSTGRES_PASSWORD));
  }

  await page.call("/finish");
  expect(await page.running.exited).toBe(0);
});

test("nobody but the page that was opened can ask for anything", async () => {
  const made = await folder();
  const page = await openPage(made.folder);
  const { address, own, authorization, ask } = page;
  const project = new URL("/project", address.origin);
  const allowed = { ...own, authorization };
  const status = async (sent: Sent) => (await send(project, sent)).status;

  expect(await status({ headers: allowed, body: "{}" })).toBe(200);
  // The token works once, and nothing works without the key.
  const token = address.hash.slice(1);
  expect((await ask("/session", { token })).status).toBe(403);
  expect((await ask("/project", {})).status).toBe(401);
  expect(
    await status({ headers: { ...own, authorization: `Bearer ${token}` } }),
  ).toBe(401);
  // Another site, by its own name, by a name that points here, by a form or by a link.
  const others: Record<string, string>[] = [
    { ...allowed, origin: "https://example.com" },
    { ...allowed, origin: "null" },
    { ...allowed, "content-type": "text/plain" },
  ];
  for (const headers of others) expect(await status({ headers })).toBe(403);
  const { origin: _, ...unnamed } = allowed;
  expect(await status({ headers: unnamed })).toBe(403);
  for (const host of [
    `localhost:${address.port}`,
    `evil.test:${address.port}`,
    "127.0.0.1",
  ]) {
    expect(await status({ headers: { ...allowed, host } })).toBe(421);
  }
  expect(await status({ method: "GET", headers: allowed })).toBe(404);
  expect(await status({ method: "OPTIONS", headers: allowed })).toBe(405);
  const outside = new URL("/%2e%2e/cli.js", address.origin);
  expect((await send(outside, { method: "GET" })).status).toBe(404);
  const first = await send(new URL("/", address.origin), { method: "GET" });
  expect(first.headers).toMatchObject({
    "content-security-policy": expect.stringContaining(
      "frame-ancestors 'none'",
    ),
  });
  expect(first.headers).not.toHaveProperty("access-control-allow-origin");

  // Only names from the list, only the last plan shown, once, and only while the files are what it was made from.
  const refused = async (path: string, body: object) =>
    (await ask(path, body, { authorization })).status;
  const choice = { modules: ["rowseek"], gateway: false };
  for (const name of ["../x", "https://example.com/x.json", "x-other"]) {
    expect(await refused("/plan", { ...choice, modules: [name] })).toBe(409);
  }
  expect(await refused("/plan", { ...choice, folder: "/" })).toBe(400);
  const old = await page.call<PlanView>("/plan", choice);
  const last = await page.call<PlanView>("/plan", choice);
  expect(await refused("/write", { plan: old.id, replace: [] })).toBe(409);
  expect(await refused("/write", { plan: last.id, replace: [] })).toBe(409);
  const next = await page.call<PlanView>("/plan", choice);
  await Bun.write(join(made.folder, ".gitignore"), "changed meanwhile\n");
  expect(await refused("/write", { plan: next.id, replace: [] })).toBe(409);
  expect(await readdir(made.folder)).toEqual([".gitignore"]);
});
