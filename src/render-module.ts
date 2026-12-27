import {
  ADMIN_SEARCH_PATH,
  DATABASE_FILE,
  DATABASE_PLACE,
  DATABASE_ROLES,
  type DatabaseRole,
  HEALTH_PROBE,
  THIS_MACHINE,
  type TokenValue,
} from "./constants.ts";
import {
  appPasswordVariableOf,
  type Container,
  type Health,
  keySetEnvironmentOf,
  type Manifest,
  passwordVariableOf,
  portVariableOf,
  replaceReferences,
  TEMPORARY_FOLDER,
} from "./manifest.ts";
import {
  DATABASE_READY,
  HARDENING,
  HEADER,
  required,
  STEP_RESTART,
  sqlStep,
  yamlFile,
} from "./render-core.ts";
import { portSettingsOf } from "./settings.ts";
import type { InstalledRoute, InstalledTokens } from "./state.ts";

const COMPLETED = { condition: "service_completed_successfully" };
const HEALTHY = { condition: "service_healthy" };
const LOGIN_COMMENT = "module login";

export const loginOf = (moduleName: string) => moduleName.replaceAll("-", "_");

export const appLoginOf = (moduleName: string) => `${loginOf(moduleName)}_app`;

const imageOf = ({ repository, tag, digest }: Container["image"]) =>
  `${repository}:${tag}@${digest}`;

/** Module names hold no underscore, so no two modules can make the same volume name. */
const volumeNameOf = (moduleName: string, volume: string) =>
  `${moduleName}_${volume}`;

const serviceNameOf = (moduleName: string, part: string) =>
  `${moduleName}-${part}`;

function healthcheckOf(health: Health, port: number) {
  const url = `http://127.0.0.1:${port}${health.path}`;
  const timing = { interval: "3s", timeout: "5s", retries: 40 };
  switch (health.probe) {
    case HEALTH_PROBE.image:
      return undefined;
    case HEALTH_PROBE.command:
      return { test: ["CMD", ...health.command], ...timing };
    case HEALTH_PROBE.bun: {
      const script = `const { ok } = await fetch('${url}'); process.exit(ok ? 0 : 1)`;
      return { test: ["CMD", "bun", "-e", script], ...timing };
    }
    case HEALTH_PROBE.wget:
      return { test: ["CMD", "wget", "-q", "--spider", url], ...timing };
  }
}

/** A setting may be left empty; a key, a password or a secret may not. */
function environmentOf(manifest: Manifest, env: Container["env"]) {
  const ports = new Map(
    portSettingsOf(manifest).map((each) => [each.name, each.default]),
  );
  const withPort = (name: string) => `\${${name}:-${ports.get(name)}}`;
  const defaults = new Map(
    manifest.settings.map((each) => [
      each.name,
      replaceReferences(each.default, withPort),
    ]),
  );
  const referenceTo = (name: string) => {
    if (name === "ALLOWED_ORIGINS") return `\${${name}-}`;
    const fallback = defaults.get(name);
    return fallback === undefined ? required(name) : `\${${name}-${fallback}}`;
  };
  return Object.fromEntries(
    Object.entries(env).map(([name, template]) => [
      name,
      replaceReferences(template, referenceTo),
    ]),
  );
}

/** A quota in place of `cpus`, which Docker refuses on a machine that has fewer. */
const CPU_PERIOD_MICROSECONDS = 100_000;

function confinementOf({ limits, readOnly }: Container) {
  const memory = limits?.memoryMb && `${limits.memoryMb}m`;
  const quota =
    limits?.cpus && Math.round(limits.cpus * CPU_PERIOD_MICROSECONDS);
  return {
    mem_limit: memory,
    memswap_limit: memory,
    cpu_period: quota && CPU_PERIOD_MICROSECONDS,
    cpu_quota: quota,
    pids_limit: limits?.processes,
    read_only: readOnly ? true : undefined,
    tmpfs: readOnly && [
      `${TEMPORARY_FOLDER}:size=${readOnly.tmpMb}m,mode=1777,noexec,nosuid,nodev`,
    ],
  };
}

function containerOf(
  manifest: Manifest,
  container: Container,
  portVariable: string,
) {
  const { port } = container;
  return {
    image: imageOf(container.image),
    command: container.command,
    environment: environmentOf(manifest, container.env),
    ports: [`127.0.0.1:\${${portVariable}:-${port.host}}:${port.container}`],
    volumes: container.volumes.length
      ? container.volumes.map(
          ({ name, path }) => `${volumeNameOf(manifest.name, name)}:${path}`,
        )
      : undefined,
    healthcheck: healthcheckOf(container.health, port.container),
    restart: "unless-stopped",
    stop_grace_period: container.stopSeconds && `${container.stopSeconds}s`,
    ...confinementOf(container),
    ...HARDENING,
  };
}

