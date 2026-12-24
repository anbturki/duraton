# Your project

## Keys

`.env` holds them. Each is made when the first module that needs it is added.

| Name                    | Who sends it                                                                                            |
| ----------------------- | ------------------------------------------------------------------------------------------------------- |
| `PUBLISHABLE_KEY`       | Your app. Safe in a browser                                                                             |
| `SECRET_KEY`            | Your servers only. No access rule binds it. For rowseek and rowpast it is the admin key                 |
| `DURARUN_API_KEY`       | Your servers and workers only. durarun has a key format of its own                                      |
| `ASKSEAL_ADMIN_KEY`     | You, to manage secrets. It opens every one, so it is not the shared key. Programs get keys of their own |
| `MODELWICKET_ADMIN_KEY` | You, to manage providers and limits. Programs get keys of their own                                     |
| `FNPORCH_ADMIN_KEY`     | You, to deploy functions. Whoever has it can run code on your server                                    |
| `FNPORCH_CALL_KEY`      | Your servers only, to call functions                                                                    |
| `MAILWICKET_ADMIN_KEY`  | You, to manage email providers and templates. Programs get keys of their own                            |
| `PGTALLY_ADMIN_KEY`     | You, to manage meters, caps and prices. Programs get keys of their own                                  |
| `FAULTLAMP_ADMIN_KEY`   | You, to make the keys that send and read. It is not for programs                                        |
| `FAULTLAMP_WRITE_KEY`   | Your servers only, to send logs and traces. It cannot read them                                         |
| `ROWSIGNIN_ADMIN_KEY`   | Your servers only, to manage users                                                                      |
| `AGENTPORCH_APP_KEY`    | Your servers only, to start agents for any user                                                         |
| `AGENTPORCH_ADMIN_KEY`  | You, to see every run and decide every approval                                                         |
| `ROWPAST_APP_KEY`       | Your servers only, to read all history, restore rows and write activity                                 |
| `JWT_SECRET`            | Nobody. Your server signs users' tokens with it. Not used with rowsignin                                |

`.env` is written once. The tool adds names to it and never changes or prints one. A variable of the same name in your shell takes its place in Compose, so keep these names out of your shell.

## One token for a user

Your own sign-in makes it: a JSON Web Token signed with `JWT_SECRET` (HS256).

| Claim  | Value           |
| ------ | --------------- |
| `sub`  | The user's id   |
| `exp`  | When it ends    |
| `role` | `authenticated` |

pgchannel, pgbucket, rowseek, rowdoor, rowhook, rowpast and agentporch accept the same token, and so does fnporch for functions deployed with `--access user`. Your row level security policies read it as `current_setting('request.jwt.claims', true)::jsonb ->> 'sub'`.

### Or let rowsignin sign people in

Add rowsignin, and there is no sign-in to write and no key to copy. These modules then check its tokens against its public keys, and no longer take tokens signed with `JWT_SECRET`. The plan shows each file that changes. Remove rowsignin, and they go back to `JWT_SECRET`.

| Before                          | With rowsignin                                                      |
| ------------------------------- | ------------------------------------------------------------------- |
| Each module holds `JWT_SECRET`  | Each reads the public keys at `rowsignin:3840`, inside the project  |
| Your server signs tokens        | rowsignin does. Your server checks them the same way as the modules |
| A leaked `JWT_SECRET` signs any | The key that signs stays in rowsignin's own tables, sealed          |

