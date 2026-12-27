<!-- Written by "bun run registry" from registry/modules. Change it there. -->

# Settings

Every setting of every module. Set them on the page, or with a command that names the module:

```sh
npx @duraton/cli@next add rowsignin --set ROWSIGNIN_PORT=4840
npx @duraton/cli@next add agentporch --set-file AGENTPORCH_MODEL_KEY=-
```

A secret is not taken by `--set`, as commands stay in your shell's history. `--set-file NAME=-` asks for it or reads a pipe, and `--set-file NAME=<file>` reads a file.

You may also write any of these names in `.env`. Then run `docker compose up -d --wait`. Names you never set are not in `.env`, and keep their default.

## The project

`init` puts the first in `.env`, the first module that reads it the second, and `add gateway` the third.

| Name | Default | What it is |
|---|---|---|
| `POSTGRES_PORT` | `3831` | Postgres: port on 127.0.0.1. Takes a whole number from 1 to 65535 |
| `ALLOWED_ORIGINS` | empty | Browser origins that may call, split by commas, such as https://app.example.com. Takes addresses that start with http:// or https://, split by commas |
| `GATEWAY_PORT` | `3830` | The gateway: port on 127.0.0.1. Takes a whole number from 1 to 65535 |

## agentporch

AI agents you define in TypeScript, with approvals, hard limits and the rights of the user who asks. [Its own docs](https://github.com/anbturki/agentporch#readme).

| Name | Default | What it is |
|---|---|---|
| `AGENTPORCH_MODEL_KEY` | empty | Your key at the model's provider. Your agents read it as MODEL_KEY. **A secret**. **Set it**: No agent answers, as the model's provider refuses a call without a key |
| `AGENTPORCH_MODEL_PROVIDER` | `anthropic` | Who runs the model. compatible is any server with the API of OpenAI. Your agents read it as MODEL_PROVIDER. Takes anthropic, openai, compatible |
| `AGENTPORCH_MODEL_NAME` | `claude-haiku-5-5` | The model, by the provider's own name for it. Your agents read it as MODEL_NAME |
| `AGENTPORCH_MODEL_URL` | empty | For compatible: its address up to /v1. A server on this machine is http://host.docker.internal:<port>/v1. Takes an address that starts with http:// or https:// |
| `AGENTPORCH_DAILY_TOKENS` | `5000000` | Tokens all runs may use in a day. Takes a whole number from 1000 to 1000000000000 |
| `AGENTPORCH_USER_DAILY_TOKENS` | `500000` | Tokens one user may use in a day. Takes a whole number from 1000 to 1000000000000 |
| `AGENTPORCH_APPROVAL_HOURS` | `24` | Hours a run waits for a person's yes. Takes a whole number from 1 to 720 |
| `AGENTPORCH_PARALLEL_RUNS` | `20` | Runs that go on at once. Takes a whole number from 1 to 1000 |
| `AGENTPORCH_THREAD_DAYS` | `0` | Days that conversations are kept. 0 keeps them. Takes a whole number from 0 to 3650 |
| `AGENTPORCH_LOG_LEVEL` | `info` | How much the server writes to its log. Takes trace, debug, info, warn, error, fatal, silent |
| `AGENTPORCH_PORT` | `3741` | agentporch: port on 127.0.0.1. Takes a whole number from 1 to 65535 |

## askseal

Versioned secrets sealed in Postgres, read with scoped keys, and a page where a person types a value a script asked for. [Its own docs](https://github.com/anbturki/askseal#readme).

| Name | Default | What it is |
|---|---|---|
| `ASKSEAL_PUBLIC_URL` | `http://127.0.0.1:3871`, with the port | Where people open the page. Request links start with it. Takes an address that starts with http:// or https:// |
| `ASKSEAL_KEEP_VERSIONS` | `20` | Older values kept of each secret. Takes a whole number from 1 to 1000 |
| `ASKSEAL_AUDIT_DAYS` | `365` | Days the record of who did what is kept. 0 keeps it. Takes a whole number from 0 to 36500 |
| `ASKSEAL_SESSION_HOURS` | `12` | Hours a person stays signed in. Takes a whole number from 1 to 720 |
| `ASKSEAL_ALLOW_HTTP` | `false` | true also runs with a public address that is http and not on this machine. Takes true, false |
| `ASKSEAL_LOG_LEVEL` | `info` | How much the server writes to its log. Takes trace, debug, info, warn, error, fatal, silent |
| `ASKSEAL_PORT` | `3871` | askseal: port on 127.0.0.1. Takes a whole number from 1 to 65535 |

## durarun

Durable workflows: steps that run once and keep their result across retries and restarts. [Its own docs](https://github.com/anbturki/durarun#readme).

| Name | Default | What it is |
|---|---|---|
| `DURARUN_RETENTION_DAYS` | `0` | Days finished runs are kept. 0 keeps them. Takes a whole number from 0 to 36500 |
| `DURARUN_SCHEDULER_WORKERS` | `8` | Runs the engine drives at once. Takes a whole number from 1 to 1000 |
| `DURARUN_PROMETHEUS` | `false` | true serves numbers for Prometheus. Takes true, false |
| `DURARUN_PORT` | `3835` | Durarun: port on 127.0.0.1. Takes a whole number from 1 to 65535 |

## faultlamp

Keeps logs and requests from your app and its services in your own Postgres, and names what is failing. [Its own docs](https://github.com/anbturki/faultlamp#readme).

| Name | Default | What it is |
|---|---|---|
| `FAULTLAMP_RETENTION_DAYS` | `7` | Days that lines are kept. Takes a whole number from 1 to 90 |
| `FAULTLAMP_MAX_DISK_MB` | `10240` | Space for lines, above which the oldest days are dropped. Takes a whole number from 100 to 10485760 |
| `FAULTLAMP_KEEP_ATTRIBUTES` | empty | Names of attributes that are kept besides the known ones, split by commas, such as order.id,tenant |
| `FAULTLAMP_MAX_LINES_PER_MINUTE` | `60000` | Lines taken in a minute, above which more are refused. Takes a whole number from 1 to 10000000 |
| `FAULTLAMP_FAILING_PERCENT` | `5` | Percent of its requests that fail before a part counts as failing. Takes a whole number from 1 to 100 |
| `FAULTLAMP_FAILING_MIN_ERRORS` | `3` | Errors before a part can count as failing. Takes a whole number from 1 to 1000000 |
| `FAULTLAMP_LOG_LEVEL` | `info` | How much the server writes to its log. Takes trace, debug, info, warn, error, fatal, silent |
| `FAULTLAMP_PORT` | `3480` | faultlamp: port on 127.0.0.1. Takes a whole number from 1 to 65535 |

## fnporch

Small HTTP and scheduled functions, deployed to your own server with one command. [Its own docs](https://github.com/anbturki/fnporch#readme).

| Name | Default | What it is |
|---|---|---|
| `FNPORCH_OUTBOUND_DENY` | empty | Addresses no function may call, split by commas, such as your server's public one: 203.0.113.7/32 |
| `FNPORCH_OUTBOUND_ALLOW` | empty | Private address ranges that functions may reach, split by commas, such as 10.0.5.0/24 |
| `FNPORCH_TIMEOUT_SECONDS` | `30` | Seconds a call may take. Takes a whole number from 1 to 900 |
| `FNPORCH_MAX_CALLS` | `50` | Calls one function answers at once. Takes a whole number from 1 to 1000 |
| `FNPORCH_IDLE_SECONDS` | `300` | Seconds without a call after which a function stops until the next one. Takes a whole number from 1 to 86400 |
| `FNPORCH_REQUEST_MAX_MB` | `10` | The largest request, in MB. Takes a whole number from 1 to 100 |
| `FNPORCH_RUN_DAYS` | `7` | Days that runs and their logs are kept. Takes a whole number from 1 to 365 |
| `FNPORCH_LOG_LEVEL` | `info` | How much the server writes to its log. Takes trace, debug, info, warn, error, fatal, silent |
| `FNPORCH_PORT` | `3991` | fnporch: port on 127.0.0.1. Takes a whole number from 1 to 65535 |

## mailwicket

One endpoint to send email through your own SMTP server or Amazon SES, with its own keys, sending limits and suppression list. [Its own docs](https://github.com/anbturki/mailwicket#readme).

| Name | Default | What it is |
|---|---|---|
| `MAILWICKET_PRIVATE_SMTP_HOSTS` | empty | SMTP servers on your own network, each with its port, such as mailpit:1025 |
| `MAILWICKET_RETENTION_DAYS` | `30` | Days that sent emails are kept. Takes a whole number from 7 to 3650 |
| `MAILWICKET_PARALLEL_SENDS` | `10` | Emails sent at once. Takes a whole number from 2 to 100 |
| `MAILWICKET_MAX_ATTEMPTS` | `10` | Tries before an email counts as failed. Takes a whole number from 1 to 50 |
| `MAILWICKET_AUTO_PAUSE` | `true` | true pauses a key whose emails bounce or are reported too often. Takes true, false |
| `MAILWICKET_LOG_LEVEL` | `info` | How much the server writes to its log. Takes trace, debug, info, warn, error, fatal, silent |
| `MAILWICKET_PORT` | `3860` | mailwicket: port on 127.0.0.1. Takes a whole number from 1 to 65535 |

## modelwicket

One endpoint for Anthropic and OpenAI-compatible models, with its own keys, spending limits and usage records. [Its own docs](https://github.com/anbturki/modelwicket#readme).

| Name | Default | What it is |
|---|---|---|
| `MODELWICKET_PRIVATE_ORIGINS` | empty | Model servers on your own network, such as http://host.docker.internal:11434. Takes addresses that start with http:// or https://, split by commas |
| `MODELWICKET_MAX_REQUEST_BYTES` | `8388608` | The largest request, in bytes. Takes a whole number from 1024 to 67108864 |
| `MODELWICKET_IDLE_TIMEOUT_MS` | `300000` | Milliseconds a model may be silent in the middle of an answer. Takes a whole number from 100 to 3600000 |
| `MODELWICKET_LOG_LEVEL` | `info` | How much the server writes to its log. Takes trace, debug, info, warn, error, fatal, silent |
| `MODELWICKET_PORT` | `3880` | modelwicket: port on 127.0.0.1. Takes a whole number from 1 to 65535 |

## panehatch

One page to look after the modules of a project: their runs, users, files, emails, usage and errors. [Its own docs](https://github.com/anbturki/panehatch#readme).

| Name | Default | What it is |
|---|---|---|
| `PANEHATCH_URL` | `http://127.0.0.1:3490`, with the port | The address you open it at. It refuses calls from any other. Takes an address that starts with http:// or https:// |
| `PANEHATCH_SESSION_HOURS` | `12` | Hours you stay signed in. Takes a whole number from 1 to 720 |
| `PANEHATCH_LOG_LEVEL` | `info` | How much the server writes to its log. Takes trace, debug, info, warn, error, fatal, silent |
| `PANEHATCH_PASSWORD` | random | The password you sign in with, of at least 16 characters. Made for you when you give none. **A secret** |
| `PANEHATCH_PORT` | `3490` | Admin page: port on 127.0.0.1. Takes a whole number from 1 to 65535 |

## pgbucket

File storage on an S3-compatible bucket: buckets, access rules, signed links and resumable uploads. [Its own docs](https://github.com/anbturki/pgbucket#readme).

| Name | Default | What it is |
|---|---|---|
| `PGBUCKET_PUBLIC_URL` | `http://127.0.0.1:3833`, with the port | Where clients reach the server. Signed links start with it. Takes an address that starts with http:// or https:// |
| `PGBUCKET_S3_PUBLIC_URL` | `http://127.0.0.1:3836`, with the port | Where clients reach the S3 server. Large uploads go there directly. With your own, its address again. Takes an address that starts with http:// or https:// |
| `PGBUCKET_S3_ENDPOINT` | `http://pgbucket-s3:7070` | The S3 server that holds the files. The one in this project, or https and your own. Takes an address that starts with https:// |
| `PGBUCKET_S3_BUCKET` | `files` | The bucket at that server |
| `PGBUCKET_S3_REGION` | `us-east-1` | The region of the bucket, by your provider's name for it |
| `PGBUCKET_S3_FORCE_PATH_STYLE` | `true` | true puts the bucket in the path of the address, false in its host name. Takes true, false |
| `PGBUCKET_MAX_FILE_SIZE_BYTES` | `52428800` | The largest file, in bytes. Takes a whole number from 1 to 5497558138880 |
| `PGBUCKET_PUBLIC_BUCKETS_ALLOWED` | `true` | false lets nobody make a bucket that anyone can read. Takes true, false |
| `PGBUCKET_SIGNED_URL_DEFAULT_TTL_SECONDS` | `900` | Seconds a signed link works when nobody says how long. Takes a whole number from 1 to 604800 |
| `PGBUCKET_LOG_LEVEL` | `info` | How much the server writes to its log. Takes trace, debug, info, warn, error, fatal |
| `PGBUCKET_S3_ACCESS_KEY_ID` | random | The S3 server's access key id. Made for you when you give none. **A secret** |
| `PGBUCKET_S3_SECRET_ACCESS_KEY` | random | The S3 server's secret. Made for you when you give none. **A secret** |
| `PGBUCKET_PORT` | `3833` | pgbucket: port on 127.0.0.1. Takes a whole number from 1 to 65535 |
| `PGBUCKET_S3_PORT` | `3836` | pgbucket s3: port on 127.0.0.1. Takes a whole number from 1 to 65535 |

## pgchannel

Realtime for Postgres: channels, broadcast, presence and row changes, under your own row level security. [Its own docs](https://github.com/anbturki/pgchannel#readme).

| Name | Default | What it is |
|---|---|---|
| `PGCHANNEL_PUBLIC_CHANNELS` | `false` | true lets anyone with a key join and send on channels that are not private. Takes true, false |
| `PGCHANNEL_MAX_CONNECTIONS` | `10000` | Open connections. The last tenth is kept for secret keys. Takes a whole number from 1 to 1000000 |
| `PGCHANNEL_MAX_CHANNELS_PER_CONNECTION` | `100` | Channels one connection may join. Takes a whole number from 1 to 1000 |
| `PGCHANNEL_MAX_BROADCAST_PAYLOAD_KIB` | `256` | The largest message, in KiB. Takes a whole number from 1 to 10000 |
| `PGCHANNEL_MAX_MESSAGES_PER_SECOND` | `10000` | Messages the server takes in a second. Takes a whole number from 1 to 1000000 |
| `PGCHANNEL_PORT` | `3832` | pgchannel: port on 127.0.0.1. Takes a whole number from 1 to 65535 |

## pgtally

Counts usage events once each, holds customers to caps, sends alerts and prices the month, in your own Postgres. [Its own docs](https://github.com/anbturki/pgtally#readme).

| Name | Default | What it is |
|---|---|---|
| `PGTALLY_LATE_DAYS` | `3` | Days after a month ends that its events are still counted. Takes a whole number from 1 to 28 |
| `PGTALLY_WEBHOOK_URL` | empty | Where it tells your server that a customer reached a limit. Takes an address that starts with https://. Together with `PGTALLY_WEBHOOK_SECRET` |
| `PGTALLY_WEBHOOK_SECRET` | empty | Signs those calls: whsec_ and 24 to 64 random bytes in base64. **A secret**. Together with `PGTALLY_WEBHOOK_URL` |
| `PGTALLY_LOG_LEVEL` | `info` | How much the server writes to its log. Takes trace, debug, info, warn, error, fatal, silent |
| `PGTALLY_PORT` | `3430` | pgtally: port on 127.0.0.1. Takes a whole number from 1 to 65535 |

## rowdoor

An HTTP API over your Postgres tables, with keys, user tokens and guarded writes, under your own row level security. [Its own docs](https://github.com/anbturki/rowdoor#readme).

| Name | Default | What it is |
|---|---|---|
| `ROWDOOR_OPEN_RELATIONS` | empty | Tables and views served without row level security, such as public.countries |
| `ROWDOOR_SCHEMAS` | `public` | Schemas that are served, split by commas |
| `ROWDOOR_MAX_ROWS` | `1000` | The most rows in one answer. Takes a whole number from 1 to 1000000 |
| `ROWDOOR_MAX_AFFECTED_ROWS` | `1000` | The most rows one update or delete may change. Takes a whole number from 1 to 1000000 |
| `ROWDOOR_STATEMENT_TIMEOUT_SECONDS` | `10` | Seconds before a query is stopped. Takes a whole number from 1 to 300 |
| `ROWDOOR_ALLOW_AGGREGATES` | `false` | true allows count, sum, avg, min and max. Takes true, false |
| `ROWDOOR_PORT` | `3851` | rowdoor: port on 127.0.0.1. Takes a whole number from 1 to 65535 |

## rowhook

Webhooks to your customers: signed, retried, recorded, and sent from SQL in your own transaction. [Its own docs](https://github.com/anbturki/rowhook#readme).

| Name | Default | What it is |
|---|---|---|
| `ROWHOOK_ALLOW_HTTP` | `false` | true also delivers to http endpoint URLs. Takes true, false |
| `ROWHOOK_ALLOWED_CIDRS` | empty | Private ranges that may be delivered to, split by commas, such as 10.1.2.0/24 |
| `ROWHOOK_TIMEOUT_SECONDS` | `15` | Seconds one delivery may take. Takes a whole number from 1 to 60 |
| `ROWHOOK_DISABLE_AFTER_HOURS` | `120` | Hours an endpoint may fail before it is turned off. Takes a whole number from 1 to 8760 |
| `ROWHOOK_RETENTION_DAYS` | `30` | Days that events are kept. Longer than they are tried again, which is over a day. Takes a whole number from 2 to 3650 |
| `ROWHOOK_MAX_ENDPOINTS_PER_CUSTOMER` | `50` | Endpoints one customer may have. Takes a whole number from 1 to 1000 |
| `ROWHOOK_PORT` | `3981` | rowhook: port on 127.0.0.1. Takes a whole number from 1 to 65535 |

## rowpast

History of the Postgres tables you choose, before and after each change and who made it, and an activity log. [Its own docs](https://github.com/anbturki/rowpast#readme).

| Name | Default | What it is |
|---|---|---|
| `ROWPAST_ACTIVITY_KEEP_DAYS` | empty | Days that history is kept. Empty keeps it. Takes a whole number from 1 to 36500 |
| `ROWPAST_LOG_LEVEL` | `info` | How much the server writes to its log. Takes trace, debug, info, warn, error, fatal, silent |
| `ROWPAST_PORT` | `3440` | rowpast: port on 127.0.0.1. Takes a whole number from 1 to 65535 |

## rowseek

Search over the tables you already have in Postgres, answering each caller only the rows they may read. [Its own docs](https://github.com/anbturki/rowseek#readme).

| Name | Default | What it is |
|---|---|---|
| `ROWSEEK_OPENAI_API_KEY` | empty | Your key at OpenAI, for search by meaning. Search by words needs none. **A secret** |
| `ROWSEEK_SELF_HOSTED_EMBEDDING_URL` | empty | Your own server for search by meaning, such as Ollama at http://host.docker.internal:11434. Takes an address that starts with http:// or https:// |
| `ROWSEEK_DEFAULT_LANGUAGE` | `simple` | The language of an index that names none. simple is for any. Takes arabic, armenian, basque, catalan, danish, dutch, english, estonian, finnish, french, german, greek, hindi, hungarian, indonesian, irish, italian, lithuanian, nepali, norwegian, portuguese, romanian, russian, serbian, simple, spanish, swedish, tamil, turkish, yiddish |
| `ROWSEEK_MAX_RESULT_LIMIT` | `100` | The most results in one answer. Takes a whole number from 20 to 1000 |
| `ROWSEEK_LOG_LEVEL` | `info` | How much the server writes to its log. Takes trace, debug, info, warn, error, fatal, silent |
| `ROWSEEK_PORT` | `3834` | rowseek: port on 127.0.0.1. Takes a whole number from 1 to 65535 |

## rowsignin

Sign-in for one app, with its users in your own Postgres. [Its own docs](https://github.com/anbturki/rowsignin#readme).

| Name | Default | What it is |
|---|---|---|
| `ROWSIGNIN_APP_NAME` | `Example` | Your app's name, on pages and in emails |
| `ROWSIGNIN_PUBLIC_URL` | `http://127.0.0.1:3840`, with the port | Where people reach it. Its tokens carry this address. Takes an address that starts with http:// or https:// |
| `ROWSIGNIN_REDIRECT_URLS` | `http://localhost:3000/` | Addresses of your app people may be sent back to, split by commas. Takes addresses that start with http:// or https://, split by commas |
| `ROWSIGNIN_SMTP_URL` | `smtp://rowsignin-mail:1025` | Your mail server with its login, such as smtps://user:password@smtp.example.com:465. Until then emails wait in a mailbox here for you to read. Takes an address that starts with smtp:// or smtps://. **A secret**. **Set it**: No email reaches anyone. They stay in the mailbox of this project |
| `ROWSIGNIN_SMTP_ALLOW_PLAINTEXT` | `rowsignin-mail` | Mail servers that may get email unencrypted, split by commas: rowsignin-mail for the mailbox in this project, or false when your mail server is elsewhere |
| `ROWSIGNIN_EMAIL_FROM` | `auth@example.com` | The sender. **Set it**: Emails say they are from auth@example.com, which mail servers refuse |
| `ROWSIGNIN_TRUSTED_PROXIES` | `gateway` | Proxies whose word on the caller's address counts, split by commas |
| `ROWSIGNIN_SIGN_UP` | `open` | open lets anyone make an account, closed only the people you add. Takes open, closed |
| `ROWSIGNIN_GOOGLE_CLIENT_ID` | empty | Sign in with Google: the client id of your app there. Together with `ROWSIGNIN_GOOGLE_CLIENT_SECRET` |
| `ROWSIGNIN_GOOGLE_CLIENT_SECRET` | empty | Sign in with Google: the client secret of your app there. **A secret**. Together with `ROWSIGNIN_GOOGLE_CLIENT_ID` |
| `ROWSIGNIN_GITHUB_CLIENT_ID` | empty | Sign in with GitHub: the client id of your app there. Together with `ROWSIGNIN_GITHUB_CLIENT_SECRET` |
| `ROWSIGNIN_GITHUB_CLIENT_SECRET` | empty | Sign in with GitHub: the client secret of your app there. **A secret**. Together with `ROWSIGNIN_GITHUB_CLIENT_ID` |
| `ROWSIGNIN_MICROSOFT_CLIENT_ID` | empty | Sign in with Microsoft: the client id of your app there. Together with `ROWSIGNIN_MICROSOFT_CLIENT_SECRET` |
| `ROWSIGNIN_MICROSOFT_CLIENT_SECRET` | empty | Sign in with Microsoft: the client secret of your app there. **A secret**. Together with `ROWSIGNIN_MICROSOFT_CLIENT_ID` |
| `ROWSIGNIN_DISCORD_CLIENT_ID` | empty | Sign in with Discord: the client id of your app there. Together with `ROWSIGNIN_DISCORD_CLIENT_SECRET` |
| `ROWSIGNIN_DISCORD_CLIENT_SECRET` | empty | Sign in with Discord: the client secret of your app there. **A secret**. Together with `ROWSIGNIN_DISCORD_CLIENT_ID` |
| `ROWSIGNIN_PASSWORD_MIN_LENGTH` | `10` | The shortest password. Takes a whole number from 8 to 64 |
| `ROWSIGNIN_BLOCK_DISPOSABLE_EMAILS` | `false` | true refuses new accounts with throwaway email addresses. Takes true, false |
| `ROWSIGNIN_ACCESS_TOKEN_SECONDS` | `600` | Seconds a token works before the app asks for a new one. Takes a whole number from 60 to 3600 |
| `ROWSIGNIN_SESSION_IDLE_DAYS` | `14` | Days without use after which a person signs in again. Takes a whole number from 1 to 365 |
| `ROWSIGNIN_SESSION_MAX_DAYS` | `90` | Days after which every person signs in again. Takes a whole number from 1 to 3650 |
| `ROWSIGNIN_LOG_LEVEL` | `info` | How much the server writes to its log. Takes trace, debug, info, warn, error, fatal, silent |
| `ROWSIGNIN_PORT` | `3840` | rowsignin: port on 127.0.0.1. Takes a whole number from 1 to 65535 |
| `ROWSIGNIN_MAIL_PORT` | `3842` | rowsignin mail: port on 127.0.0.1. Takes a whole number from 1 to 65535 |
