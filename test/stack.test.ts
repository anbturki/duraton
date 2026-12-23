import { afterEach, expect, test } from "bun:test";
import { cp, rm } from "node:fs/promises";
import { join } from "node:path";
import { parseEnv } from "node:util";
import { newFolder, REPOSITORY, run, tool } from "./run";

const UP = ["docker", "compose", "up", "-d", "--wait"];
const EXAMPLE = join(REPOSITORY, "examples/notes");
const STARTED = "The app is at";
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
} as const;

let cleanUp = async () => {};
afterEach(() => cleanUp());

async function expectDone(folder: string, command: readonly string[]) {
  const ran = await run(folder, command);
  if (ran.code !== 0) throw new Error(`${command.join(" ")}\n${ran.output}`);
  return ran.output;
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

for (const [name, { url, key }] of Object.entries(ALONE)) {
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
  const log = await expectDone(folder, [
    "docker",
    "compose",
    "logs",
    "postgres",
  ]);
  expect(log).not.toContain("PLANTED ran");
}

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
