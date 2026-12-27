import { afterEach, expect, test } from "bun:test";
import { stat } from "node:fs/promises";
import { join } from "node:path";
import { parseEnv } from "node:util";
import type { PlanView, SettingsView } from "../src/setup/protocol";
import { newFolder, startTool, tool } from "./run";

const GOOD_KEY = "good-key-for-this-test";
const BAD_KEY = "bad-key-for-this-test";
const cleanUps: (() => Promise<unknown>)[] = [];

afterEach(async () => {
  for (const cleanUp of cleanUps.splice(0).reverse()) await cleanUp();
});

async function project(runtime = "node") {
  const made = await newFolder();
  cleanUps.push(made.remove);
  const env = async () => parseEnv(await made.file(".env").text());
  return {
    ...made,
    env,
    run: (...args: string[]) => tool(made.folder, args, {}, runtime),
  };
}

/** Stands in for a model provider, at the name containers have for this machine. */
function provider() {
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: ({ headers }) =>
      new Response("{}", {
        status:
          headers.get("authorization") === `Bearer ${GOOD_KEY}` ? 200 : 401,
      }),
  });
  cleanUps.push(() => server.stop(true));
  return `http://host.docker.internal:${server.port}/v1`;
}

test("settings are given by command, checked, and what is missing is said", async () => {
  const made = await project();
  const { run } = made;
  await run("init", "--set", "POSTGRES_PORT=4831");
  const added = await run(
    ...["add", "agentporch", "rowsignin", "--yes"],
    ...["--set", "ROWSIGNIN_PORT=4840"],
    ...["--set", "ROWSIGNIN_APP_NAME=My $HOME app"],
  );
  expect(added.output).toContain("Still missing");
  expect(added.output).toContain("--set-file AGENTPORCH_MODEL_KEY=-");
  expect(await made.env()).toMatchObject({
    POSTGRES_PORT: "4831",
    ROWSIGNIN_PORT: "4840",
    ROWSIGNIN_PUBLIC_URL: `http://127.0.0.1:\${ROWSIGNIN_PORT}`,
    ROWSIGNIN_APP_NAME: "My $HOME app",
  });

  const before = await made.file(".env").text();
  const refusals: Record<string, string[]> = {
    "is a secret": [`AGENTPORCH_MODEL_KEY=${BAD_KEY}`],
    "takes anthropic, openai, compatible": ["AGENTPORCH_MODEL_PROVIDER=other"],
    "a whole number from 1 to 65535": ["ROWSIGNIN_PORT=0"],
    "is taken by POSTGRES_PORT": ["ROWSIGNIN_PORT=4831"],
    "There is no setting named AGENTPORCH_X": ["AGENTPORCH_X=1"],
  };
  for (const [message, set] of Object.entries(refusals)) {
    const names = ["add", "agentporch", "rowsignin", "--yes"];
    const refused = await run(...names, "--set", ...set);
    expect(refused.output).toContain(message);
    expect(refused.output).not.toContain(BAD_KEY);
    expect(refused.code).toBe(1);
  }

  const agents = made.file("agents/index.ts");
  const starter = await agents.text();
  const another = ["--set", "AGENTPORCH_MODEL_PROVIDER=openai"];
  // As 0.1.0-alpha.9 made it.
  await agents.write('const anthropic = createAnthropic({ apiKey: "" });');
  const unread = await run("add", "agentporch", "--yes", ...another);
  expect(unread.code).toBe(1);
  expect(unread.output).toContain("does not read MODEL_PROVIDER");
  expect(unread.output).toContain(
    "const provider = process.env.MODEL_PROVIDER",
  );
  await agents.write(starter);

  const withKey = async (key: string, url: string) => {
    const file = join(made.folder, "key.txt");
    await Bun.write(file, `${key}\n`);
    return run(
      ...["add", "agentporch", "--yes"],
      ...["--set", "AGENTPORCH_MODEL_PROVIDER=compatible"],
      ...["--set", `AGENTPORCH_MODEL_URL=${url}`],
      ...["--set-file", `AGENTPORCH_MODEL_KEY=${file}`],
    );
  };
  const url = provider();
  const bad = await withKey(BAD_KEY, url);
  expect(bad.output).toContain("refuses this key");
  const away = await withKey(GOOD_KEY, "http://host.docker.internal:9/v1");
  expect(away.output).toContain("--no-check");
  expect([bad.code, away.code]).toEqual([1, 1]);
  expect(await made.file(".env").text()).toBe(before);

  const good = await withKey(GOOD_KEY, url);
  expect(good.output).toContain("accepts the key");
  expect(good.output).not.toContain("AGENTPORCH_MODEL_KEY=-");
  expect(good.output + bad.output).not.toMatch(/(good|bad)-key/);
  expect((await made.env()).AGENTPORCH_MODEL_KEY).toBe(GOOD_KEY);
  expect((await stat(join(made.folder, ".env"))).mode & 0o777).toBe(0o600);

  const moved = ["--set", "AGENTPORCH_MODEL_URL=https://example.com/v1"];
  const old = await run("add", "agentporch", "--yes", "--no-check", ...moved);
  expect(old.output).toContain("AGENTPORCH_MODEL_KEY from .env to another");
  const open = await withKey(GOOD_KEY, "http://example.com/v1");
  expect(open.output).toContain("unencrypted over http");
  expect([old.code, open.code]).toEqual([1, 1]);
});

