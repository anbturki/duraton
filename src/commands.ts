import {
  BUILT_IN,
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
} from "./render-module.ts";
import type { LoadedManifest } from "./source.ts";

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

/** Keeps a module from elsewhere to names no part of the project, now or later, can have. */
function refuseBorrowedNames(loaded: LoadedManifest): void {
  const { name, postgres } = loaded.manifest;
  const isForeignName = name.startsWith(FOREIGN_PREFIX);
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
  const { manifest, source } = loaded;
  const owner = `${manifest.name} from ${source}`;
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

export async function planAdd(
  draft: Draft,
  loaded: LoadedManifest,
): Promise<void> {
  requireProject(draft);
  draft.start();
  const { manifest, source, digest } = loaded;
  refuseBorrowedNames(loaded);
  refuseClashes(draft, loaded);
  claimVariables(draft, loaded);
  planVariables(draft, manifest);
  draft.state.modules[manifest.name] = {
    version: manifest.version,
    source,
    digest,
    services: serviceNamesOf(manifest),
    variables: ownVariablesOf(manifest),
    routes: routesOf(manifest),
  };
  await draft.write(moduleFiles(manifest));
  draft.include(`modules/${manifest.name}/compose.yaml`);
}

export async function planRemove(draft: Draft, name: string): Promise<void> {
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

export const isBuiltIn = ({ source }: LoadedManifest) => source === BUILT_IN;
