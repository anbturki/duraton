import { stringify } from "yaml";
import {
  ADMIN_SEARCH_PATH,
  DEFAULT_PORTS,
  GATEWAY,
  IMAGES,
  PRODUCT,
} from "./constants.ts";
import { digestOf } from "./project-files.ts";
import type { InstalledRoute } from "./state.ts";

export const HEADER = `Written by ${PRODUCT}. Yours to edit; compose.override.yaml at the project's root works too.`;

export const required = (name: string) => `\${${name}:?is missing in .env}`;

export const yamlFile = (content: object) =>
  `# ${HEADER}\n${stringify(content, { lineWidth: 0, aliasDuplicateObjects: false })}`;

export const HARDENING = {
  security_opt: ["no-new-privileges:true"],
  cap_drop: ["ALL"],
};

export const DATABASE_READY = "postgres-roles";
export const CORE_SERVICES: readonly string[] = [
  "postgres",
  DATABASE_READY,
  GATEWAY,
];

/** For steps that run once before a module. Postgres refuses one of two that grant rights on the same database at one moment; tried again, it succeeds. */
export const STEP_RESTART = "on-failure:5";

/** Postgres writes a statement that fails to its log, and some of these hold a password. */
const NO_STATEMENT_IN_LOG = "-c log_min_error_statement=panic";

/** One-shot SQL as the superuser, safe to repeat: it runs again on every `docker compose up`. */
export function sqlStep(environment: Readonly<Record<string, string>>) {
  return {
    image: IMAGES.postgres,
    entrypoint: [
      "psql",
      "-X",
      "-q",
      "-o",
      "/dev/null",
      "-v",
      "ON_ERROR_STOP=1",
      "-f",
      "/database.sql",
    ],
    environment: {
      PGHOST: "postgres",
      PGUSER: "postgres",
      PGDATABASE: "app",
      PGOPTIONS: `-c search_path=${ADMIN_SEARCH_PATH} ${NO_STATEMENT_IN_LOG}`,
      PGPASSWORD: required("POSTGRES_PASSWORD"),
      ...environment,
    },
    volumes: ["./database.sql:/database.sql:ro"],
    restart: STEP_RESTART,
    ...HARDENING,
  };
}

const CORE_SQL = `-- ${HEADER}
\\getenv app_password APP_DB_PASSWORD

do $$
begin
  if not exists (select from pg_roles where rolname = 'anon') then
    create role anon nologin noinherit;
  end if;
  if not exists (select from pg_roles where rolname = 'authenticated') then
    create role authenticated nologin noinherit;
  end if;
  if not exists (select from pg_roles where rolname = 'app') then
    create role app login noinherit;
  end if;
  if not exists (select from pg_roles where rolname = 'app_connect') then
    create role app_connect nologin;
  end if;
end
$$;

-- app owns the project's tables. Your server signs in as it, and switches to anon or
-- authenticated to act for a user.
alter role app password :'app_password';
grant anon, authenticated to app with inherit false, set true;
alter database app owner to app;
grant usage on schema public to anon, authenticated;

-- Only the logins of modules that use this database may connect to it.
revoke connect on database app from public;
grant connect on database app to app_connect;
`;

export function coreFiles(): ReadonlyMap<string, string> {
  const compose = {
    services: {
      postgres: {
        image: IMAGES.postgres,
        command: [
          "postgres",
          "-c",
          `wal_level=\${POSTGRES_WAL_LEVEL:-replica}`,
          "-c",
          "max_slot_wal_keep_size=1GB",
        ],
        environment: {
          POSTGRES_DB: "app",
          POSTGRES_PASSWORD: required("POSTGRES_PASSWORD"),
        },
        ports: [`127.0.0.1:\${POSTGRES_PORT:-${DEFAULT_PORTS.postgres}}:5432`],
        volumes: ["postgres:/var/lib/postgresql"],
        healthcheck: {
          test: [
            "CMD",
            "pg_isready",
            "-h",
            "127.0.0.1",
            "-U",
            "postgres",
            "-d",
            "app",
          ],
          interval: "2s",
          timeout: "3s",
          retries: 60,
        },
        restart: "unless-stopped",
      },
      [DATABASE_READY]: {
        ...sqlStep({ APP_DB_PASSWORD: required("APP_DB_PASSWORD") }),
        depends_on: { postgres: { condition: "service_healthy" } },
      },
    },
    volumes: { postgres: {} },
  };
  return new Map([
    ["modules/core/compose.yaml", yamlFile(compose)],
    ["modules/core/database.sql", CORE_SQL],
  ]);
}

function routeBlock({ path, stripPrefix, upstream }: InstalledRoute): string {
  const directive = stripPrefix ? "handle_path" : "handle";
  return `\t${directive} ${path}/* {\n\t\treverse_proxy ${upstream}\n\t}\n`;
}

export function gatewayFiles(
  routes: readonly InstalledRoute[],
): ReadonlyMap<string, string> {
  const caddyfile = `# ${HEADER}
{
	admin off
}

:8080 {
	handle /healthz {
		respond 200
	}
${routes.map(routeBlock).join("")}	handle {
		respond 404
	}
}
`;
  const compose = {
    services: {
      gateway: {
        image: IMAGES.caddy,
        ports: [`127.0.0.1:\${GATEWAY_PORT:-${DEFAULT_PORTS.gateway}}:8080`],
        volumes: ["./Caddyfile:/etc/caddy/Caddyfile:ro"],
        labels: { "routes.digest": digestOf(caddyfile) },
        healthcheck: {
          test: [
            "CMD",
            "wget",
            "-q",
            "--spider",
            "http://127.0.0.1:8080/healthz",
          ],
          interval: "5s",
          timeout: "3s",
          retries: 12,
        },
        restart: "unless-stopped",
        ...HARDENING,
        cap_add: ["NET_BIND_SERVICE"],
      },
    },
  };
  return new Map([
    ["modules/gateway/compose.yaml", yamlFile(compose)],
    ["modules/gateway/Caddyfile", caddyfile],
  ]);
}
