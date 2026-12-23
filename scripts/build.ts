import { chmod, rm } from "node:fs/promises";
import { resolve } from "node:path";

const OUT = resolve(import.meta.dir, "../dist");

await rm(OUT, { recursive: true, force: true });
const built = await Bun.build({
  entrypoints: [resolve(import.meta.dir, "../src/cli.ts")],
  outdir: OUT,
  target: "node",
  format: "esm",
  packages: "external",
});
if (!built.success) throw new AggregateError(built.logs, "the build failed");
await chmod(resolve(OUT, "cli.js"), 0o755);
