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
  runtime = "node",
) => run(folder, [runtime, CLI, ...args], extra);

/** Starts a command that goes on until it is stopped. */
export function startTool(folder: string, args: readonly string[]) {
  const child = Bun.spawn(["node", CLI, ...args], {
    cwd: folder,
    env: environment,
    stdin: "ignore",
    stdout: "pipe",
    stderr: "inherit",
  });
  const reader = child.stdout.getReader();
  const decoder = new TextDecoder();
  let output = "";
  return {
    exited: child.exited,
    output: () => output,
    until: async (pattern: RegExp) => {
      for (;;) {
        const found = pattern.exec(output)?.[0];
        if (found !== undefined && output.includes(`${found}\n`)) return found;
        const { done, value } = await reader.read();
        if (done) throw new Error(`It ended without ${pattern}: ${output}`);
        output += decoder.decode(value, { stream: true });
      }
    },
    stop: async () => {
      child.kill();
      await child.exited;
    },
  };
}

export async function newFolder() {
  const folder = await mkdtemp(join(tmpdir(), "modules-"));
  return {
    folder,
    file: (path: string) => Bun.file(join(folder, path)),
    remove: () => rm(folder, { recursive: true, force: true }),
  };
}
