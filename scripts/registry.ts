import { readdir } from "node:fs/promises";
import { resolve } from "node:path";
import { z } from "zod";
import { SCHEMA_VERSION, SETTING_KIND } from "../src/constants.ts";
import {
  indexSchema,
  type Manifest,
  manifestSchema,
  type RegistryIndex,
  replaceReferences,
  type Setting,
} from "../src/manifest.ts";
import {
  GATEWAY_PORT_SETTING,
  moduleGroup,
  ORIGINS_SETTING,
  POSTGRES_PORT_SETTING,
  portSettingsOf,
  rangeOf,
} from "../src/settings.ts";

const ROOT = resolve(import.meta.dir, "../registry");
const isCheck = process.argv.includes("--check");

const names = (await readdir(resolve(ROOT, "modules")))
  .filter((file) => file.endsWith(".json"))
  .sort();

const manifests = await Promise.all(
  names.map(async (file) => ({
    file,
    manifest: manifestSchema.parse(
      await Bun.file(resolve(ROOT, "modules", file)).json(),
    ),
  })),
);

const modules = manifests.map(({ file, manifest }) => {
  if (file !== `${manifest.name}.json`) {
    throw new Error(`${file} describes ${manifest.name}`);
  }
  const {
    name,
    title,
    description,
    ability,
    kind,
    version,
    license,
    links,
    client,
  } = manifest;
  return {
    name,
    title,
    description,
    ability,
    kind,
    version,
    license,
    links,
    client,
    manifest: `modules/${file}`,
  };
});

const index: RegistryIndex = indexSchema.parse({
  $schema: `schema/registry.v${SCHEMA_VERSION}.json`,
  schemaVersion: SCHEMA_VERSION,
  name: "Backend modules",
  modules,
});

const jsonSchemaOf = (schema: z.ZodType) =>
  z.toJSONSchema(schema, { target: "draft-2020-12", io: "input" });

const cell = (text: string) => text.replaceAll("|", "\\|");
const code = (text: string) => (text === "" ? "empty" : `\`${text}\``);

const RANDOM = "random";

function settingRow(
  setting: Setting,
  ports: readonly Setting[],
  random: readonly string[],
): string {
  const { name, description, accepts, secret, required } = setting;
  const address = replaceReferences(
    setting.default,
    (port) => ports.find((each) => each.name === port)?.default ?? "",
  );
  const follows = address === setting.default ? "" : ", with the port";
  const start = random.includes(name) ? RANDOM : `${code(address)}${follows}`;
  const isPlain = accepts.kind === SETTING_KIND.text;
  const notes = [
    description,
    isPlain ? "" : `Takes ${rangeOf(setting)}`,
    secret ? "**A secret**" : "",
    required ? `**Set it**: ${required}` : "",
    setting.with ? `Together with \`${setting.with}\`` : "",
  ].filter((each) => each !== "");
  return `| \`${name}\` | ${start} | ${cell(notes.join(". "))} |`;
}

function settingsTable(
  settings: readonly Setting[],
  ports: readonly Setting[],
  random: readonly string[],
): string {
  const rows = settings.map((each) => settingRow(each, ports, random));
  return ["| Name | Default | What it is |", "|---|---|---|", ...rows].join(
    "\n",
  );
}

function moduleSection(manifest: Manifest): string {
  const { name, description, links, secrets } = manifest;
  const table = settingsTable(
    moduleGroup(manifest).settings,
    portSettingsOf(manifest),
    secrets.map((each) => each.name),
  );
  return `## ${name}

${description.replace(/\.$/, "")}. [Its own docs](${links.docs}).

${table}
`;
}

const settingsPage = `<!-- Written by "bun run registry" from registry/modules. Change it there. -->

# Settings

Every setting of every module. Set them on the page, or with a command that names the module:

\`\`\`sh
npx @duraton/cli@next add rowsignin --set ROWSIGNIN_PORT=4840
npx @duraton/cli@next add agentporch --set-file AGENTPORCH_MODEL_KEY=-
\`\`\`

A secret is not taken by \`--set\`, as commands stay in your shell's history. \`--set-file NAME=-\` asks for it or reads a pipe, and \`--set-file NAME=<file>\` reads a file.

You may also write any of these names in \`.env\`. Then run \`docker compose up -d --wait\`. Names you never set are not in \`.env\`, and keep their default.

## The project

\`init\` puts the first in \`.env\`, the first module that reads it the second, and \`add gateway\` the third.

${settingsTable([POSTGRES_PORT_SETTING, ORIGINS_SETTING, GATEWAY_PORT_SETTING], [], [])}

${manifests.map(({ manifest }) => moduleSection(manifest)).join("\n")}`;

const json = (content: object) => `${JSON.stringify(content, null, 2)}\n`;
const written = new Map<string, string>([
  ["index.json", json(index)],
  [`schema/registry.v${SCHEMA_VERSION}.json`, json(jsonSchemaOf(indexSchema))],
  [`schema/module.v${SCHEMA_VERSION}.json`, json(jsonSchemaOf(manifestSchema))],
  ["../docs/settings.md", settingsPage],
]);

const stale: string[] = [];
for (const [path, text] of written) {
  const file = Bun.file(resolve(ROOT, path));
  const current = (await file.exists()) ? await file.text() : "";
  if (current === text) continue;
  stale.push(path);
  if (!isCheck) await file.write(text);
}
if (isCheck && stale.length) {
  process.stderr.write(
    `Run "bun run registry": ${stale.join(", ")} is out of date\n`,
  );
  process.exit(1);
}
process.stdout.write(
  `${names.length} modules, ${stale.length} files changed\n`,
);
