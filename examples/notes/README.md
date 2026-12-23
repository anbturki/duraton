# Notes: all four modules in one app

Alice signs in and gets one token. With it she adds a note, sees it arrive live, uploads a file, finds the note by search and starts a workflow. Another user finds none of it.

You need Docker, Node.js 22.13 or later and [Bun](https://bun.sh). From this folder:

```sh
npx @duraton/cli@next init
npx @duraton/cli@next add durarun pgchannel pgbucket rowseek gateway
docker compose up -d --wait
```

Make the table and its access rules.

```sh
docker compose exec -T postgres psql -U postgres -d app -v ON_ERROR_STOP=1 < schema.sql
```

Start the app. It serves the sign-in and the notes, and runs the workflow.

```sh
bun install
bun server.ts
```

In a second terminal, be Alice.

```sh
bun demo.ts
```

| File                     | What it shows                                                                               |
| ------------------------ | ------------------------------------------------------------------------------------------- |
| [schema.sql](schema.sql) | A table with row level security, its changes sent live, and a private channel for each user |
| [server.ts](server.ts)   | Signing a token, acting as a user in Postgres, and starting a workflow for one              |
| [demo.ts](demo.ts)       | The four clients with one key and one token                                                 |

The sign-in believes any name: replace it with your own before real use.

`docker compose down -v` removes everything.
