import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

export const REPOSITORY = resolve(import.meta.dir, "..");
const CLI = join(REPOSITORY, "dist/cli.js");

export interface Ran {
  readonly code: number;
  readonly output: string;
}

const environment = {
  PATH: process.env.PATH,
  HOME: process.env.HOME,
  DOCKER_HOST: process.env.DOCKER_HOST,
};

export async function run(
  folder: string,
  command: readonly string[],
  extra: Readonly<Record<string, string>> = {},
  input?: Blob,
): Promise<Ran> {
  const child = Bun.spawn([...command], {
    cwd: folder,
    env: { ...environment, ...extra },
    stdin: input ?? "ignore",
    stdout: "pipe",
    stderr: "pipe",
  });
  const [out, errors, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  return { code, output: out + errors };
}

export const tool = (
  folder: string,
  args: readonly string[],
  extra?: Readonly<Record<string, string>>,
) => run(folder, ["node", CLI, ...args], extra);

export async function newFolder() {
  const folder = await mkdtemp(join(tmpdir(), "modules-"));
  return {
    folder,
    file: (path: string) => Bun.file(join(folder, path)),
    remove: () => rm(folder, { recursive: true, force: true }),
  };
}
