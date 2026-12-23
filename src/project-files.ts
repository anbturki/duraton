import { createHash, randomUUID } from "node:crypto";
import {
  lstat,
  mkdir,
  readFile,
  rename,
  rm,
  rmdir,
  writeFile,
} from "node:fs/promises";
import { dirname, join, relative, resolve, sep } from "node:path";
import { Failure } from "./failure.ts";

const PRIVATE_FILE_MODE = 0o600;

export const digestOf = (content: string | Uint8Array) =>
  `sha256:${createHash("sha256").update(content).digest("hex")}`;

const isMissing = (error: unknown) =>
  error instanceof Error && "code" in error && error.code === "ENOENT";

/** A file where a folder is needed, or the other way round. */
const isInTheWay = (error: unknown) =>
  error instanceof Error &&
  "code" in error &&
  (error.code === "ENOTDIR" || error.code === "EISDIR");

/** The absolute path, refused when it leaves the project or goes through a symbolic link. */
async function insideProject(root: string, path: string): Promise<string> {
  const full = resolve(root, path);
  const inside = relative(root, full);
  const leaves =
    inside === "" || inside === ".." || inside.startsWith(`..${sep}`);
  if (leaves || resolve(root, inside) !== full) {
    throw new Failure(`${path} is outside the project`);
  }
  let walked = root;
  for (const part of inside.split(sep)) {
    walked = join(walked, part);
    try {
      if ((await lstat(walked)).isSymbolicLink()) {
        throw new Failure(
          `${relative(root, walked)} is a symbolic link; nothing is written through one`,
        );
      }
    } catch (error) {
      if (isMissing(error)) break;
      if (isInTheWay(error)) {
        const file = relative(root, dirname(walked));
        throw new Failure(`${file} is a file, and a folder is needed there`);
      }
      throw error;
    }
  }
  return full;
}

export async function readProjectFile(
  root: string,
  path: string,
): Promise<string | null> {
  const full = await insideProject(root, path);
  try {
    return await readFile(full, "utf8");
  } catch (error) {
    if (isMissing(error)) return null;
    if (isInTheWay(error)) {
      throw new Failure(`${path} is needed here, and it is a folder`);
    }
    throw error;
  }
}

/** Held only while files are written. The caller runs what it returns to let go. */
export async function lockProject(
  root: string,
  name: string,
): Promise<() => Promise<void>> {
  const path = join(root, name);
  try {
    await writeFile(path, "", { flag: "wx" });
  } catch (error) {
    if (!(error instanceof Error && "code" in error && error.code === "EEXIST"))
      throw error;
    throw new Failure(
      `Another command is writing to this project. If none is, delete ${name} and try again.`,
    );
  }
  return () => rm(path, { force: true });
}

/** Written beside the target and moved over it, so a stop half way leaves the old file. */
export async function writeProjectFile(
  root: string,
  path: string,
  content: string,
  isPrivate: boolean,
): Promise<void> {
  const full = await insideProject(root, path);
  await mkdir(dirname(full), { recursive: true });
  const beside = `${full}.${randomUUID()}.tmp`;
  try {
    await writeFile(beside, content, {
      flag: "wx",
      mode: isPrivate ? PRIVATE_FILE_MODE : undefined,
    });
    await rename(beside, full);
  } finally {
    await rm(beside, { force: true });
  }
}

export async function removeProjectFile(
  root: string,
  path: string,
): Promise<void> {
  const full = await insideProject(root, path);
  await rm(full, { force: true });
  await rmdir(dirname(full)).catch(() => undefined);
}