for (const runtime of ["node", "bun"])
  test(`a project of an earlier release keeps its values under ${runtime}, and its address follows a port it changes`, async () => {
    const made = await project(runtime);
    const { run } = made;
    await run("init");
    await run("add", "rowsignin", "pgbucket", "--yes");
    // As 0.1.0-alpha.9 wrote it.
    const older = (await made.file(".env").text())
      .replace(/# Postgres: port.*\nPOSTGRES_PORT=.*\n/, "")
      .replaceAll(/\$\{ROWSIGNIN_PORT\}/g, "3840")
      .replace(`\${PGBUCKET_PORT}`, "3833")
      .replace("ROWSIGNIN_APP_NAME=Example", 'ROWSIGNIN_APP_NAME="Mine # 1"');
    await Bun.write(join(made.folder, ".env"), older);

    await run("add", "rowsignin", "pgbucket", "panehatch", "--yes");
    expect(await made.file(".env").text()).toStartWith(older);

    await run("add", "rowsignin", "--yes", "--set", "ROWSIGNIN_PORT=4840");
    const { ROWSIGNIN_PORT, ROWSIGNIN_PUBLIC_URL, ...rest } = await made.env();
    expect(ROWSIGNIN_PORT).toBe("4840");
    expect(ROWSIGNIN_PUBLIC_URL).toBe(`http://127.0.0.1:\${ROWSIGNIN_PORT}`);
    const {
      ROWSIGNIN_PORT: _,
      ROWSIGNIN_PUBLIC_URL: __,
      ...was
    } = parseEnv(older);
    expect(rest).toMatchObject(was);

    const smtp = join(made.folder, "smtp.txt");
    await Bun.write(smtp, "smtps://user:pass@mail.example.com");
    const env = made.file(".env");
    const allow = "ROWSIGNIN_SMTP_ALLOW_PLAINTEXT=";
    const withMailbox = await env.text();
    await env.write(
      withMailbox.replace(`${allow}rowsignin-mail`, `${allow}true`),
    );
    const mail = ["--no-check", "--set-file", `ROWSIGNIN_SMTP_URL=${smtp}`];
    const mailed = await run("add", "rowsignin", "--yes", ...mail);
    expect(mailed.output).not.toContain("is still true");
    expect(await env.text()).toContain(`${allow}false`);

    // A person's own file, and a value that Bun would fill in from the shell.
    const theirs = join(made.folder, "modules/rowsignin/compose.yaml");
    const text = await Bun.file(theirs).text();
    await Bun.write(theirs, text.replaceAll("ROWSIGNIN_APP_NAME", "MY_NAME"));
    const name = ["--set", "ROWSIGNIN_APP_NAME=Costs $HOME"];
    const unused = await run("add", "rowsignin", "--yes", ...name);
    expect(unused.output).toContain("does not use ROWSIGNIN_APP_NAME");
    const again = await run("add", "rowsignin", "--yes");
    expect(again.output).toContain("Nothing to change");
    const shell = { ROWSIGNIN_PORT: "4999" };
    const overridden = await tool(
      made.folder,
      ["add", "rowsignin", "--yes"],
      shell,
      runtime,
    );
    expect(overridden.output).toContain("ROWSIGNIN_PORT is set in your shell");

    const compose = made.file("modules/panehatch/compose.yaml");
    expect(await compose.text()).toContain("PANEHATCH_PGBUCKET_KEY");
    await run("remove", "pgbucket", "--yes");
    expect(await compose.text()).not.toContain("PGBUCKET");
  });

test("the page offers the settings and never holds a secret", async () => {
  const made = await project();
  const running = startTool(made.folder, ["setup"]);
  cleanUps.push(running.stop);
  const address = new URL(await running.until(/http:\/\/127\.0\.0\.1:\d+\S*/));
  const said: string[] = [];
  let key = "";
  const call = async (path: string, body: object) => {
    const response = await fetch(new URL(path, address.origin), {
      method: "POST",
      headers: {
        origin: address.origin,
        "content-type": "application/json",
        authorization: `Bearer ${key}`,
      },
      body: JSON.stringify(body),
    });
    const text = await response.text();
    said.push(text);
    return { status: response.status, text };
  };
  const token = address.hash.slice(1);
  ({ key } = JSON.parse((await call("/session", { token })).text));
  said.length = 0;

  const url = provider();
  const choice = { modules: ["agentporch"], gateway: false };
  const settings = (secret: string) => ({
    AGENTPORCH_PORT: "4741",
    AGENTPORCH_MODEL_PROVIDER: "compatible",
    AGENTPORCH_MODEL_URL: url,
    AGENTPORCH_MODEL_KEY: secret,
  });
  const bad = await call("/plan", { ...choice, settings: settings(BAD_KEY) });
  expect(bad.status).toBe(409);
  expect(bad.text).toContain("refuses this key");
  const planned = await call("/plan", {
    ...choice,
    settings: settings(GOOD_KEY),
  });
  const { id }: PlanView = JSON.parse(planned.text);
  await call("/write", { plan: id, replace: [] });

  // The page chooses all that is in the project, and so what came with it.
  const { groups }: SettingsView = JSON.parse(
    (await call("/settings", { ...choice, modules: ["durarun", "agentporch"] }))
      .text,
  );
  expect(groups.map(({ name }) => name)).toEqual(["agentporch", "durarun", ""]);
  const shown = groups.flatMap((each) => each.settings);
  expect(shown.find(({ name }) => name === "AGENTPORCH_PORT")?.value).toBe(
    "4741",
  );
  expect(shown.find(({ name }) => name.endsWith("MODEL_KEY"))).toMatchObject({
    value: "",
    isSet: true,
  });
  expect(said.join() + running.output()).not.toMatch(/(good|bad)-key/);
});
