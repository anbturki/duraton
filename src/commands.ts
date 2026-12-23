import {
  BUILT_IN,
  COMPOSE_FILE,
  ENV_FILE,
  FOREIGN_PREFIX,
  GATEWAY,
  SHARED_VALUES,
  type SharedValue,
  STATE_FILE,
} from "./constants.ts";
import type { Draft } from "./draft.ts";
import { randomHex, randomSecret } from "./env-file.ts";
import { Failure } from "./failure.ts";
import {
  appPasswordVariableOf,
  type Manifest,
  ownVariablesOf,
  passwordVariableOf,
  portVariableOf,
  portVariablesOf,
} from "./manifest.ts";
import { CORE_SERVICES } from "./render-core.ts";
import {
  loginOf,
  moduleFiles,
  routesOf,
  serviceNamesOf,
  tokensOf,
  withKeySet,
} from "./render-module.ts";
import { type LoadedManifest, loadManifest, openRegistry } from "./source.ts";
import type { InstalledTokens } from "./state.ts";

const SECRET_BYTES = 32;

const SHARED: Readonly<
  Record<SharedValue, { comment: string; make: () => string }>
> = {
  JWT_SECRET: {
    comment: "Signs your users' tokens (HS256). Keep it on servers",
    make: () => randomHex(SECRET_BYTES),
  },
  PUBLISHABLE_KEY: {
    comment: "The key your app sends. Safe in a browser",
    make: () => `publishable_${randomHex(SECRET_BYTES)}`,
  },
  SECRET_KEY: {
    comment: "The key your servers send. No access rule binds it",
    make: () => `secret_${randomHex(SECRET_BYTES)}`,
  },
  ALLOWED_ORIGINS: {
    comment:
      "Browser origins that may call, split by commas, such as https://app.example.com",
    make: () => "",
  },
};

export async function planInit(draft: Draft): Promise<void> {
  draft.start();
  const secret = () => randomHex(SECRET_BYTES);
  draft.variable("POSTGRES_PASSWORD", "The Postgres superuser", secret);
  draft.variable(
    "APP_DB_PASSWORD",
    "The login app, which owns your tables",
    secret,
  );
  await draft.writeCore();
  await draft.writeGateway();
}

export function requireProject(draft: Draft): void {
  if (draft.hasProject) return;
  throw new Failure(`There is no ${STATE_FILE} here. Run init first.`);
}

/** `writeGateway` follows once every module of the command is planned, as its routes come from all of them. */
export function planGateway(draft: Draft): void {
  requireProject(draft);
  draft.state.gateway = true;
}

const ownerOf = ({ manifest, source }: LoadedManifest) =>
  `${manifest.name} from ${source}`;

/** Keeps a module from elsewhere to names no part of the project, now or later, can have. */
function refuseBorrowedNames(loaded: LoadedManifest): void {
  const { name, postgres } = loaded.manifest;
  const isForeignName = name.startsWith(FOREIGN_PREFIX);
  if (loaded.manifest.tokens && !isBuiltIn(loaded)) {
    throw new Failure(
      `Refused: ${name} asks to sign the tokens other modules accept, which only a module of this package may do`,
    );
  }
  if (loaded.manifest.needs.length && !isBuiltIn(loaded)) {
    throw new Failure(
      `Refused: ${name} asks for the keys of another module, which only a module of this package may do`,
    );
  }
  if (loaded.manifest.service.folder && !isBuiltIn(loaded)) {
    throw new Failure(
      `Refused: ${name} asks for a folder of your project, which only a module of this package may do`,
    );
  }
  if (isBuiltIn(loaded)) {
    if (isForeignName) throw new Failure(`${name} is not a built-in name`);
    return;
  }
  if (!isForeignName) {
    throw new Failure(
      `Refused: the name of a module from another registry starts with ${FOREIGN_PREFIX}, and this one is ${name}`,
    );
  }
  const schema = postgres?.login?.schema;
  if (schema !== undefined && schema !== loginOf(name)) {
    throw new Failure(
      `Refused: the schema of ${name} must be ${loginOf(name)}, and it asks for ${schema}`,
    );
  }
}

