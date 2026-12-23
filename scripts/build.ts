import { chmod, cp, rm } from "node:fs/promises";
import { resolve } from "node:path";

const OUT = resolve(import.meta.dir, "../dist");
const SETUP_OUT = resolve(OUT, "setup");
const PAGE = resolve(import.meta.dir, "../src/setup/page");

await rm(OUT, { recursive: true, force: true });
const built = await Promise.all([
  Bun.build({
    entrypoints: [resolve(import.meta.dir, "../src/cli.ts")],
    outdir: OUT,
    target: "node",
    format: "esm",
    packages: "external",
  }),
  Bun.build({
    entrypoints: [resolve(PAGE, "page.ts")],
    outdir: SETUP_OUT,
    target: "browser",
    format: "esm",
  }),
]);
for (const { success, logs } of built) {
  if (!success) throw new AggregateError(logs, "the build failed");
}
for (const file of ["index.html", "page.css"]) {
  await cp(resolve(PAGE, file), resolve(SETUP_OUT, file));
}
await chmod(resolve(OUT, "cli.js"), 0o755);
