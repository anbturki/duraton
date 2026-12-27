# The set-up page

```sh
npx @duraton/cli@next setup
npx @duraton/cli@next setup pgchannel rowseek   # with these switched on
```

| Option              | What it does                                                                                          |
| ------------------- | ----------------------------------------------------------------------------------------------------- |
| `--folder <folder>` | Where the project is. Without it: this folder if it is empty or a project, or else `my-backend` in it |
| `--no-open`         | Prints the address and opens no browser                                                               |

There is also a short script that starts the same tool with the Node.js or Bun you have. [Read it first](../install.sh).

```sh
curl -fsSL https://raw.githubusercontent.com/anbturki/duraton/main/install.sh | sh
```

## What it does

| Step   | What happens                                                                                                       |
| ------ | ------------------------------------------------------------------------------------------------------------------ |
| Choose | Nothing is written. Modules already in the project are on; switching one off removes it and keeps its data         |
| Set    | What the modules you chose can be told: keys, ports, limits. All of it can stay as it is                           |
| Check  | Tries the keys you typed at their providers. Then every file, whole or as a difference, and what changes in `.env` |
| Write  | Writes what you just saw, or nothing if a file changed meanwhile. A file you edited stays unless you say yes to it |
| Start  | Runs `docker compose up -d --wait --remove-orphans` in the project, and shows each service                         |

At the end the page lists what is still missing, and what does not work until then. Open it again at any time to add it: `Next: settings` works in a project where you change no module.

| When a key is tried            | What the page does                             |
| ------------------------------ | ---------------------------------------------- |
| The provider refuses it        | Stops. Nothing is written                      |
| The provider cannot be reached | Says so. Try again, or go on without the check |
| The provider accepts it        | Goes on                                        |

A check only reads: it asks an AI provider about the model, signs in to a mail server and leaves without sending, or lists one file of a bucket.

A key goes only to the server it was given for. When you change the provider or its address, give the key again too, or nothing is written.

It writes the same files as `init`, `add` and `remove`. To bring a module to a newer version, or to add one from another registry, use `add`.

Docker Compose tells projects apart by the `name:` in `compose.yaml` alone. A new project gets its folder's name and four random characters. If you copy a project's folder, give the copy another name, or both use the same containers and data. The page does not start a project while another folder has containers of the same name.

## Who can use it

- It listens on 127.0.0.1 only, at a free port, and stops when you press Close or Ctrl+C, or after 15 minutes without use.
- The address holds a token that works once. The page trades it for a key that stays in its tab. There is no cookie, as browsers send those to every port of your machine.
- It answers only at its exact address and only to its own page, so other sites cannot call it.
- The page can choose modules of this package, by name. It can set the values those modules name, each checked against what it may hold. It cannot give a path or a command.
- Passwords and keys in `.env` are never sent to the page or printed: the page is only told that one is there. One you type goes to `.env` and its provider alone, and one that you wrote into a file is hidden there too. It does show the ports.
- The address is never an argument of a program, as other people on the machine can read those.
