# Duraton

Duraton is a family of open source backend modules. Use one alone, or build a backend from several. One command adds a module to your project as Docker Compose files that you own.

- **Start with one piece.** Realtime, storage, search, workflows, webhooks and more, each complete by itself.
- **Add more later.** They share one Postgres, one set of keys and one user token.
- **Nothing in between.** The tool only writes files. It is not running when your app is, so it adds no delay, and a module you did not add costs nothing.

**Status: alpha.** Anything may change between versions.

This project is provided as is. There is no promised support, response time or roadmap.

## Modules

| Module                                                 | What it does                                                       | Address                 |
| ------------------------------------------------------ | ------------------------------------------------------------------ | ----------------------- |
| [pgchannel](https://github.com/anbturki/pgchannel)     | Realtime: channels, presence, row changes                          | `http://127.0.0.1:3832` |
| [pgbucket](https://github.com/anbturki/pgbucket)       | File storage on an S3-compatible bucket                            | `http://127.0.0.1:3833` |
| [rowseek](https://github.com/anbturki/rowseek)         | Search over your own tables                                        | `http://127.0.0.1:3834` |
| [durarun](https://github.com/anbturki/durarun)         | Durable workflows                                                  | `http://127.0.0.1:3835` |
| [rowdoor](https://github.com/anbturki/rowdoor)         | An HTTP API over your tables                                       | `http://127.0.0.1:3851` |
| [rowhook](https://github.com/anbturki/rowhook)         | Webhooks to your customers                                         | `http://127.0.0.1:3981` |
| [modelwicket](https://github.com/anbturki/modelwicket) | One endpoint for AI models, with keys and spending limits          | `http://127.0.0.1:3880` |
| [rowsignin](https://github.com/anbturki/rowsignin)     | Sign-in for one app, with its users in your Postgres               | `http://127.0.0.1:3840` |
| [fnporch](https://github.com/anbturki/fnporch)         | Small functions, called over HTTP or on a schedule                 | `http://127.0.0.1:3991` |
| [mailwicket](https://github.com/anbturki/mailwicket)   | Email sending, with keys, limits and a suppression list            | `http://127.0.0.1:3860` |
| [pgtally](https://github.com/anbturki/pgtally)         | Usage metering: counts, caps and a priced month                    | `http://127.0.0.1:3430` |
| [agentporch](https://github.com/anbturki/agentporch)   | AI agents in TypeScript, with approvals and limits. Brings durarun | `http://127.0.0.1:3741` |
| [rowpast](https://github.com/anbturki/rowpast)         | History of your tables: who changed what                           | `http://127.0.0.1:3440` |
| [faultlamp](https://github.com/anbturki/faultlamp)     | Logs, request reports and what is failing now                      | `http://127.0.0.1:3480` |
| [askseal](https://github.com/anbturki/askseal)         | Secrets for your programs, sealed in Postgres                      | `http://127.0.0.1:3871` |
| [panehatch](https://github.com/anbturki/panehatch)     | One admin page for the modules you have                            | `http://127.0.0.1:3490` |

Two more run beside a project, not in it: [shipnook](https://github.com/anbturki/shipnook) and [pgorchard](https://github.com/anbturki/pgorchard). [Why](docs/project.md#modules-that-stay-outside).

## Quickstart

You need Node.js 24 (or 22.13 and later, or 23.5 and later) or Bun, and a current Docker with Compose. Tests run on Compose 5.8. With Bun, write `bunx --bun` in place of `npx`.

```sh
npx @duraton/cli@next
```

A page opens on your machine. Switch on what your app needs, set what it asks for, read the files, write them, and start them. [What the page may do](docs/setup.md).

The same with commands. Make a project. It holds Postgres and nothing else.

```sh
npx @duraton/cli@next init my-backend && cd my-backend
```

Add a module, by its name in the table above. It lists what it will write, then asks.

```sh
npx @duraton/cli@next add pgchannel
```

Start it.

```sh
docker compose up -d --wait
```

Or add several, with a gateway that gives them one address:

```sh
npx @duraton/cli@next add durarun pgchannel pgbucket rowseek gateway
docker compose up -d --wait
```

At the end it lists what is still missing, such as a key at an AI provider, and the command that adds it. A key you give is tried at its provider first, and one that is refused is not written:

```sh
npx @duraton/cli@next add agentporch --set-file AGENTPORCH_MODEL_KEY=-
```

Ports and other settings go the same way. [Every setting of every module](docs/settings.md).

```sh
npx @duraton/cli@next add rowsignin --set ROWSIGNIN_PORT=4840
```

The [example app](examples/notes/README.md) uses four of them: a signed-in user adds a note, sees it arrive live, uploads a file, finds the note by search and starts a workflow.

`docker compose down -v` removes everything, your data too.

## Commands

| Command              | What it does                                                   |
| -------------------- | -------------------------------------------------------------- |
| `setup [module...]`  | Opens the page. So does no command at all                      |
| `init [folder]`      | Starts a project                                               |
| `add <module...>`    | Adds modules, or brings them to the version this release knows |
| `add gateway`        | Adds one address for the modules your app calls                |
| `list`               | Shows the modules and which you have                           |
| `check`              | Tries your keys at their providers, and lists what is missing  |
| `remove <module...>` | Removes modules and keeps their data                           |

| Option                   | What it does                                                                                                                             |
| ------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------- |
| `--set NAME=value`       | On `init` and `add`: sets a value in `.env`. Not for secrets, which would stay in your shell's history                                   |
| `--set-file NAME=<file>` | On `add`: reads the value from a file, so for secrets too. `-` asks for it without showing it, or reads what another command pipes to it |
| `--no-check`             | On `add`: does not try keys at their providers                                                                                           |

Every command is safe to repeat. A file you changed is never replaced without showing you the difference and asking.

## What you get

```
my-backend/
  compose.yaml          the list of modules
  .env                  keys and passwords, made for you
  modules.json          what was added, and from where
  modules/
    core/               Postgres
    pgchannel/          one folder for each module
```

Plain Compose files: read them, change them, commit them, all but `.env`. Stop using this tool at any time and the project still works.

## More

- [Your project](docs/project.md): keys, tokens, tables, settings, production
- [Settings](docs/settings.md): every setting of every module
- [Your own registry](docs/registry.md): publish modules of your own
- [Manifest](docs/manifest.md): every field of a module's description
- [Security](SECURITY.md) and [contributing](CONTRIBUTING.md)

## Development

You need [Bun](https://bun.sh) and Docker.

```sh
bun install
bun run lint
bun run typecheck
bun run test:command   # no containers
bun run test           # every module alone, then all of them with the example
```

## License

[Apache-2.0](LICENSE). Each module has its own licence.
