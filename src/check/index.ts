import { CHECK_KIND } from "../constants.ts";
import type { Draft } from "../draft.ts";
import { type Check, type Manifest, referencesIn } from "../manifest.ts";
import { type Outcome, refused } from "./checker.ts";
import { checkModelKey } from "./model-key.ts";
import { checkS3 } from "./s3.ts";
import { checkSmtpLogin } from "./smtp-login.ts";

export { CHECK_RESULT, type Outcome } from "./checker.ts";

const OWN_MACHINE = /^(localhost|127\.[\d.]+|\[::1\])$/;

export interface Checked extends Outcome {
  readonly module: string;
  /** The names in `.env` that hold what was tried. */
  readonly names: readonly string[];
}

const templatesOf = ({ kind: _, ...templates }: Check) =>
  Object.values(templates);

const namesOf = (check: Check) => [
  ...new Set(templatesOf(check).flatMap(referencesIn)),
];

function filled(
  check: Check,
  draft: Draft,
  defaults: ReadonlyMap<string, string>,
): Check {
  const entries = Object.entries(check).map(([field, template]) => [
    field,
    field === "kind" ? template : draft.resolvedIn(template, defaults),
  ]);
  return { ...check, ...Object.fromEntries(entries) };
}

/** The key that is tried, and the server it is tried at. An empty address is one the provider is known by. */
function subjectOf(check: Check): { key: string; address: string } {
  switch (check.kind) {
    case CHECK_KIND.modelKey:
      return { key: check.key, address: check.url };
    case CHECK_KIND.smtpLogin:
      return { key: check.url, address: check.url };
    case CHECK_KIND.s3:
      return { key: check.secretAccessKey, address: check.endpoint };
  }
}

function ask(check: Check): Promise<Outcome> {
  switch (check.kind) {
    case CHECK_KIND.modelKey:
      return checkModelKey(check);
    case CHECK_KIND.smtpLogin:
      return checkSmtpLogin(check);
    case CHECK_KIND.s3:
      return checkS3(check);
  }
}

/** Null when there is nothing to ask: no key yet, or a server of the project itself, which has not started. */
async function checkOne(check: Check, draft: Draft): Promise<Outcome | null> {
  const { key, address } = subjectOf(check);
  if (key === "") return null;
  if (address !== "" && !URL.canParse(address)) {
    return refused("The server's address in .env is not an address");
  }
  const host = address === "" ? "" : new URL(address).hostname;
  const services = Object.values(draft.state.modules).flatMap(
    (each) => each.services,
  );
  if (services.includes(host)) return null;
  if (OWN_MACHINE.test(host)) {
    return refused(
      `${host} is the container itself when a module calls it. For a server on this machine, write host.docker.internal`,
    );
  }
  return ask(check);
}

/** Tries the keys of these modules at their providers. With `onlyGiven`, those a person set just now. */
export async function checkKeys(
  draft: Draft,
  manifests: readonly Manifest[],
  onlyGiven: boolean,
): Promise<Checked[]> {
  const wanted = manifests.flatMap(({ name: module, checks, settings }) => {
    const defaults = new Map(
      settings.map((each) => [each.name, each.default] as const),
    );
    return checks.map((check) => ({
      module,
      check: filled(check, draft, defaults),
      names: namesOf(check),
    }));
  });
  const due = wanted.filter(
    ({ names }) => !onlyGiven || names.some((each) => draft.given.has(each)),
  );
  const all = await Promise.all(
    due.map(async ({ module, check, names }) => {
      const outcome = await checkOne(check, draft);
      return outcome && { module, names, ...outcome };
    }),
  );
  return all.filter((each) => each !== null);
}