function claimVariables(draft: Draft, loaded: LoadedManifest): void {
  const { manifest } = loaded;
  const owner = ownerOf(loaded);
  const { owners } = draft.state;
  for (const name of ownVariablesOf(manifest)) {
    const earlier = Object.hasOwn(owners, name) ? owners[name] : undefined;
    if (earlier !== undefined && earlier !== owner) {
      throw new Failure(
        `${name} in .env was made for ${earlier}, whose data may still be here. Use another project for ${owner}.`,
      );
    }
    const isPort = portVariablesOf(manifest).includes(name);
    const isYours = earlier === undefined && draft.value(name) !== undefined;
    if (isYours && !isPort && !isBuiltIn(loaded)) {
      throw new Failure(
        `${name} is already in .env and was not made for ${owner}. Rename or remove it first, so the module does not get its value.`,
      );
    }
    owners[name] = owner;
  }
}

function refuseClashes(
  draft: Draft,
  { manifest, source }: LoadedManifest,
): void {
  const { [manifest.name]: installed, ...others } = draft.state.modules;
  if (installed && installed.source !== source) {
    throw new Failure(
      `${manifest.name} is already here from another registry (${installed.source}). Remove it first.`,
    );
  }
  const own = serviceNamesOf(manifest);
  const core = own.find((each) => CORE_SERVICES.includes(each));
  if (core) throw new Failure(`${core} is a service of the project itself`);
  const routes = routesOf(manifest);
  for (const [name, other] of Object.entries(others)) {
    const service = own.find((each) => other.services.includes(each));
    if (service)
      throw new Failure(
        `${manifest.name} and ${name} both have a service named ${service}`,
      );
    const variable = ownVariablesOf(manifest).find((each) =>
      other.variables.includes(each),
    );
    if (variable)
      throw new Failure(`${manifest.name} and ${name} both use ${variable}`);
    for (const { path } of routes) {
      const overlaps = other.routes.some(
        (each) =>
          `${each.path}/`.startsWith(`${path}/`) ||
          `${path}/`.startsWith(`${each.path}/`),
      );
      if (overlaps)
        throw new Failure(
          `${manifest.name} and ${name} both answer at ${path}`,
        );
    }
  }
}

function planPorts(draft: Draft, manifest: Manifest): void {
  const ports = [
    {
      variable: portVariableOf(manifest.name),
      title: manifest.title,
      port: manifest.service.port.host,
    },
    ...manifest.companions.map((each) => ({
      variable: portVariableOf(manifest.name, each.name),
      title: `${manifest.title} ${each.name}`,
      port: each.port.host,
    })),
  ];
  for (const { variable, title, port } of ports) {
    const owner = draft.usedPorts().get(String(port));
    const isFree = owner === undefined || owner === variable;
    if (draft.value(variable) === undefined && !isFree) {
      throw new Failure(
        `Port ${port} is taken by ${owner}. Add ${variable}=<another port> to .env and try again.`,
      );
    }
    draft.variable(variable, `${title}: port on 127.0.0.1`, () => String(port));
  }
}

function planVariables(draft: Draft, manifest: Manifest): void {
  for (const name of SHARED_VALUES) {
    if (!manifest.uses.includes(name)) continue;
    draft.variable(name, SHARED[name].comment, SHARED[name].make);
  }
  if (manifest.postgres?.logicalReplication) {
    draft.variable(
      "POSTGRES_WAL_LEVEL",
      `Needed by ${manifest.title}. Do not lower it: Postgres may then not start`,
      () => "logical",
    );
    if (draft.value("POSTGRES_WAL_LEVEL") !== "logical") {
      throw new Failure(
        `${manifest.name} needs POSTGRES_WAL_LEVEL=logical in .env`,
      );
    }
  }
  planPorts(draft, manifest);
  if (manifest.postgres?.login) {
    draft.variable(
      passwordVariableOf(manifest.name),
      `${manifest.title}: its database login`,
      () => randomHex(SECRET_BYTES),
    );
  }
  if (manifest.postgres?.appLogin) {
    draft.variable(
      appPasswordVariableOf(manifest.name),
      `${manifest.title}: its second login, to your app database`,
      () => randomHex(SECRET_BYTES),
    );
  }
  for (const secret of manifest.secrets) {
    draft.variable(
      secret.name,
      `${manifest.title}: ${secret.description}`,
      () => secret.prefix + randomSecret(secret.bytes, secret.encoding),
    );
  }
  for (const setting of manifest.settings) {
    draft.variable(
      setting.name,
      `${manifest.title}: ${setting.description}`,
      () => setting.default,
    );
  }
}