function setupStepOf(manifest: Manifest, dependsOn: object) {
  const { setup, service } = manifest;
  if (setup === undefined) return undefined;
  const all = environmentOf(manifest, service.env);
  const environment = Object.fromEntries(
    Object.entries(all).filter(([name]) => setup.env.includes(name)),
  );
  if (setup.adminUrlVariable) {
    const password = required("POSTGRES_PASSWORD");
    const options = encodeURIComponent(`-csearch_path=${ADMIN_SEARCH_PATH}`);
    environment[setup.adminUrlVariable] =
      `postgres://postgres:${password}@postgres:5432/app?sslmode=disable&options=${options}`;
  }
  return {
    image: imageOf(service.image),
    command: setup.command,
    environment,
    healthcheck: { disable: true },
    restart: STEP_RESTART,
    depends_on: dependsOn,
    ...confinementOf(service),
    ...HARDENING,
  };
}

interface Login {
  name: string;
  actAs: readonly DatabaseRole[];
  usesAppDatabase: boolean;
}

function loginSqlOf(login: Login): string[] {
  const { name, actAs, usesAppDatabase } = login;
  const lines = [
    "do $$",
    "begin",
    `  if not exists (select from pg_roles where rolname = '${name}') then`,
    `    create role ${name} login noinherit;`,
    `    comment on role ${name} is '${LOGIN_COMMENT}';`,
    "  end if;",
    `  if (select shobj_description(oid, 'pg_authid') from pg_roles where rolname = '${name}') is distinct from '${LOGIN_COMMENT}' then`,
    `    raise exception 'the role ${name} exists and is not this module''s';`,
    "  end if;",
    "end",
    "$$;",
    `alter role ${name} login password :'password';`,
  ];
  const others = DATABASE_ROLES.filter((role) => !actAs.includes(role));
  const revoked = usesAppDatabase ? others : [...others, "app_connect"];
  if (revoked.length) {
    lines.push(
      "",
      "-- What an earlier version had and this one does not ask for.",
      "set client_min_messages = error;",
      `revoke ${revoked.join(", ")} from ${name};`,
      "reset client_min_messages;",
      "",
    );
  }
  if (actAs.length) {
    lines.push(
      `grant ${actAs.join(", ")} to ${name} with inherit false, set true;`,
    );
  }
  if (usesAppDatabase) {
    lines.push(`grant app_connect to ${name} with inherit true, set false;`);
  }
  return lines;
}

/** Only a role this tool made: another module or the person may have one of that name. */
const endLoginSqlOf = (name: string): string[] => [
  "set client_min_messages = error;",
  "do $$",
  "begin",
  `  if exists (select from pg_roles where rolname = '${name}' and shobj_description(oid, 'pg_authid') = '${LOGIN_COMMENT}') then`,
  `    alter role ${name} nologin password null;`,
  `    revoke ${DATABASE_ROLES.join(", ")}, app_connect from ${name};`,
  "  end if;",
  "end",
  "$$;",
  "reset client_min_messages;",
  "select pg_terminate_backend(a.pid) from pg_stat_activity a join pg_roles r on r.oid = a.usesysid",
  `where r.rolname = '${name}' and not r.rolcanlogin;`,
];

/** What a project has of an earlier version of a module. */
export interface Leftovers {
  /** A second login, which this version does not ask for. */
  readonly appLogin: boolean;
}

/** The names in here passed the manifest's checks: lower-case letters, digits and underscores. */
function databaseSqlOf(
  manifest: Manifest,
  leftovers: Leftovers,
): string | null {
  const { postgres } = manifest;
  if (!postgres?.login) return null;
  const login = loginOf(manifest.name);
  const isOwn = postgres.database === DATABASE_PLACE.own;
  const lines = [
    `-- ${HEADER}`,
    `\\getenv password ${passwordVariableOf(manifest.name)}`,
    "",
    "-- Steps of several modules may run at once; this one waits for its turn.",
    "select pg_advisory_lock(hashtextextended('module databases', 0));",
    "",
    ...loginSqlOf({
      name: login,
      actAs: postgres.login.actAs,
      usesAppDatabase: !isOwn,
    }),
  ];
  if (postgres.appLogin) {
    lines.push(
      "",
      "-- A second login, which only acts as the roles below.",
      `\\getenv password ${appPasswordVariableOf(manifest.name)}`,
      ...loginSqlOf({
        name: appLoginOf(manifest.name),
        actAs: postgres.appLogin.actAs,
        usesAppDatabase: true,
      }),
    );
  } else if (leftovers.appLogin) {
    lines.push(
      "",
      "-- An earlier version had a second login. This one does not, so its access ends.",
      ...endLoginSqlOf(appLoginOf(manifest.name)),
    );
  }
  if (isOwn) {
    lines.push(
      "",
      `select 'create database ${login} owner ${login}'`,
      `where not exists (select from pg_database where datname = '${login}') \\gexec`,
      `revoke connect on database ${login} from public;`,
      `\\connect ${login}`,
    );
  }
  if (postgres.login.schema) {
    lines.push(
      `create schema if not exists ${postgres.login.schema} authorization ${login};`,
    );
  }
  for (const extension of postgres.extensions) {
    lines.push(`create extension if not exists ${extension} schema public;`);
  }
  return `${lines.join("\n")}\n`;
}

