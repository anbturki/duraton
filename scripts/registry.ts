import { readdir } from "node:fs/promises";
import { resolve } from "node:path";
import { z } from "zod";
import { SCHEMA_VERSION } from "../src/constants.ts";
import {
  indexSchema,
  manifestSchema,
  type RegistryIndex,
} from "../src/manifest.ts";

const ROOT = resolve(import.meta.dir, "../registry");
const isCheck = process.argv.includes("--check");

const names = (await readdir(resolve(ROOT, "modules")))
  .filter((file) => file.endsWith(".json"))
  .sort();

const modules = await Promise.all(
  names.map(async (file) => {
    const manifest = manifestSchema.parse(
      await Bun.file(resolve(ROOT, "modules", file)).json(),
    );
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
  }),
);

const index: RegistryIndex = indexSchema.parse({
  $schema: `schema/registry.v${SCHEMA_VERSION}.json`,
  schemaVersion: SCHEMA_VERSION,
  name: "Backend modules",
  modules,
});

const jsonSchemaOf = (schema: z.ZodType) =>
  z.toJSONSchema(schema, { target: "draft-2020-12", io: "input" });

const written = new Map<string, object>([
  ["index.json", index],
  [`schema/registry.v${SCHEMA_VERSION}.json`, jsonSchemaOf(indexSchema)],
  [`schema/module.v${SCHEMA_VERSION}.json`, jsonSchemaOf(manifestSchema)],
]);

const stale: string[] = [];
for (const [path, content] of written) {
  const file = Bun.file(resolve(ROOT, path));
  const text = `${JSON.stringify(content, null, 2)}\n`;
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