/** Only for modules of this package: a description from elsewhere would read as advice of this tool. */
function adviseOnSettings(draft: Draft, loaded: LoadedManifest): void {
  if (!isBuiltIn(loaded)) return;
  const { name: moduleName, version, settings } = loaded.manifest;
  for (const { name, description, default: value, replaces } of settings) {
    const current = draft.value(name);
    if (current === undefined || !replaces.includes(current)) continue;
    draft.notices.push(
      `${name} in ${ENV_FILE} is still ${current}, as an earlier version wrote it. It keeps working, but change it once ${moduleName} ${version} runs. New projects have ${value}. It holds: ${description}.`,
    );
  }
}

/** The module that signs people in, if the project has one. Never one from another registry, whatever the state says. */
function signInOf(draft: Draft): InstalledTokens | undefined {
  return Object.values(draft.state.modules).find(
    (each) => each.source === BUILT_IN && each.tokens,
  )?.tokens;
}

/** The project's modules of this package, by name, as this release describes them. One that only another release knows is left out. */
async function knownModules(
  draft: Draft,
): Promise<ReadonlyMap<string, LoadedManifest>> {
  const builtIn = openRegistry(undefined);
  const { modules } = await builtIn.index();
  const found = new Map<string, LoadedManifest>();
  for (const { name } of modules) {
    if (draft.state.modules[name]?.source !== BUILT_IN) continue;
    found.set(name, await loadManifest(name, builtIn));
  }
  return found;
}

/** Who signs people in is what the manifests say: an earlier release of this tool drops it from the state when it writes it. */
async function restoreSignIn(draft: Draft): Promise<void> {
  for (const [name, { manifest }] of await knownModules(draft)) {
    const installed = draft.state.modules[name];
    if (!installed) continue;
    if (!manifest.tokens) delete installed.tokens;
    else installed.tokens ??= tokensOf(manifest);
  }
}

async function planAdd(draft: Draft, loaded: LoadedManifest): Promise<void> {
  draft.start();
  const { source, digest } = loaded;
  const signIn = signInOf(draft);
  if (
    loaded.manifest.tokens &&
    signIn &&
    signIn.host !== loaded.manifest.name
  ) {
    throw new Failure(
      `${signIn.host} already signs people in here, and a project has one such module`,
    );
  }
  const manifest =
    signIn && isBuiltIn(loaded)
      ? withKeySet(loaded.manifest, signIn)
      : loaded.manifest;
  refuseClashes(draft, loaded);
  claimVariables(draft, loaded);
  planVariables(draft, manifest);
  adviseOnSettings(draft, loaded);
  const isUpdate = Object.hasOwn(draft.state.modules, manifest.name);
  draft.state.modules[manifest.name] = {
    version: manifest.version,
    source,
    digest,
    services: serviceNamesOf(manifest),
    variables: ownVariablesOf(manifest),
    routes: routesOf(manifest),
    tokens: tokensOf(manifest),
  };
  const secondLogin = draft.state.owners[appPasswordVariableOf(manifest.name)];
  await draft.write(
    moduleFiles(manifest, { appLogin: secondLogin === ownerOf(loaded) }),
  );
  draft.include(`modules/${manifest.name}/compose.yaml`);
  const { folder } = manifest.service;
  if (folder) {
    const { file, lines } = folder.starter;
    const path = `${folder.name}/${file}`;
    const isMade = await draft.writeOnce(path, `${lines.join("\n")}\n`);
    if (!isMade && !isUpdate) {
      draft.notices.push(
        `${path} is already here. ${manifest.name} will run it, with the keys it is given.`,
      );
    }
  }
}

async function planRemove(draft: Draft, name: string): Promise<void> {
  requireProject(draft);
  draft.start();
  if (name === GATEWAY && draft.state.gateway) {
    draft.state.gateway = false;
  } else if (Object.hasOwn(draft.state.modules, name)) {
    delete draft.state.modules[name];
  } else {
    throw new Failure("That module is not in this project");
  }
  await draft.remove(`modules/${name}/`);
  draft.exclude(`modules/${name}/compose.yaml`);
}

