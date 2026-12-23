import { spawn } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const WINDOWS = process.env.SystemRoot ?? "C:\\Windows";
const FILE_OPENERS: Partial<Record<NodeJS.Platform, readonly string[]>> = {
  win32: [
    join(WINDOWS, "System32", "rundll32.exe"),
    "url.dll,FileProtocolHandler",
  ],
};

function run(program: string, args: readonly string[], input = ""): void {
  const child = spawn(program, [...args], {
    detached: true,
    stdio: ["pipe", "ignore", "ignore"],
  });
  child.on("error", () => undefined);
  child.stdin.on("error", () => undefined);
  child.stdin.end(input);
  child.unref();
}

/**
 * Best effort: the address is printed too. It holds the token, and other people on the machine can read a program's
 * arguments, so it goes through standard input or a file only this person can read. The caller runs what is returned
 * to delete that file. Null when no browser could be asked.
 */
export async function openBrowser(
  address: string,
): Promise<(() => Promise<void>) | null> {
  if (process.platform === "darwin") {
    run("osascript", ["-"], `open location ${JSON.stringify(address)}\n`);
    return async () => undefined;
  }
  let folder: string;
  let file: string;
  try {
    folder = await mkdtemp(join(tmpdir(), "duraton-"));
    file = join(folder, "open.html");
    await writeFile(
      file,
      `<!doctype html><meta http-equiv="refresh" content="0;url=${address}">`,
      { mode: 0o600 },
    );
  } catch {
    return null;
  }
  const [program = "xdg-open", ...args] = FILE_OPENERS[process.platform] ?? [];
  run(program, [...args, file]);
  return () => rm(folder, { recursive: true, force: true });
}