- **Emails are not sent yet.** They stay in a local mailbox at `http://127.0.0.1:3842`. Open it as `mail`, with `ROWSIGNIN_MAIL_PASSWORD`. Whoever reads it can sign in as anyone. Before real people sign up, set `ROWSIGNIN_SMTP_URL` and `ROWSIGNIN_EMAIL_FROM`.
- **Email leaves unencrypted only to the servers in `ROWSIGNIN_SMTP_ALLOW_PLAINTEXT`**, at first the local mailbox alone. For a server outside the project, set it to `false`. A project made before has `true`, which allows every server: after you update, change it to `rowsignin-mail` while you use the local mailbox, or to `false` with your own mail server.
- **Your app's address** goes in `ROWSIGNIN_REDIRECT_URLS`.
- **`ROWSIGNIN_PUBLIC_URL` is in every token.** Change it when you change `ROWSIGNIN_PORT`, use the gateway or put it online, then run `docker compose up -d --wait`. Tokens made before stop working.
- **After a sign-out** a token still works in the other modules until it ends, 10 minutes at most.
- **`ROWSIGNIN_ADMIN_KEY` manages users** and can set anyone's password. `SECRET_KEY` cannot.
- **Give containers of your own `cap_drop: [ALL]`.** The modules read the public keys over plain HTTP inside the project. Docker lets a container fake network addresses there unless you take that away.
- A module from another registry cannot sign people in, and is not changed when rowsignin comes or goes.

The [example app](../examples/notes/README.md) signs its own tokens, so run it without rowsignin.

durarun, modelwicket, askseal, mailwicket and pgtally know no users. For durarun, your server checks the token, then starts the workflow: see [server.ts](../examples/notes/server.ts).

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

