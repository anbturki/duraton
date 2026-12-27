import { refuseMovedKeys } from "./check/index.ts";
import {
  ALLOWED_ORIGINS,
  BUILT_IN,
  COMPOSE_FILE,
  CORE_COMPOSE_FILE,
  ENV_FILE,
  FOREIGN_PREFIX,
  GATEWAY,
  GATEWAY_COMPOSE_FILE,
  GATEWAY_PORT,
  POSTGRES_PORT,
  SHARED_VALUES,
  type SharedValue,
  STATE_FILE,
} from "./constants.ts";
import { type Draft, SECRET_NAME } from "./draft.ts";
import { randomHex, randomSecret } from "./env-file.ts";
import { Failure } from "./failure.ts";
import {
  appPasswordVariableOf,
  type Manifest,
  ownVariablesOf,
  passwordVariableOf,
  portVariablesOf,
  type Setting,
} from "./manifest.ts";
import { readProjectFile } from "./project-files.ts";
import { CORE_SERVICES } from "./render-core.ts";
import {
  loginOf,
  moduleFiles,
  routesOf,
  serviceNamesOf,
  tokensOf,
  withKeySet,
  withOthers,
} from "./render-module.ts";
import {
  GATEWAY_PORT_SETTING,
  type Missing,
  missingIn,
  moduleGroup,
  ORIGINS_SETTING,
  POSTGRES_PORT_SETTING,
  portIn,
  portSettingsOf,
  problemWith,
  projectGroup,
} from "./settings.ts";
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
    comment: ORIGINS_SETTING.description,
    make: () => ORIGINS_SETTING.default,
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
  await planProjectPort(draft, POSTGRES_PORT_SETTING, CORE_COMPOSE_FILE);
  await draft.writeCore();
  await draft.writeGateway();
}

/** Projects of earlier releases do not have the name in `.env`. It stays out while it would not be used: the shell sets it, or the person's own file may not read it. */
async function planProjectPort(
  draft: Draft,
  { name, description, default: port }: Setting,
  file: string,
): Promise<void> {
  const isAsked = draft.given.has(name) || draft.value(name) !== undefined;
  const isUsed =
    process.env[name] === undefined && !(await draft.isEdited(file));
  if (isAsked || isUsed) draft.variable(name, description, () => port);
}

export function requireProject(draft: Draft): void {
  if (draft.hasProject) return;
  throw new Failure(`There is no ${STATE_FILE} here. Run init first.`);
}

