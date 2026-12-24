# Manifest

One JSON file describes a module. The exact rules are in the [JSON Schema](../registry/schema/module.v1.json). A whole one: [rowseek.json](../registry/modules/rowseek.json).

| Field                                      | What it is                                                                                                                                             |
| ------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `schemaVersion`                            | `1`                                                                                                                                                    |
| `name`                                     | Lower-case letters, digits and hyphens. Names the service, its login and its folder. From another registry it starts with `x-`                         |
| `title`, `description`, `license`, `links` | Shown in lists                                                                                                                                         |
| `ability`                                  | For people who do not know the name: `title`, a word or two such as "File uploads", and `sentence`. May be left out                                    |
| `kind`                                     | `data`, `compute` (runs code), `access` (people and keys), `network` or `other`                                                                        |
| `version`                                  | The module's version                                                                                                                                   |
| `client`                                   | The npm package an app uses, and its version                                                                                                           |
| `postgres`                                 | What it needs from Postgres, below. Leave out for none                                                                                                 |
| `uses`                                     | Shared values it is given: `JWT_SECRET`, `PUBLISHABLE_KEY`, `SECRET_KEY`, `ALLOWED_ORIGINS`                                                            |
| `secrets`                                  | Values made at random for this module: `name`, `description`, `prefix`, `bytes`, `encoding`                                                            |
| `settings`                                 | Values a person may change: `name`, `description`, `default`, and `replaces`: earlier defaults a project is told to leave, for modules of this package |
| `needs`                                    | Other modules it calls, for modules of this package, below                                                                                             |
| `setup`                                    | A command of the module's own image, run before each start. It must be safe to repeat: it is tried again, up to 5 times, when it fails                 |
| `tokens`                                   | For the module that signs people in, below                                                                                                             |
| `service`                                  | The container, below                                                                                                                                   |
| `companions`                               | More containers it needs, each with a `name`                                                                                                           |
| `routes`                                   | Paths for the gateway: `path`, in lower case, and `stripPrefix` when the module does not know the path                                                 |

Names in `secrets` and `settings` start with the module's own: `ROWSEEK_`.

## `postgres`

| Field                | What it is                                                                                   |
| -------------------- | -------------------------------------------------------------------------------------------- |
| `minimumVersion`     | For readers. The project runs Postgres 18                                                    |
| `database`           | `app`, the project's own, or `own`, one named after the module                               |
| `login`              | Makes a login named after the module. Its password is `<NAME>_DB_PASSWORD`                   |
| `login.actAs`        | Roles it may switch to: `anon`, `authenticated`, `app`                                       |
| `login.schema`       | A schema made for it in the `app` database                                                   |
| `appLogin.actAs`     | Makes a second login, `<name>_app`, to the `app` database, that only switches to these roles |
| `extensions`         | `pg_trgm`                                                                                    |
| `logicalReplication` | Sets `wal_level` to `logical`                                                                |

If your module runs the user's own code, such as access rules and triggers, you can keep that code away from the module's own rights: ask for `appLogin`, run the code there, and leave `login.actAs` empty. The password of the second login is `<NAME>_APP_DB_PASSWORD`. When a later version leaves `appLogin` out, a project that updates ends that login: no password, no roles, no open sessions.

### `app` or `own`

| Choose | When the module                            | Today                                                                                        |
| ------ | ------------------------------------------ | -------------------------------------------------------------------------------------------- |
| `app`  | Reads, writes or watches the user's tables | pgchannel, rowseek, rowdoor, rowhook, rowsignin, rowpast                                     |
| `own`  | Keeps only tables of its own               | pgbucket, durarun, askseal, modelwicket, fnporch, mailwicket, pgtally, agentporch, faultlamp |

Both are on the project's one Postgres, so there is one server to run and back up. A module with a database of its own cannot clash with the user's tables or migrations, and its access rules cannot read them.

The database is at `postgres:5432`. In a name, a hyphen becomes an underscore for the login and the database.

## `service`

