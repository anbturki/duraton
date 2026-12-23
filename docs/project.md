# Your project

## Keys

`.env` holds them. Each is made when the first module that needs it is added.

| Name              | Who sends it                                                                |
| ----------------- | --------------------------------------------------------------------------- |
| `PUBLISHABLE_KEY` | Your app. Safe in a browser                                                 |
| `SECRET_KEY`      | Your servers only. No access rule binds it. For rowseek it is the admin key |
| `DURARUN_API_KEY` | Your servers and workers only. durarun has a key format of its own          |
| `JWT_SECRET`      | Nobody. Your server signs users' tokens with it                             |

`.env` is written once. The tool adds names to it and never changes or prints one. A variable of the same name in your shell takes its place in Compose, so keep these names out of your shell.

## One token for a user

Your own sign-in makes it: a JSON Web Token signed with `JWT_SECRET` (HS256).

| Claim  | Value           |
| ------ | --------------- |
| `sub`  | The user's id   |
| `exp`  | When it ends    |
| `role` | `authenticated` |

pgchannel, pgbucket and rowseek accept the same token. Your row level security policies read it as `current_setting('request.jwt.claims', true)::jsonb ->> 'sub'`.

durarun knows no users. Your server checks the token, then starts the workflow: see [server.ts](../examples/notes/server.ts).

## Your tables

Make them as the login `app` in the database `app`. Its password is `APP_DB_PASSWORD`.

```
postgres://app:<APP_DB_PASSWORD>@127.0.0.1:3831/app
```

| Role            | For                                                         |
| --------------- | ----------------------------------------------------------- |
| `app`           | Owns your tables. Row level security does not bind an owner |
| `authenticated` | A signed-in user. Grant it what users may do                |
| `anon`          | Someone with no token                                       |

To act for a user in your server, open a transaction, then `set local role authenticated` and set `request.jwt.claims`.

After adding a module, tell it about your tables:

| Module    | What to do                                                          |
| --------- | ------------------------------------------------------------------- |
| pgchannel | As `postgres`: `alter publication pgchannel add table public.notes` |
| rowseek   | Create an index with `SECRET_KEY`. The table must belong to `app`   |
| pgbucket  | Create a bucket and its rules with `SECRET_KEY`                     |
| durarun   | Connect a worker with `DURARUN_API_KEY`                             |

[schema.sql](../examples/notes/schema.sql) and [server.ts](../examples/notes/server.ts) show all four.

pgbucket and durarun keep their data in databases of their own, on the same Postgres.

When you run SQL as `postgres`, begin with `set search_path = pg_catalog, pg_temp;` and write `public.` before your own tables. Without it, a function made by `app` could run as the superuser.

## Change something

| To change                     | Do this                                                                         |
| ----------------------------- | ------------------------------------------------------------------------------- |
| A value                       | Edit `.env`, then `docker compose up -d --wait`                                 |
| Any other setting of a module | Add it in `compose.override.yaml` at the root. The tool never touches that file |
| A generated file              | Edit it. The tool keeps your version and shows you when it has a newer one      |

For example, a longer limit on files in `compose.override.yaml`:

```yaml
services:
  pgbucket:
    environment:
      STORAGE_MAX_FILE_SIZE_BYTES: 1073741824
```

Browsers may call from the origins in `ALLOWED_ORIGINS`. pgbucket keeps its own list on each bucket.

## Update a module

Run `add` again with a newer release of the tool. It shows what changes and asks.

## Remove a module

`remove` takes away its files. The volumes, databases, logins and names in `.env` stay, so adding it again brings its data back. To end its access to Postgres too, run `alter role rowseek nologin` as `postgres`, with the module's name. Do the same when a new version of a module no longer has a login. pgchannel has two logins: `pgchannel_login` and `pgchannel_feed`. Give those two `login` again before you add pgchannel back; the other modules do it themselves. `POSTGRES_WAL_LEVEL` stays too: pgchannel leaves a replication slot, and Postgres does not start with one below `logical`. To let go of pgchannel for good, drop the slot first.

## The gateway

`add gateway` runs [Caddy](https://caddyserver.com) at `http://127.0.0.1:3830`.

| Path            | Module                            |
| --------------- | --------------------------------- |
| `/workflows/v1` | durarun                           |
| `/realtime/v1`  | pgchannel                         |
| `/storage/v1`   | pgbucket                          |
| `/search`       | rowseek, with `/search` taken off |

It is the one part that sits between your app and a module. Leave it out and each module answers at its own port.

Signed links and large uploads use `PGBUCKET_PUBLIC_URL` and `PGBUCKET_S3_PUBLIC_URL`. Change them when your addresses change.

## Production

What the tool writes is for your machine or one server.

- Every port is bound to 127.0.0.1. Put a proxy with TLS in front, and set the public URLs in `.env`.
- Back up the Postgres volume, the file volume and `.env`.
- To use a bucket at a cloud provider, set the `STORAGE_S3_*` values in `compose.override.yaml`.
- pgchannel runs as one server for each database.
- Each module's own documentation lists its limits.
