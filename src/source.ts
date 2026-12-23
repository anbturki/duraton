import { readFile } from "node:fs/promises";
import { resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import type { z } from "zod";
import { BUILT_IN } from "./constants.ts";
import { Failure } from "./failure.ts";
import {
  indexSchema,
  type Manifest,
  manifestSchema,
  problemsOf,
  type RegistryIndex,
} from "./manifest.ts";
import { digestOf } from "./project-files.ts";

const MAX_BYTES = 256 * 1024;
const TIMEOUT_MS = 10_000;
const INDEX_FILE = "index.json";
const LOOPBACK_HOSTS = ["localhost", "127.0.0.1", "[::1]"];
const BUILT_IN_FOLDER = fileURLToPath(new URL("../registry", import.meta.url));

export interface LoadedManifest {
  readonly manifest: Manifest;
  /** Where it came from, as kept in the project's state. */
  readonly source: string;
  readonly digest: string;
}

const SCHEME = /^\s*[a-z][a-z0-9+.-]+:/i;

function isUrl(text: string): boolean {
  if (/^https?:\/\//i.test(text)) return true;
  if (SCHEME.test(text)) {
    throw new Failure("A registry address must start with https://");
  }
  return false;
}

function checkedUrl(text: string): URL {
  const url = URL.canParse(text) ? new URL(text) : null;
  if (url === null) throw new Failure("The address is not a URL");
  const isLocal = LOOPBACK_HOSTS.includes(url.hostname);
  if (url.protocol !== "https:" && !isLocal) {
    throw new Failure(`${url.origin} must be https`);
  }
  if (url.username || url.password) {
    throw new Failure(
      "A registry address must not hold a user name or password",
    );
  }
  if (url.search || url.hash) {
    throw new Failure(
      "A registry address must end with its path. What follows a ? or # would be saved in modules.json.",
    );
  }
  return url;
}

async function boundedBody(response: Response, url: URL): Promise<Uint8Array> {
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for await (const chunk of response.body ?? []) {
      size += chunk.byteLength;
      if (size > MAX_BYTES) {
        throw new Failure(`${url} is larger than ${MAX_BYTES / 1024} KB`);
      }
      chunks.push(chunk);
    }
  } catch (error) {
    if (error instanceof Failure) throw error;
    throw new Failure(`${url} stopped answering`);
  }
  return Buffer.concat(chunks);
}

async function fetched(url: URL): Promise<Uint8Array> {
  let response: Response;
  try {
    response = await fetch(url, {
      redirect: "error",
      signal: AbortSignal.timeout(TIMEOUT_MS),
      headers: { accept: "application/json" },
    });
  } catch {
    throw new Failure(`${url} did not answer, or answered with a redirect`);
  }
  if (!response.ok) throw new Failure(`${url} answered ${response.status}`);
  return boundedBody(response, url);
}

async function readFromDisk(path: string): Promise<Uint8Array> {
  try {
    return await readFile(path);
  } catch {
    throw new Failure(`${path} cannot be read`);
  }
}

function checked<Schema extends z.ZodType>(
  schema: Schema,
  bytes: Uint8Array,
  origin: string,
): z.infer<Schema> {
  let json: unknown;
  try {
    json = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch {
    throw new Failure(`${origin} is not valid JSON`);
  }
  const parsed = schema.safeParse(json);
  if (parsed.success) return parsed.data;
  throw new Failure(
    `Refused: ${origin} breaks the rules\n${problemsOf(parsed.error)}`,
  );
}

export interface Registry {
  readonly source: string;
  index(): Promise<RegistryIndex>;
  /** The bytes of a file beside the index. */
  read(path: string): Promise<Uint8Array>;
}

function folderRegistry(folder: string, source: string): Registry {
  const read = (path: string) => {
    const full = resolve(folder, path);
    if (!full.startsWith(folder + sep)) {
      throw new Failure(`${path} is outside the registry`);
    }
    return readFromDisk(full);
  };
  return {
    source,
    read,
    index: async () =>
      checked(indexSchema, await read(INDEX_FILE), `${source} ${INDEX_FILE}`),
  };
}

function urlRegistry(text: string): Registry {
  const given = checkedUrl(text);
  const folder = given.pathname
    .replace(new RegExp(`/${INDEX_FILE}$`), "")
    .replace(/^\/+|\/+$/g, "");
  const base = new URL(folder ? `/${folder}/` : "/", given.origin);
  const read = (path: string) => fetched(checkedUrl(new URL(path, base).href));
  return {
    source: base.href,
    read,
    index: async () =>
      checked(
        indexSchema,
        await read(INDEX_FILE),
        new URL(INDEX_FILE, base).href,
      ),
  };
}

export function openRegistry(location: string | undefined): Registry {
  if (location === undefined) return folderRegistry(BUILT_IN_FOLDER, BUILT_IN);
  if (isUrl(location)) return urlRegistry(location);
  const folder = resolve(location);
  return folderRegistry(folder, folder);
}

function loaded(
  bytes: Uint8Array,
  source: string,
  origin: string,
): LoadedManifest {
  const manifest = checked(manifestSchema, bytes, origin);
  return { manifest, source, digest: digestOf(bytes) };
}

/** `wanted` is a name in the registry, or the URL of one manifest. */
export async function loadManifest(
  wanted: string,
  registry: Registry,
): Promise<LoadedManifest> {
  if (isUrl(wanted)) {
    const url = checkedUrl(wanted);
    return loaded(await fetched(url), url.href, url.href);
  }
  const index = await registry.index();
  const entry = index.modules.find(({ name }) => name === wanted);
  if (entry === undefined) {
    const names = index.modules.map(({ name }) => name).join(", ");
    throw new Failure(`There is no module with that name. There are: ${names}`);
  }
  const found = loaded(
    await registry.read(entry.manifest),
    registry.source,
    entry.manifest,
  );
  if (found.manifest.name !== wanted) {
    throw new Failure(
      `Refused: ${entry.manifest} describes ${found.manifest.name}, not ${wanted}`,
    );
  }
  return found;
}