| Field         | What it is                                                                                                                                                                      |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `image`       | `repository`, `tag` and `digest`. The digest is what runs                                                                                                                       |
| `command`     | Arguments, one in each item                                                                                                                                                     |
| `port`        | `container`, and `host`: the default on 127.0.0.1                                                                                                                               |
| `health`      | `path`, and `probe`: how the container is asked                                                                                                                                 |
| `env`         | Environment. A value may hold `${NAME}`, where `NAME` is in `uses` or is the module's own                                                                                       |
| `volumes`     | Named volumes: `name` and `path`                                                                                                                                                |
| `keySet`      | How `env` changes in a project with a sign-in module, below                                                                                                                     |
| `folder`      | A folder of the project it may read, for modules of this package, below                                                                                                         |
| `limits`      | The most it may use: `memoryMb` (up to 16384), `cpus` (up to 16) and `processes` (up to 4096). Give at least one                                                                |
| `readOnly`    | Its files cannot be changed, but for its volumes and `/tmp`, which is in memory: `tmpMb`, up to 1024. It counts towards `memoryMb` and must be less. No volume may be at `/tmp` |
| `stopSeconds` | How long a stop waits before Docker ends it, up to 120. 10 when left out                                                                                                        |

| `probe`       | The container is asked by                 |
| ------------- | ----------------------------------------- |
| `image`       | The image's own `HEALTHCHECK`             |
| `command`     | `health.command`, a command in the image  |
| `bun`, `wget` | That program in the image, calling `path` |

`companions` take the same fields but `keySet` and `folder`. A module's `setup` step has the `limits` and `readOnly` of `service`. No swap is used beyond `memoryMb`, and no program can be started directly from `/tmp`. To change a limit in your project, set `mem_limit` and `memswap_limit`, `cpu_quota` (100000 is one CPU, and not `cpus`) or `pids_limit` in `compose.override.yaml`.

A module's containers run with no Linux capabilities and may not gain privileges. A module that needs one does not fit version 1.

## `setup`

| Field              | What it is                                                                                                                                                                                                        |
| ------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `command`          | Arguments for the module's image                                                                                                                                                                                  |
| `env`              | Names from `service.env` it is given                                                                                                                                                                              |
| `adminUrlVariable` | Gives it a superuser URL of the `app` database, with `search_path` set to `pg_catalog, pg_temp`. People are warned when the module comes from another registry. Ask only when `postgres` cannot say what you need |

## `needs` and `service.folder`

Both work for modules of this package only. One from another registry that asks for them is refused.

| `needs`  | What it is                                                                                                           |
| -------- | -------------------------------------------------------------------------------------------------------------------- |
| `module` | A module this one calls. `add` brings it along, this one starts after it, and `remove` refuses to take it away alone |
| `values` | Names of that module in `.env`, such as `DURARUN_API_KEY`, which `service.env` may then hold                         |

| `service.folder` | What it is                                                                                                           |
| ---------------- | -------------------------------------------------------------------------------------------------------------------- |
| `name`           | A folder at the project's root, for files the person writes                                                          |
| `path`           | Where the container reads it. It cannot write there                                                                  |
| `starter`        | The first file: `file`, its name, and `lines`. Written only when it is not there, and never changed or removed after |

See [agentporch.json](../registry/modules/agentporch.json).

## `tokens` and `service.keySet`

They let one module sign people in for the others. Both work for modules of this package only: a module from another registry with `tokens` is refused, and its `keySet` is not used.

| `tokens`     | What it is                                                         |
| ------------ | ------------------------------------------------------------------ |
| `keySetPath` | Where the service has its public keys, as a JSON Web Key Set       |
| `issuer`     | The `iss` of its tokens. It may hold `${NAME}` of the module's own |
| `audience`   | The `aud` of its tokens                                            |

| `service.keySet` | What it is                                                                                               |
| ---------------- | -------------------------------------------------------------------------------------------------------- |
| `omit`           | Names in `env` to leave out. Nothing left may hold `${JWT_SECRET}`                                       |
| `env`            | Set in their place. May hold `${KEY_SET_URL}`, `${KEY_SET_HOST}`, `${TOKEN_ISSUER}`, `${TOKEN_AUDIENCE}` |

See [rowsignin.json](../registry/modules/rowsignin.json) and [pgbucket.json](../registry/modules/pgbucket.json).
