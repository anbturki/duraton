import { spawnSync } from "node:child_process";
import { z } from "zod";

const PRINT = "process.stdout.write(JSON.stringify(process.env))";
const environmentSchema = z.record(z.string(), z.string());

/** What a Bun started here has in its environment. Empty when that cannot be told. */
function environmentOfBun(env: NodeJS.ProcessEnv): Record<string, string> {
  const { stdout } = spawnSync(process.execPath, ["-e", PRINT], {
    env,
    encoding: "utf8",
  });
  try {
    return environmentSchema.parse(JSON.parse(stdout));
  } catch {
    return {};
  }
}

/**
 * Bun puts the .env of the current folder into the environment, with each `$NAME` in it filled in.
 * Those values would count as set in the shell, here and in the Compose this tool starts.
 */
export function forgetEnvFiles(): void {
  if (process.versions.bun === undefined) return;
  const { NODE_ENV, SystemRoot } = process.env;
  const bare = { NODE_ENV, SystemRoot };
  const names = Object.keys(environmentOfBun(bare)).filter(
    (name) => !Object.hasOwn(bare, name),
  );
  if (!names.length) return;
  const shell = { ...process.env };
  for (const name of names) delete shell[name];
  const loaded = environmentOfBun(shell);
  for (const name of names) {
    if (process.env[name] === loaded[name]) delete process.env[name];
  }
}
