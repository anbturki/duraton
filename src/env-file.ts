import { randomBytes } from "node:crypto";
import { parseEnv } from "node:util";
import { ENV_FILE, type SecretEncoding } from "./constants.ts";
import { Failure } from "./failure.ts";

export interface EnvLine {
  readonly name: string;
  readonly value: string;
  readonly comment: string;
  /** A person typed it, so nothing in it is read as `${NAME}`. */
  readonly isGiven: boolean;
}

/** Read the same by Compose, Node.js and Bun without quotes. */
const PLAIN = /^[A-Za-z0-9_./:=@,+*-]*$/;

/** Inside single quotes Compose, Node.js and Bun agree on everything but these. */
export const UNWRITABLE = /['\\\p{Cc}]/u;

const writtenAs = ({ value, isGiven }: EnvLine) =>
  isGiven && !PLAIN.test(value) ? `'${value}'` : value;

export function valuesIn(text: string): Readonly<Record<string, string>> {
  const values: Record<string, string> = Object.create(null);
  for (const [name, value] of Object.entries(parseEnv(text))) {
    if (value !== undefined) values[name] = value;
  }
  return values;
}

export function appendLines(text: string, lines: readonly EnvLine[]): string {
  if (!lines.length) return text;
  const start = text === "" || text.endsWith("\n") ? text : `${text}\n`;
  const added = lines.map(
    (line) => `# ${line.comment}\n${line.name}=${writtenAs(line)}\n`,
  );
  return start + added.join("");
}

const isLineOf = (name: string) => (line: string) =>
  new RegExp(`^\\s*(export\\s+)?${name}\\s*=`).test(line);

/** Compose reads the file from the top, so an address can only name a port above it. */
export function isAbove(text: string, first: string, second: string): boolean {
  const lines = text.split("\n");
  const at = lines.findIndex(isLineOf(first));
  return at !== -1 && at < lines.findLastIndex(isLineOf(second));
}

/** Puts a new value where the old one is, and refuses rather than touch anything else in the person's file. */
export function replaceValue(text: string, line: EnvLine): string {
  const lines = text.split("\n");
  const at = lines.findLastIndex(isLineOf(line.name));
  if (at !== -1) lines[at] = `${line.name}=${writtenAs(line)}`;
  const changed = lines.join("\n");
  const wanted = { ...valuesIn(text), [line.name]: line.value };
  const found = valuesIn(changed);
  const isExact =
    Object.keys(found).length === Object.keys(wanted).length &&
    Object.entries(wanted).every(([name, value]) => found[name] === value);
  if (isExact) return changed;
  throw new Failure(
    `${line.name} is written in ${ENV_FILE} in a way this tool does not change. Change it there by hand. Nothing was written.`,
  );
}

export const randomSecret = (bytes: number, encoding: SecretEncoding) =>
  randomBytes(bytes).toString(encoding);

export const randomHex = (bytes: number) => randomSecret(bytes, "hex");