export function moduleFiles(
  manifest: Manifest,
  leftovers: Leftovers = { appLogin: false },
): ReadonlyMap<string, string> {
  const { name, postgres } = manifest;
  const files = new Map<string, string>();
  const services: Record<string, object> = {};
  const volumes: Record<string, object> = {};
  // `up --wait` fails on a finished step that nothing waits for, so a module without Postgres waits too.
  const before: Record<string, object> = {
    postgres: HEALTHY,
    [DATABASE_READY]: COMPLETED,
  };

  const sql = databaseSqlOf(manifest, leftovers);
  if (sql !== null) {
    const step = serviceNameOf(name, "database");
    const passwords = [passwordVariableOf(name)];
    if (postgres?.appLogin) passwords.push(appPasswordVariableOf(name));
    services[step] = {
      ...sqlStep(
        Object.fromEntries(passwords.map((each) => [each, required(each)])),
      ),
      depends_on: { ...before },
    };
    before[step] = COMPLETED;
    files.set(`modules/${name}/${DATABASE_FILE}`, sql);
  }
  for (const { module } of manifest.needs) before[module] = HEALTHY;
  const setup = setupStepOf(manifest, { ...before });
  if (setup) {
    const step = serviceNameOf(name, "setup");
    services[step] = setup;
    before[step] = COMPLETED;
  }
  for (const each of manifest.companions) {
    const companion = serviceNameOf(name, each.name);
    services[companion] = containerOf(
      manifest,
      each,
      portVariableOf(name, each.name),
    );
    before[companion] = HEALTHY;
  }
  const main = containerOf(manifest, manifest.service, portVariableOf(name));
  const { folder } = manifest.service;
  services[name] = {
    ...main,
    volumes: folder
      ? [...(main.volumes ?? []), `../../${folder.name}:${folder.path}:ro`]
      : main.volumes,
    extra_hosts: manifest.service.callsThisMachine
      ? [`${THIS_MACHINE}:host-gateway`]
      : undefined,
    depends_on: before,
  };
  for (const container of [manifest.service, ...manifest.companions]) {
    for (const volume of container.volumes)
      volumes[volumeNameOf(name, volume.name)] = {};
  }
  const compose = {
    services,
    volumes: Object.keys(volumes).length ? volumes : undefined,
  };
  files.set(`modules/${name}/compose.yaml`, yamlFile(compose));
  return files;
}

export function serviceNamesOf(manifest: Manifest): string[] {
  const { name } = manifest;
  const steps = [
    ...(manifest.postgres?.login ? ["database"] : []),
    ...(manifest.setup ? ["setup"] : []),
    ...manifest.companions.map((each) => each.name),
  ];
  return [name, ...steps.map((step) => serviceNameOf(name, step))];
}

export function routesOf(manifest: Manifest): InstalledRoute[] {
  const upstream = `${manifest.name}:${manifest.service.port.container}`;
  return manifest.routes.map((route) => ({ ...route, upstream }));
}

export function tokensOf({
  name,
  service,
  tokens,
}: Manifest): InstalledTokens | undefined {
  if (!tokens) return undefined;
  return {
    host: name,
    keySetUrl: `http://${name}:${service.port.container}${tokens.keySetPath}`,
    issuer: tokens.issuer,
    audience: tokens.audience,
  };
}

/** The manifest of a module that checks tokens, for a project with a sign-in module. The secret that could sign one goes, and only public values come. */
export function withKeySet(
  manifest: Manifest,
  { host, keySetUrl, issuer, audience }: InstalledTokens,
): Manifest {
  const { service } = manifest;
  if (!service.keySet) return manifest;
  const values: Readonly<Record<TokenValue, string>> = {
    KEY_SET_URL: keySetUrl,
    KEY_SET_HOST: host,
    TOKEN_ISSUER: issuer,
    TOKEN_AUDIENCE: audience,
  };
  const isTokenValue = (name: string): name is TokenValue =>
    Object.hasOwn(values, name);
  const env = Object.fromEntries(
    Object.entries(keySetEnvironmentOf(service)).map(([name, template]) => [
      name,
      replaceReferences(template, (found) =>
        isTokenValue(found) ? values[found] : `\${${found}}`,
      ),
    ]),
  );
  return {
    ...manifest,
    uses: manifest.uses.filter((name) => name !== "JWT_SECRET"),
    service: { ...service, env },
  };
}

/** The manifest of a module that calls others, with what it is given for the ones in the project. */
export function withOthers(
  manifest: Manifest,
  names: readonly string[],
): Manifest {
  const { service } = manifest;
  const added = Object.entries(service.whenAdded ?? {})
    .filter(([name]) => names.includes(name))
    .map(([, { env }]) => env);
  return {
    ...manifest,
    service: { ...service, env: Object.assign({}, service.env, ...added) },
  };
}

export const imagesOf = (manifest: Manifest) =>
  [manifest.service, ...manifest.companions].map(({ image }) => imageOf(image));
