# Your own registry

A registry is a folder of JSON files. Any web server or static host can serve it.

```
index.json                 the list
modules/<name>.json        one manifest for each module
schema/module.v1.json      JSON Schema of a manifest
schema/registry.v1.json    JSON Schema of the index
```

The names of your modules start with `x-`, such as `x-billing`. A schema in the `app` database has the same name with an underscore: `x_billing`.

This repository's [registry](../registry) is one, and is also inside the npm package, so adding a module from it makes no request to a registry.

## Use one

```sh
npx @duraton/cli@next list --registry https://modules.example.com
npx @duraton/cli@next add x-billing --registry https://modules.example.com
npx @duraton/cli@next add https://modules.example.com/modules/x-billing.json
```

`--registry` takes a folder too, which helps while you write a manifest.

## Trust

A module from another registry runs other people's software. The tool limits what a manifest can ask for, and shows every file of the module before it writes.

| The tool                      | How                                                                                                                                                                                                                 |
| ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Takes no code from a manifest | A manifest has no field for SQL, scripts or Compose options. The ones for a project folder and its first file are refused from another registry. The tool writes the files from checked names                       |
| Refuses what it does not know | Unknown fields, paths that climb, shell characters, hidden characters, images without a digest                                                                                                                      |
| Keeps names apart             | The name of a module from another registry starts with `x-`. So do its services, volumes, login and variables, and nothing else here has such a name. It cannot take the place of another module or read its values |
| Shows what is shared          | A manifest names each shared key it wants, and the plan says so                                                                                                                                                     |
| Remembers                     | The secrets and data of a module you removed are never handed to one of the same name from elsewhere                                                                                                                |
| Fetches with care             | `https` only, but for your own machine; 256 KB; 10 seconds; no redirects                                                                                                                                            |
| Asks                          | `--yes` does not count here. Without a terminal, pass `--trust <digest>`: the digest of the exact manifest, as the plan shows it                                                                                    |

What it cannot do is judge the image. A container you agree to can reach the internet and the other containers of the project. Two things in the plan need the most care:

- **`JWT_SECRET`** lets a module sign a token for any of your users.
- **A set-up step that signs in as the superuser** can read and change every database.

## Add a module to this registry

1. Check that the module fits: see [What a module needs](#what-a-module-needs).
2. Copy the manifest of the module closest to yours in `registry/modules/` and change it. [Manifest](manifest.md) explains each field.
3. Get the digest: `docker buildx imagetools inspect <image>:<tag>`.
4. Pick a default port no other manifest uses, and not 3830, 3831 or 3836 to 3839.
5. Run `bun run registry`. It checks the manifest and writes `index.json` and [settings.md](settings.md).
6. Add the module to `ALONE` in `test/stack.test.ts` and to the table in the README.
7. Run `bun run test`.

A new version of a module changes three things in its manifest: `version`, `service.image` and `client.version`.

## What a module needs

| It                                                                                                                                                      | Because                                                                                    |
| ------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| Has a public image for amd64 and arm64, with a version tag                                                                                              | The manifest pins it by digest                                                             |
| Takes every setting from environment variables, and treats an empty one as not set                                                                      | An optional setting has an empty default                                                   |
| Runs alone, with Postgres at most, or with a module of this package that it names in `needs`                                                            | One module is a whole project                                                              |
| Makes or updates its tables at start, or in a command that is safe to repeat                                                                            | It may be added to a project that is a year old                                            |
| Pins `search_path` on every connection, set-up included: `pg_catalog, pg_temp`, or `pg_catalog, public, pg_temp` where it runs a project's access rules | Another login may make a function in `public` that would then run with the module's rights |
| Names the schema of its own tables, functions and operators when `public` is in that path                                                               | A closer match in `public` wins over `pg_catalog`                                          |
| Works as a login that is not a superuser                                                                                                                | The project makes that login                                                               |
| Uses the roles `anon` and `authenticated` for callers                                                                                                   | The user's access rules name them                                                          |
| Accepts `PUBLISHABLE_KEY` and `SECRET_KEY` as given                                                                                                     | One pair of keys for the project                                                           |
| Checks user tokens signed with `JWT_SECRET` (HS256), with `sub`, `exp` and `role`                                                                       | One token for every module                                                                 |
| Has a health path that answers when it can serve                                                                                                        | `docker compose up --wait`                                                                 |
| Serves under a path of its own, such as `/storage/v1`                                                                                                   | One address for all modules                                                                |
| Runs with no Linux capabilities                                                                                                                         | Every module's containers do                                                               |
