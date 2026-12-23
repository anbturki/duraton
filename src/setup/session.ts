import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import type { IncomingMessage } from "node:http";

const TOKEN_BYTES = 32;
const SCHEME = "Bearer ";

const newToken = () => randomBytes(TOKEN_BYTES).toString("base64url");
const digest = (text: string) => createHash("sha256").update(text).digest();
const isSame = (given: string, expected: string) =>
  timingSafeEqual(digest(given), digest(expected));

/**
 * The first token is in the address, after the `#`, where no server or log sees it. It works once, for a key that the
 * page keeps in its own tab. There is no cookie: a browser sends those to every port of this machine.
 */
export class Session {
  readonly token = newToken();
  private key: string | null = null;

  /** The key, or null when the token is wrong or was used before. */
  trade(given: string): string | null {
    if (this.key !== null || !isSame(given, this.token)) return null;
    this.key = newToken();
    return this.key;
  }

  get isTraded(): boolean {
    return this.key !== null;
  }

  isOpen({ headers }: IncomingMessage): boolean {
    const given = headers.authorization;
    if (this.key === null || !given?.startsWith(SCHEME)) return false;
    return isSame(given.slice(SCHEME.length), this.key);
  }
}