/** `writeGateway` follows once every module of the command is planned, as its routes come from all of them. */
export async function planGateway(draft: Draft): Promise<void> {
  requireProject(draft);
  draft.state.gateway = true;
  await planProjectPort(draft, GATEWAY_PORT_SETTING, GATEWAY_COMPOSE_FILE);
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
  const { checks, service } = loaded.manifest;
  if (checks.length || service.whenAdded) {
    throw new Failure(
      `Refused: ${name} asks to try your keys or to be given those of other modules, which only a module of this package may do`,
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
  for (const setting of portSettingsOf(manifest)) {
    const { name, description, default: port } = setting;
    const owner = draft.portOwner(port, name);
    const isDefault = draft.value(name) === undefined && !draft.given.has(name);
    if (isDefault && owner !== undefined) {
      throw new Failure(
        `Port ${port} is taken by ${owner}. Set ${name} to another one, on the page or with --set ${name}=<port>.`,
      );
    }
    draft.variable(name, description, () => port);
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
    const isAsked =
      draft.given.has(setting.name) || draft.value(setting.name) !== undefined;
    if (setting.more && !isAsked) {
      draft.refuseFromShell(setting.name);
      continue;
    }
    draft.variable(
      setting.name,
      `${manifest.title}: ${setting.description}`,
      () => setting.default,
    );
  }
}

/** What a person sets may need another value beside it. One this tool wrote, now or in an earlier release, makes way. */
function planAlongside(draft: Draft, { settings }: Manifest): void {
  for (const { name, alongside = {} } of settings) {
    if (!draft.given.has(name)) continue;
    for (const [other, value] of Object.entries(alongside)) {
      const theirs = settings.find((each) => each.name === other);
      const current = draft.value(other);
      if (!theirs || current === undefined || draft.given.has(other)) continue;
      const isOurs =
        current === theirs.default || theirs.replaces.includes(current);
      if (isOurs) draft.change(other, theirs.description, value);
    }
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

/** What a person sets must reach the file they keep, or the module would go on with what the file says. */
async function refuseUnread(draft: Draft, manifest: Manifest): Promise<void> {
  const { folder } = manifest.service;
  if (!folder?.reads) return;
  const { variable, settings, change } = folder.reads;
  const asked = settings.filter((name) => draft.given.has(name));
  if (!asked.length) return;
  const { file, lines } = folder.starter;
  const path = `${folder.name}/${file}`;
  const text = await readProjectFile(draft.root, path);
  if (text === null || text.includes(variable)) return;
  const body = lines.findIndex((line) => line.startsWith("export "));
  const head = lines.slice(0, body).filter((line) => !line.startsWith("//"));
  throw new Failure(
    [
      `${path} is yours and does not read ${variable}, so ${asked.join(", ")} would change nothing. Nothing was written.`,
      `${change}:`,
      "",
      ...head,
    ].join("\n"),
  );
}

/** Names what a person set that a compose.yaml they changed does not use. */
async function adviseOnUnused(
  draft: Draft,
  path: string,
  names: readonly string[],
): Promise<void> {
  const asked = names.filter((name) => draft.given.has(name));
  if (!asked.length || !(await draft.isEdited(path))) return;
  const text = (await readProjectFile(draft.root, path)) ?? "";
  const unused = asked.filter(
    (name) => !new RegExp(`\\$\\{?${name}\\b`).test(text),
  );
  if (!unused.length) return;
  draft.notices.push(
    `You changed ${path}, and it does not use ${unused.join(", ")}. While you keep your version, that does nothing.`,
  );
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
  const complete = withOthers(
    loaded.manifest,
    Object.keys(draft.state.modules),
  );
  const manifest =
    signIn && isBuiltIn(loaded) ? withKeySet(complete, signIn) : complete;
  refuseClashes(draft, loaded);
  await refuseUnread(draft, manifest);
  claimVariables(draft, loaded);
  planVariables(draft, manifest);
  planAlongside(draft, manifest);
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
export async function withNeeded(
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

const callsOthers = ({ manifest }: LoadedManifest) =>
  manifest.service.whenAdded !== undefined;

/** Writes the modules that are given the keys of others, once it is known which others there are. */
async function planCallers(
  draft: Draft,
  added: readonly LoadedManifest[],
  isListChanged: boolean,
): Promise<void> {
  const known = [...(await knownModules(draft)).values()];
  const isAdded = ({ manifest }: LoadedManifest) =>
    added.some((each) => each.manifest.name === manifest.name);
  const installed = known.filter((each) => !isAdded(each));
  const due = isListChanged ? [...added, ...installed] : added;
  for (const loaded of due.filter(callsOthers)) {
    const { name, version, service } = loaded.manifest;
    const earlier = draft.state.modules[name]?.version;
    if (!isAdded(loaded) && earlier !== version) {
      draft.notices.push(
        `${name} goes from ${earlier} to ${version} with this.`,
      );
    }
    await planAdd(draft, loaded);
    const others = Object.keys(service.whenAdded ?? {}).filter((each) =>
      Object.hasOwn(draft.state.modules, each),
    );
    const isWritten = draft.changes.some(
      ({ path }) => path === `modules/${name}/${COMPOSE_FILE}`,
    );
    if (!isWritten || !others.length) continue;
    draft.notices.push(
      `${name} is given the server keys of ${others.join(", ")}. Whoever signs in to it can use them.`,
    );
  }
}

/** An address the tool wrote follows its port. One a person wrote stays. */
function followPorts(draft: Draft, { settings }: Manifest): void {
  for (const setting of settings) {
    const { name, description, default: address } = setting;
    const port = portIn(setting);
    const current = draft.value(name);
    if (port === null || current === undefined) continue;
    const before = draft.valueBefore(port);
    const after = draft.value(port);
    const isSettled = current === address || draft.given.has(name);
    if (isSettled || before === undefined || before === after) continue;
    const written = address.replace(`\${${port}}`, before);
    if (current === written && draft.isAbove(port, name)) {
      draft.change(name, description, address);
    } else {
      draft.notices.push(
        `${name} in ${ENV_FILE} stays ${current}. Change it too if it should name the new ${port}.`,
      );
    }
  }
}

/** Holds what a person set to what the settings of these modules allow. A problem never says the value. */
export async function planSettings(
  draft: Draft,
  added: readonly Manifest[],
): Promise<void> {
  const known = [...(await knownModules(draft)).values()];
  const inProject = [...added, ...known.map(({ manifest }) => manifest)];
  const groups = [
    projectGroup(inProject, draft.state.gateway),
    ...added.map(moduleGroup),
  ];
  const settings = new Map(
    groups.flatMap((each) =>
      each.settings.map((setting) => [setting.name, setting] as const),
    ),
  );
  for (const [name, value] of draft.given) {
    const setting = settings.get(name);
    if (setting === undefined) {
      const owner = known.find(({ manifest }) =>
        ownVariablesOf(manifest).includes(name),
      )?.manifest.name;
      throw new Failure(
        owner !== undefined && !added.some((each) => each.name === owner)
          ? `${name} belongs to ${owner}. Name that module too.`
          : `There is no setting named ${name} here. There are: ${[...settings.keys()].join(", ")}`,
      );
    }
    const problem = problemWith(setting, value);
    if (problem !== null) throw new Failure(`${problem}. Nothing was written.`);
    draft.variable(name, setting.description, () => value);
  }
  for (const name of draft.given.keys()) {
    const setting = settings.get(name);
    if (setting === undefined) continue;
    const partner = setting.with;
    if (draft.value(name) && partner && !draft.value(partner)) {
      throw new Failure(
        `${name} needs ${partner} as well. Nothing was written.`,
      );
    }
    if (name.endsWith("_PORT")) {
      const owner = draft.portOwner(draft.value(name) ?? "", name);
      if (owner !== undefined) {
        throw new Failure(
          `Port ${draft.value(name)} is taken by ${owner}. Choose another for ${name}.`,
        );
      }
    }
  }
  for (const manifest of added) followPorts(draft, manifest);
}

/** Says which names hold a secret. One that neither this package nor `chosen` knows is judged by how it reads. */
export async function secretNames(
  chosen: readonly LoadedManifest[],
): Promise<(name: string) => boolean> {
  const builtIn = openRegistry(undefined);
  const { modules } = await builtIn.index();
  const manifests = await Promise.all(
    modules.map(({ name }) => loadManifest(name, builtIn)),
  );
  const settingsOf = (loaded: readonly LoadedManifest[]) =>
    loaded.flatMap(({ manifest }) => moduleGroup(manifest).settings);
  const isSecret = new Map(
    settingsOf(manifests).map(({ name, secret }) => [name, secret] as const),
  );
  // One from elsewhere can only add to the secrets.
  for (const { name, secret } of settingsOf(chosen)) {
    if (secret) isSecret.set(name, true);
  }
  return (name) => isSecret.get(name) ?? SECRET_NAME.test(name);
}

export interface Todo {
  readonly missing: readonly Missing[];
  readonly afterwards: Manifest["afterwards"];
}

/** What the project's own modules still wait for, once the draft is written. */
export async function todoOf(
  draft: Draft,
  added: readonly LoadedManifest[],
): Promise<Todo> {
  const known = [...(await knownModules(draft)).values()];
  return {
    missing: known.flatMap(({ manifest }) =>
      missingIn(manifest, (name) => draft.value(name)),
    ),
    afterwards: added
      .filter(isBuiltIn)
      .flatMap(({ manifest }) => manifest.afterwards),
  };
}

export async function manifestsOf(draft: Draft): Promise<Manifest[]> {
  return [...(await knownModules(draft)).values()].map(
    ({ manifest }) => manifest,
  );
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
  await adviseOnUnused(draft, CORE_COMPOSE_FILE, [POSTGRES_PORT]);
  await adviseOnUnused(draft, GATEWAY_COMPOSE_FILE, [GATEWAY_PORT]);
  for (const { manifest } of added) {
    const names = moduleGroup(manifest).settings.map(({ name }) => name);
    const shared = manifest.uses.filter((name) => name === ALLOWED_ORIGINS);
    await adviseOnUnused(draft, `modules/${manifest.name}/${COMPOSE_FILE}`, [
      ...names,
      ...shared,
    ]);
  }
  // A project made by an earlier release has its core files.
  if (added.length && !draft.isNew) {
    draft.start();
    await planProjectPort(draft, POSTGRES_PORT_SETTING, CORE_COMPOSE_FILE);
    await draft.writeCore();
  }
  const listNow = () => Object.keys(draft.state.modules).join();
  const list = listNow();
  const restored = signInNow();
  for (const name of removed) await planRemove(draft, name);
  // First, so the others are written for it at once.
  const signIn = added.filter(({ manifest }) => manifest.tokens);
  const rest = added.filter(
    (each) => !each.manifest.tokens && !callsOthers(each),
  );
  for (const each of [...signIn, ...rest]) await planAdd(draft, each);
  if (removed.length) await refuseUnmetNeeds(draft);
  const planned = signInNow();
  if (planned !== recorded || planned !== restored) {
    await planTokenChecks(
      draft,
      added.map(({ manifest }) => manifest.name),
    );
  }
  await planCallers(draft, added, listNow() !== list);
  await planSettings(
    draft,
    added.map(({ manifest }) => manifest),
  );
  refuseMovedKeys(
    draft,
    added.map(({ manifest }) => manifest),
  );
  return added;
}

export const isBuiltIn = ({ source }: LoadedManifest) => source === BUILT_IN;
