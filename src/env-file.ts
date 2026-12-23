import { randomBytes } from "node:crypto";
import { parseEnv } from "node:util";
import type { SecretEncoding } from "./constants.ts";

export interface EnvLine {
  readonly name: string;
  readonly value: string;
  readonly comment: string;
}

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
    ({ name, value, comment }) => `# ${comment}\n${name}=${value}\n`,
  );
  return start + added.join("");
}

export const randomSecret = (bytes: number, encoding: SecretEncoding) =>
  randomBytes(bytes).toString(encoding);

export const randomHex = (bytes: number) => randomSecret(bytes, "hex");
