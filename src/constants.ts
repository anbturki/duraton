export const PRODUCT = "duraton";
export const SCHEMA_VERSION = 1;

export const MODULE_KINDS = [
  "data",
  "compute",
  "access",
  "network",
  "other",
] as const;
export type ModuleKind = (typeof MODULE_KINDS)[number];

/** How a container says it is ready. A manifest names one, and never writes the command. */
export const HEALTH_PROBE = {
  image: "image",
  command: "command",
  bun: "bun",
  wget: "wget",
} as const;

export const SECRET_ENCODINGS = ["hex", "base64url"] as const;
export type SecretEncoding = (typeof SECRET_ENCODINGS)[number];

/** What a setting may hold. The page draws a field for each, and one check reads them all. */
export const SETTING_KIND = {
  text: "text",
  choice: "choice",
  number: "number",
  url: "url",
  urls: "urls",
} as const;

export const URL_PROTOCOLS = ["http", "https", "smtp", "smtps"] as const;

/** Who can say whether a key works. Each has one file in `src/check`. */
export const CHECK_KIND = {
  modelKey: "model-key",
  smtpLogin: "smtp-login",
  s3: "s3",
} as const;
export type CheckKind = (typeof CHECK_KIND)[keyof typeof CHECK_KIND];

export const MODEL_PROVIDER = {
  anthropic: "anthropic",
  openai: "openai",
  compatible: "compatible",
} as const;

export const DATABASE_PLACE = { app: "app", own: "own" } as const;

/** Postgres roles a module's login may act as. `app` owns the project's tables. */
export const DATABASE_ROLES = ["anon", "authenticated", "app"] as const;
export type DatabaseRole = (typeof DATABASE_ROLES)[number];

/** Extensions in the official Postgres image that a module may ask for. */
export const DATABASE_EXTENSIONS = ["pg_trgm"] as const;

export const SHARED_VALUES = [
  "JWT_SECRET",
  "PUBLISHABLE_KEY",
  "SECRET_KEY",
  "ALLOWED_ORIGINS",
] as const;
export type SharedValue = (typeof SHARED_VALUES)[number];

/** What a module can do with each shared value, in the words shown before it is added. */
export const SHARED_VALUE_MEANING: Readonly<Record<SharedValue, string>> = {
  JWT_SECRET: "checks user tokens, and could sign one for any user",
  PUBLISHABLE_KEY: "the key apps send",
  SECRET_KEY: "the key your servers send, which no access rule binds",
  ALLOWED_ORIGINS: "the browser origins you allow",
};

/** What a module that checks tokens is told about the project's sign-in module. All of it is public. */
export const TOKEN_VALUES = [
  "KEY_SET_URL",
  "KEY_SET_HOST",
  "TOKEN_ISSUER",
  "TOKEN_AUDIENCE",
] as const;
export type TokenValue = (typeof TOKEN_VALUES)[number];

/** Names the project uses itself, and names whose settings another tool would read from `.env`, such as `COMPOSE_FILE` or `NODE_OPTIONS`. */
export const RESERVED_NAMES: readonly string[] = [
  "app",
  "bun",
  "compose",
  "core",
  "database",
  "docker",
  "dyld",
  "gateway",
  "git",
  "ld",
  "node",
  "npm",
  "postgres",
  "python",
];

/** Starts the name of every module from another registry, and so its services, variables, login and volumes. Nothing of the project's own starts with it. */
export const FOREIGN_PREFIX = "x-";

/** First and only place a superuser's session looks up a name, so nothing another login made can stand in for it. */
export const ADMIN_SEARCH_PATH = "pg_catalog,pg_temp";

export const GATEWAY = "gateway";
export const BUILT_IN = "built-in";

export const STATE_FILE = "modules.json";
export const ENV_FILE = ".env";
export const DATABASE_FILE = "database.sql";
export const COMPOSE_FILE = "compose.yaml";
export const GITIGNORE_FILE = ".gitignore";
export const LOCK_FILE = ".duraton.lock";

export const IMAGES = {
  postgres:
    "postgres:18-alpine@sha256:8b91ad9fee480dd9c050dd82285299bd6922db2a7cf19afb00fdb936ec561ce5",
  caddy:
    "caddy:2.11.9-alpine@sha256:003a97808e781aa9f7e75cc2f43d34d461099031faf5e20faefb9f61126836f0",
} as const;

export const CORE_COMPOSE_FILE = "modules/core/compose.yaml";
export const GATEWAY_COMPOSE_FILE = "modules/gateway/compose.yaml";

export const POSTGRES_PORT = "POSTGRES_PORT";
/** The name containers have for the machine they run on. */
export const THIS_MACHINE = "host.docker.internal";
export const GATEWAY_PORT = "GATEWAY_PORT";
export const ALLOWED_ORIGINS = "ALLOWED_ORIGINS";

export const DEFAULT_PORTS = { gateway: 3830, postgres: 3831 } as const;