/** Writes the modules that check tokens again, for a sign-in module that came, changed or went. */
async function planTokenChecks(
  draft: Draft,
  added: readonly string[],
): Promise<void> {
  const known = await knownModules(draft);
  const checking = [...known.values()].filter(
    ({ manifest }) => manifest.service.keySet,
  );
  const names = checking.map(({ manifest }) => manifest.name);
  const others = Object.keys(draft.state.modules).filter(
    (name) => !known.has(name),
  );
  for (const loaded of checking) {
    const { name, version } = loaded.manifest;
    if (added.includes(name)) continue;
    const installed = draft.state.modules[name]?.version;
    if (installed !== version) {
      draft.notices.push(
        `${name} goes from ${installed} to ${version} with this.`,
      );
    }
    await planAdd(draft, loaded);
  }
  const signIn = signInOf(draft)?.host;
  const isKept = (name: string) => {
    const path = `modules/${name}/${COMPOSE_FILE}`;
    const change = draft.changes.find((each) => each.path === path);
    return change ? draft.isTheirs(change) : draft.keptEdits.includes(path);
  };
  const written = names.filter((name) => !isKept(name)).join(", ");
  const kept = names.filter(isKept).join(", ");
  if (written) {
    draft.notices.push(
      signIn
        ? `${written}: will accept the tokens of ${signIn}, and no longer those signed with JWT_SECRET.`
        : `${written}: will accept tokens signed with JWT_SECRET again, and no longer those of the sign-in module.`,
    );
  }
  if (kept) {
    draft.notices.push(
      signIn
        ? `${kept}: you changed its ${COMPOSE_FILE}. While you keep your version, it does not accept the tokens of ${signIn}, unless you set that yourself.`
        : `${kept}: you changed its ${COMPOSE_FILE}. While you keep your version, it accepts no tokens at all if it still names the sign-in module.`,
    );
  }
  if (others.length) {
    draft.notices.push(
      `${others.join(", ")}: not a module this release knows, so left as it is. If it checks tokens, look at which ones it accepts.`,
    );
  }
}

/** The modules to add, with those they cannot run without. */
async function withNeeded(
  draft: Draft,
  chosen: readonly LoadedManifest[],
): Promise<LoadedManifest[]> {
  const all = [...chosen];
  // Grows while it is read, so what a needed module needs comes too.
  for (const { manifest } of all) {
    for (const { module } of manifest.needs) {
      if (all.some((each) => each.manifest.name === module)) continue;
      const needed = await loadManifest(module, openRegistry(undefined));
      const { version } = needed.manifest;
      const installed = draft.state.modules[module]?.version;
      if (installed === undefined) {
        draft.notices.push(
          `${manifest.name} does not run without ${module}, so that one is added too.`,
        );
        all.push(needed);
      } else if (installed !== version) {
        draft.notices.push(
          `${manifest.name} was tested with ${module} ${version}, and here is ${installed}. To update it too, name both.`,
        );
      }
    }
  }
  return all;
}

async function refuseUnmetNeeds(draft: Draft): Promise<void> {
  for (const [name, { manifest }] of await knownModules(draft)) {
    const missing = manifest.needs.find(
      ({ module }) => !Object.hasOwn(draft.state.modules, module),
    );
    if (!missing) continue;
    throw new Failure(
      `${name} does not run without ${missing.module}. Keep that one, or remove ${name} too.`,
    );
  }
}

/** Everything one command changes in the list of modules. Answers what it adds, which may be more than was chosen. */
export async function planModules(
  draft: Draft,
  chosen: readonly LoadedManifest[],
  removed: readonly string[] = [],
): Promise<readonly LoadedManifest[]> {
  if (chosen.length) requireProject(draft);
  for (const each of chosen) refuseBorrowedNames(each);
  const added = await withNeeded(draft, chosen);
  const signInNow = () => JSON.stringify(signInOf(draft));
  const recorded = signInNow();
  await restoreSignIn(draft);
  // A project made by an earlier release has its core files.
  if (added.length && !draft.isNew) {
    draft.start();
    await draft.writeCore();
  }
  const restored = signInNow();
  for (const name of removed) await planRemove(draft, name);
  // First, so the others are written for it at once.
  const signIn = added.filter(({ manifest }) => manifest.tokens);
  const rest = added.filter(({ manifest }) => !manifest.tokens);
  for (const each of [...signIn, ...rest]) await planAdd(draft, each);
  if (removed.length) await refuseUnmetNeeds(draft);
  const planned = signInNow();
  if (planned !== recorded || planned !== restored) {
    await planTokenChecks(
      draft,
      added.map(({ manifest }) => manifest.name),
    );
  }
  return added;
}

export const isBuiltIn = ({ source }: LoadedManifest) => source === BUILT_IN;
