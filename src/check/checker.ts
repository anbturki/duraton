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