| Module    | What to do                                                                                                                                            |
| --------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| pgchannel | As `postgres`: `alter publication pgchannel add table public.notes`                                                                                   |
| rowseek   | Create an index with `SECRET_KEY`. The table must belong to `app`                                                                                     |
| pgbucket  | Create a bucket and its rules with `SECRET_KEY`                                                                                                       |
| durarun   | Connect a worker with `DURARUN_API_KEY`                                                                                                               |
| rowdoor   | Turn on row level security and grant each table to `authenticated`. A table without it is refused to users. A new table is there after a few seconds  |
| rowpast   | Turn history on for a table with `SECRET_KEY`: [how](https://github.com/anbturki/rowpast#quickstart). Users read none of it until you set `userReads` |
| rowhook   | To send from SQL, as `postgres`: `grant usage on schema webhooks to app; grant execute on function webhooks.send to app`                              |

With rowhook, any signed-in user may add endpoints, for events sent to their own `sub`.

[schema.sql](../examples/notes/schema.sql) and [server.ts](../examples/notes/server.ts) show four of them.

pgbucket, durarun, modelwicket, askseal, fnporch, mailwicket, pgtally, agentporch and faultlamp keep their data in databases of their own, on the same Postgres.

When you run SQL as `postgres`, begin with `set search_path = pg_catalog, pg_temp;` and write `public.` before your own tables. Without it, a function made by `app` could run as the superuser.

### Functions

fnporch runs code you trust, not code from strangers. Deploy with its own command, from the project's folder:

```sh
FUNCTIONS_URL=http://127.0.0.1:3991 FUNCTIONS_ADMIN_KEY=$(grep ^FNPORCH_ADMIN_KEY= .env | cut -d= -f2-) npx fnporch@next deploy hello.ts
```

- **A function cannot call the other modules or Postgres.** Private addresses are closed to it. Online, your server's own public address is not private: put it in `FNPORCH_OUTBOUND_DENY`.
- **Without rowsignin, fnporch holds `JWT_SECRET`**, which signs tokens for any user. Code that breaks out of its process could read it. With rowsignin, fnporch reads public keys only.
- **Cookies of 127.0.0.1 reach every port**, so on your machine a function sees them too.
- **All functions together** may use 2.25 GB of memory and 2 CPUs.

[More](https://github.com/anbturki/fnporch#readme).

### Agents

Adding agentporch adds durarun too, and makes `agents/index.ts`, with one small agent in it. The folder is yours: the tool never changes or removes what is in it.

1. Put your key at the model's provider in `.env` as `AGENTPORCH_MODEL_KEY`, then run `docker compose up -d --wait`.
2. Ask the agent:

   ```sh
   curl -s http://127.0.0.1:3741/v1/runs -H "Authorization: Bearer $(grep ^AGENTPORCH_APP_KEY= .env | cut -d= -f2-)" -H "Content-Type: application/json" -d '{"agent":"helper","input":"What is a harbour?"}'
   ```

   The answer has an `id`. `GET /v1/runs/<id>?wait=20`, with the same key, gives the result.

3. After a change in the folder: `docker compose restart agentporch`. It does not start with a file that is not right, and `docker compose logs agentporch` says why.

- **The files run inside the server**, with its keys, and `DURARUN_API_KEY` is one of them. It opens all your workflows. Put only your own code there.
- **`asCaller` reaches your tables as the user who asked**, so your row level security decides.
- **For a model through modelwicket**, use the address `http://modelwicket:3880/v1`, and as `AGENTPORCH_MODEL_KEY` a key you made in modelwicket: [the code](https://github.com/anbturki/agentporch#with-a-real-model).
- **durarun works on 8 runs at once.** For more, set `DURARUN_SCHEDULER_WORKERS` on `durarun` in `compose.override.yaml`.
- **`remove durarun` is refused** while agentporch is here.

### History

- **rowpast has two logins.** The one that runs your access rules and triggers, `rowpast_app`, may act as `app`, which owns your tables. The other owns the history and has no rights on your tables.
- **If a change cannot be recorded, the write fails.** That is what makes the history complete. Before you drop the schema `history`, turn history off for each table.
- **`remove rowpast` leaves the triggers.** Changes are still recorded. Turn history off for each table first to end that.

### Email and usage

- **mailwicket sends nothing until you add a provider**, with `MAILWICKET_ADMIN_KEY`: [how](https://github.com/anbturki/mailwicket#send-real-mail).
- **To try it without real email**, use rowsignin's local mailbox: set `MAILWICKET_PRIVATE_SMTP_HOSTS=rowsignin-mail:1025` in `.env`, and add a provider with the host `rowsignin-mail`, the port `1025` and the security `none`.
- **rowsignin does not send through mailwicket.** It has its own `ROWSIGNIN_SMTP_URL`.
- **pgtally's alerts need an address.** Set `METERING_WEBHOOK_URL` and `METERING_WEBHOOK_SECRET` in `compose.override.yaml`, with the secret itself in `.env`: [settings](https://github.com/anbturki/pgtally/blob/main/docs/settings.md).

### Logs and failures

- **faultlamp shows only what is sent to it.** Point the OpenTelemetry SDK or Collector of your app at port `3480` with `FAULTLAMP_WRITE_KEY`: [how](https://github.com/anbturki/faultlamp#readme). The other modules only print their logs, so those need a Collector.
- **To read, make a key that can read**, with `FAULTLAMP_ADMIN_KEY`: [keys](https://github.com/anbturki/faultlamp/blob/main/docs/http-api.md#keys).
- **It keeps 7 days and at most 10 GB.** Change `FAULTLAMP_RETENTION_DAYS` and `FAULTLAMP_MAX_DISK_MB` in `.env`.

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

Run `add` again with a newer release of the tool, and name each module to update, here rowseek:

```sh
npx @duraton/cli@next add rowseek
docker compose up -d --wait
```

It shows what changes and asks. A file you edited stays, with its old image, unless you say yes to the new one. While a module's `compose.yaml` has the old image, its `database.sql` stays too. To keep your edits, change the `image` line yourself, tag and digest, then run `add` again. `--overwrite` takes the new file and drops your edits. When you kept an old file, `list` names the version it runs. The project's own files in `modules/core` come along, but not with `add gateway` alone.

**rowseek 0.1.0-alpha.4 fixes a security bug in alpha.3.** Update it, then rebuild each index once, here `notes`: text that alpha.3 stored wrongly stays until then. If you run more than one rowseek server, rebuild only when all of them run alpha.4.

```sh
curl -X POST http://127.0.0.1:3834/v1/indexes/notes/rebuild -H "Authorization: Bearer $(grep ^SECRET_KEY= .env | cut -d= -f2-)"
```

**durarun goes one way.** A database that 0.1.0-alpha.6 has opened cannot go back to alpha.5, nor one that alpha.5 has opened to alpha.4. Stop the project and back up the Postgres volume before you update. What to know first, from [its changelog](https://github.com/anbturki/durarun/blob/main/CHANGELOG.md):

- `initialDelayMs` and `maxDelayMs` in a workflow's `retry` were ignored before alpha.6 and now count. Check the values you set.
- From alpha.4: runs that were held for `startAfter` or `throttle` start at the update.

## Remove a module

`remove` takes away its files. The volumes, databases, logins and names in `.env` stay, so adding it again brings its data back. To end its access to Postgres too, run `alter role rowseek nologin` as `postgres`, with the module's name. agentporch, rowpast and some modules from another registry have a second login, such as `rowpast_app`: end that one as well. When a new version of a module no longer has its second login, the update ends it for you. When it no longer has any login, end it yourself. Two modules name theirs differently: `pgchannel_login` and `pgchannel_feed`, and `rowhook_login`. Give those `login` again before you add the module back; the other modules do it themselves. `POSTGRES_WAL_LEVEL` stays too: pgchannel leaves a replication slot, and Postgres does not start with one below `logical`. To let go of pgchannel for good, drop the slot first.

## The gateway

`add gateway` runs [Caddy](https://caddyserver.com) at `http://127.0.0.1:3830`.

| Path               | Module                                         |
| ------------------ | ---------------------------------------------- |
| `/workflows/v1`    | durarun                                        |
| `/realtime/v1`     | pgchannel                                      |
| `/storage/v1`      | pgbucket                                       |
| `/search`          | rowseek, with `/search` taken off              |
| `/rest/v1`         | rowdoor                                        |
| `/webhooks/v1`     | rowhook                                        |
| `/auth`            | rowsignin                                      |
| `/history`         | rowpast, with `/history` taken off             |
| `/agents`          | agentporch, with `/agents` taken off           |
| `/v1/feedback/ses` | mailwicket, for the reports of Amazon SES only |

modelwicket, askseal, pgtally and faultlamp have no path here, nor has the sending side of mailwicket: your programs call them at their own ports, and the page of askseal needs an address of its own. fnporch has none either: a page that a function serves could read what the browser keeps for the address people sign in at. Online, give it a host name of its own.

The gateway is the one part that sits between your app and a module. Leave it out and each module answers at its own port.

Signed links and large uploads use `PGBUCKET_PUBLIC_URL` and `PGBUCKET_S3_PUBLIC_URL`. Change them when your addresses change.

## Modules that stay outside

`add` does not know these two. Run each by its own quickstart.

| Module                                                                                                     | Why it is not in a project                                                                                                                                                                                                                                                                  |
| ---------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [shipnook](https://github.com/anbturki/shipnook), which deploys your web apps                              | It controls Docker, which is the same as root on the machine, so one fault in it would open every module's data. It also makes containers and volumes that `docker compose down` does not know. Best on a machine of its own                                                                |
| [pgorchard](https://github.com/anbturki/pgorchard), for database branches, reviewed migrations and backups | It expects one login to own everything in a database, and here several modules keep tables of their own in `app`. Its branches and restores then fail, or leave those tables out. Do not point it at a project's database: `promote` would put a copy in place without your users' accounts |

## Production

What the tool writes is for your machine or one server.

- Every port is bound to 127.0.0.1. Put a proxy with TLS in front, and set the public URLs in `.env`.
- Back up the Postgres volume, the file volume and `.env`. What askseal, rowhook, modelwicket, fnporch, mailwicket, agentporch and rowsignin sealed cannot be read again without the keys in `.env`.
- To use a bucket at a cloud provider, set the `STORAGE_S3_*` values in `compose.override.yaml`.
- With fnporch, put the server's public address in `FNPORCH_OUTBOUND_DENY`, such as `203.0.113.7/32`, and give functions a host name of their own. Let your proxy pass on `/f/` alone: whoever reaches `/v1/` with the admin key can run code on your server.
- pgchannel runs as one server for each database.
- rowsignin counts tries by the caller's address. Behind your own proxy, everyone has the proxy's address and shares one limit. Send `/auth` straight to rowsignin's port, and add the address it sees your proxy at to `ROWSIGNIN_TRUSTED_PROXIES`.
- When a signing key of rowsignin leaks and you revoke it, the other modules may accept it for some minutes more. Restart them to end that at once.
- The login `pgchannel_feed` can read every change in Postgres, rowsignin's tables too. People's emails are readable there; passwords, codes and keys are not.
- Each module's own documentation lists its limits.
