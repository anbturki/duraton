import { BlockList, isIP } from "node:net";
import { type CheckKind, THIS_MACHINE } from "../constants.ts";
import type { Check } from "../manifest.ts";

export const CHECK_RESULT = {
  accepted: "accepted",
  /** The provider said no, so it would not work once started either. */
  refused: "refused",
  /** The provider answered, and its answer does not prove the key. */
  unsure: "unsure",
  unreachable: "unreachable",
} as const;
export type CheckResult = (typeof CHECK_RESULT)[keyof typeof CHECK_RESULT];

export interface Outcome {
  readonly result: CheckResult;
  /** In this tool's own words: a provider's may quote the key. */
  readonly text: string;
}

export type CheckOf<Kind extends CheckKind> = Extract<
  Check,
  { readonly kind: Kind }
>;

/** Asks one kind of provider, and changes nothing there. */
export type Checker<Kind extends CheckKind> = (
  check: CheckOf<Kind>,
) => Promise<Outcome>;

export const CHECK_TIMEOUT_MS = 10_000;

/** The machine itself does not know the name its containers have for it. */
export const reachableHost = (hostname: string) =>
  hostname === THIS_MACHINE ? "127.0.0.1" : hostname;

const NEARBY = new BlockList();
NEARBY.addSubnet("127.0.0.0", 8);
NEARBY.addSubnet("10.0.0.0", 8);
NEARBY.addSubnet("172.16.0.0", 12);
NEARBY.addSubnet("192.168.0.0", 16);
NEARBY.addAddress("::1", "ipv6");
NEARBY.addSubnet("fc00::", 7, "ipv6");

/** This machine, or an address of a private network. Any other name may lead anywhere. */
export function isNearby(hostname: string): boolean {
  if (hostname === THIS_MACHINE || hostname === "localhost") return true;
  const address = hostname.replace(/^\[|\]$/g, "");
  const version = isIP(address);
  if (version === 0) return false;
  return NEARBY.check(address, version === 6 ? "ipv6" : "ipv4");
}

export const accepted = (text: string): Outcome => ({
  result: CHECK_RESULT.accepted,
  text,
});
export const refused = (text: string): Outcome => ({
  result: CHECK_RESULT.refused,
  text,
});
export const unsure = (text: string): Outcome => ({
  result: CHECK_RESULT.unsure,
  text,
});
export const unreachable = (text: string): Outcome => ({
  result: CHECK_RESULT.unreachable,
  text,
});
