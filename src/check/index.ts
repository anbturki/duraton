import { CHECK_KIND, ENV_FILE, MODEL_PROVIDER } from "../constants.ts";
import type { Draft } from "../draft.ts";
import { Failure } from "../failure.ts";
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

const defaultsOf = ({ settings }: Manifest) =>
  new Map(settings.map((each) => [each.name, each.default] as const));

/** The fields that say where keys go, and the keys. A mail server's address holds its own login. */
function deliveryOf(
  check: Check,
  provider: string,
): { places: string[]; keys: string[] } {
  switch (check.kind) {
    case CHECK_KIND.modelKey:
      return {
        places:
          provider === MODEL_PROVIDER.compatible
            ? [check.provider, check.url]
            : [check.provider],
        keys: [check.key],
      };
    case CHECK_KIND.smtpLogin:
      return { places: [], keys: [] };
    case CHECK_KIND.s3:
      return {
        places: [check.endpoint],
        keys: [check.accessKeyId, check.secretAccessKey],
      };
  }
}

/** A key in `.env` was given for one server. Another one gets it only when a person gives it again. */
export function refuseMovedKeys(
  draft: Draft,
  manifests: readonly Manifest[],
): void {
  for (const manifest of manifests) {
    const defaults = defaultsOf(manifest);
    const before = (name: string) =>
      draft.valueBefore(name) ?? defaults.get(name) ?? "";
    for (const check of manifest.checks) {
      const now = filled(check, draft, defaults);
      const provider = now.kind === CHECK_KIND.modelKey ? now.provider : "";
      const { places, keys } = deliveryOf(check, provider);
      const moved = places
        .flatMap(referencesIn)
        .filter(
          (name) =>
            draft.given.has(name) && draft.given.get(name) !== before(name),
        );
      const old = keys
        .flatMap(referencesIn)
        .filter((name) => draft.valueBefore(name) && !draft.given.has(name));
      if (!moved.length || !old.length) continue;
      throw new Failure(
        `${moved.join(", ")} would send ${old.join(", ")} from ${ENV_FILE} to another server. Give the key for that server too, on the page or with ${old.map((name) => `--set-file ${name}=<file>`).join(" ")}. Nothing was written.`,
      );
    }
  }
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
  const wanted = manifests.flatMap((manifest) => {
    const defaults = defaultsOf(manifest);
    return manifest.checks.map((check) => ({
      module: manifest.name,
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
