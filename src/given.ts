import { readFile } from "node:fs/promises";
import { text } from "node:stream/consumers";
import password from "@inquirer/password";
import type { Given } from "./draft.ts";
import { Failure } from "./failure.ts";

const NAME = /^[A-Z][A-Z0-9_]*$/;
const FROM_STDIN = "-";
const SPLIT = "=";

export interface GivenOptions {
  readonly set?: readonly string[];
  readonly setFile?: readonly string[];
}

/** Never quotes what was typed: it may be a secret in the wrong place. */
function parted(entry: string, flag: string): [name: string, value: string] {
  const at = entry.indexOf(SPLIT);
  const name = entry.slice(0, at);
  if (at === -1 || !NAME.test(name)) {
    throw new Failure(`${flag} takes NAME=value, with the name as in .env`);
  }
  return [name, entry.slice(at + 1)];
}

async function readSecret(name: string, place: string): Promise<string> {
  if (place === FROM_STDIN && process.stdin.isTTY) {
    return password({ message: `${name} (hidden)` });
  }
  if (place === FROM_STDIN) return text(process.stdin);
  try {
    return await readFile(place, "utf8");
  } catch {
    throw new Failure(`The file for ${name} cannot be read`);
  }
}

/** What a person set with flags. `isSecret` says which names may not hold their value in the command itself. */
export async function readGiven(
  { set = [], setFile = [] }: GivenOptions,
  isSecret: (name: string) => boolean,
): Promise<Given> {
  const given = new Map<string, string>();
  const add = (name: string, value: string) => {
    if (given.has(name)) throw new Failure(`${name} is set twice`);
    given.set(name, value);
  };
  for (const entry of set) {
    const [name, value] = parted(entry, "--set");
    if (isSecret(name)) {
      throw new Failure(
        `${name} is a secret, and a command stays in your shell's history. Nothing was written.\nGive it with --set-file ${name}=- which asks for it, or reads it from a pipe. --set-file ${name}=<file> reads a file.\nIf the one you typed is real, replace it at its provider.`,
      );
    }
    add(name, value);
  }
  const places = setFile.map((entry) => parted(entry, "--set-file"));
  const piped = places.filter(([, place]) => place === FROM_STDIN);
  if (piped.length > 1 && !process.stdin.isTTY) {
    throw new Failure("Only one --set-file can read from a pipe");
  }
  for (const [name, place] of places) {
    add(name, (await readSecret(name, place)).replace(/\r?\n$/, ""));
  }
  return given;
}
