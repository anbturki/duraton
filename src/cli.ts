#!/usr/bin/env node
import { mkdir, realpath } from "node:fs/promises";
import { resolve } from "node:path";
import confirm from "@inquirer/confirm";
import { Command } from "commander";
import packageJson from "../package.json" with { type: "json" };
import { isBuiltIn, planGateway, planInit, planModules } from "./commands.ts";
import { BUILT_IN, COMPOSE_FILE, GATEWAY, PRODUCT } from "./constants.ts";
import { CHANGE, Draft, imageIn } from "./draft.ts";
import { Failure, visible } from "./failure.ts";
import { readProjectFile } from "./project-files.ts";
import { openBrowser } from "./setup/open-browser.ts";
import { SetupProject, setupFolder } from "./setup/project.ts";
import { serveSetup } from "./setup/server.ts";
import {
  heading,
  say,
  sayDiff,
  sayModule,
  sayNext,
  sayPlan,
  sayWarnings,
} from "./show.ts";
import { type LoadedManifest, loadManifest, openRegistry } from "./source.ts";

const EXIT_REFUSED = 1;
const EXIT_STOPPED = 130;
const STOP_SIGNALS = ["SIGINT", "SIGTERM", "SIGHUP"] as const;
/** Node and this file. */
const ARGUMENTS_BEFORE_COMMAND = 2;

interface WriteOptions {
  readonly yes?: boolean;
  readonly overwrite?: boolean;
}

interface AddOptions extends WriteOptions {
  readonly registry?: string;
  readonly trust?: readonly string[];
}

const isInteractive = () =>
  process.stdin.isTTY === true && process.stdout.isTTY === true;

/** `--yes` answers for this package's own modules only; one from elsewhere needs a person, or the digest of the exact manifest that person read. */
async function agreed(
  message: string,
  options: AddOptions,
  added: readonly LoadedManifest[],
): Promise<boolean> {
  const foreign = added.filter((each) => !isBuiltIn(each));
  const isTrusted = foreign.every(({ digest }) =>
    options.trust?.includes(digest),
  );
  if (foreign.length ? isTrusted : options.yes) return true;
  if (isInteractive()) return confirm({ message, default: false });
  const flags = foreign.map(({ digest }) => `--trust ${digest}`).join(" ");
  throw new Failure(
    `Nothing was written. To agree without a terminal, add ${flags || "--yes"}`,
  );
}

/** The paths to leave alone. Each edited file is shown and asked about on its own. */
async function keptPaths(
  draft: Draft,
  options: WriteOptions,
): Promise<Set<string>> {
  const kept = new Set<string>();
  for (const change of draft.changes) {
    if (!draft.isTheirs(change)) continue;
    heading(`You changed ${change.path}`);
    sayDiff(draft, change);
    if (options.overwrite) continue;
    const message =
      change.change === CHANGE.remove
        ? "Delete your version?"
        : "Replace your version with the new one?";
    const isReplaced =
      isInteractive() && (await confirm({ message, default: false }));
    if (isReplaced) continue;
    kept.add(change.path);
    say(`  Kept yours: ${change.path}`);
  }
  return kept;
}

async function carryOut(
  draft: Draft,
  options: AddOptions,
  added: readonly LoadedManifest[],
): Promise<boolean> {
  for (const path of draft.keptEdits) {
    const isRemoved = draft.changes.some((each) => each.path === path);
    if (!isRemoved) say(`Your changes to ${path} are kept.`);
  }
  if (draft.isEmpty) {
    say("Nothing to change.");
    for (const notice of draft.notices) say(notice);
    return false;
  }
  sayPlan(draft);
  for (const each of added) sayModule(each);
  sayWarnings(added);
  if (!(await agreed("Write this?", options, added))) {
    say("Nothing was written.");
    return false;
  }
  const kept = await keptPaths(draft, options);
  const held = draft.sqlOfOldImages(kept);
  for (const path of held) {
    say(`  Left as it was, for the image you kept: ${path}`);
  }
  await draft.apply(new Set([...kept, ...held]));
  say("Done.");
  return true;
}

const projectRoot = () => realpath(process.cwd());

async function init(folder: string | undefined, options: WriteOptions) {
  if (folder !== undefined) await mkdir(resolve(folder), { recursive: true });
  const root = await realpath(resolve(folder ?? "."));
  const draft = await Draft.open(root);
  await planInit(draft);
  const isWritten = await carryOut(draft, { ...options, yes: true }, []);
  if (isWritten) say("Next: add a module, for example: add pgchannel");
}

async function add(names: readonly string[], options: AddOptions) {
  const draft = await Draft.open(await projectRoot());
  const registry = openRegistry(options.registry);
  const chosen: LoadedManifest[] = [];
  for (const name of new Set(names)) {
    if (name === GATEWAY) {
      planGateway(draft);
      continue;
    }
    chosen.push(await loadManifest(name, registry));
  }
  const added = await planModules(draft, chosen);
  await draft.writeGateway();
  if (await carryOut(draft, options, added)) sayNext(added);
}

async function remove(names: readonly string[], options: WriteOptions) {
  const draft = await Draft.open(await projectRoot());
  await planModules(draft, [], [...new Set(names)]);
  await draft.writeGateway();
  if (!(await carryOut(draft, options, []))) return;
  heading("Next");
  say("  docker compose up -d --wait --remove-orphans");
  say(
    "The data stays: volumes, databases, their logins and the names in .env.",
  );
}

/** The image tag in the module's own file, which stays behind when the person kept their version of it. */
async function tagInFile(root: string, name: string): Promise<string | null> {
  const path = `modules/${name}/${COMPOSE_FILE}`;
  const text = await readProjectFile(root, path);
  if (text === null) return null;
  const [, tag] = /:([\w.-]+)$/.exec(imageIn(text, name) ?? "") ?? [];
  return tag ?? null;
}

async function list(options: {
  readonly registry?: string;
  readonly json?: boolean;
}) {
  const root = await projectRoot();
  const { modules } = (await Draft.open(root)).state;
  const index = await openRegistry(options.registry).index();
  const rows = await Promise.all(
    index.modules.map(async (each) => {
      const installed = modules[each.name]?.version ?? null;
      // Elsewhere, a tag need not be the version.
      const isOurs = modules[each.name]?.source === BUILT_IN;
      const runs = isOurs ? await tagInFile(root, each.name) : null;
      return { ...each, installed, runs };
    }),
  );
  if (options.json) {
    say(JSON.stringify(rows, null, 2));
    return;
  }
  for (const { name, kind, version, description, installed, runs } of rows) {
    const isKept = runs !== null && runs !== installed;
    const kept = isKept ? `, but your compose.yaml runs ${runs}` : "";
    const mark = installed ? `added ${installed}${kept}` : "";
    heading(`${name.padEnd(12)}${kind.padEnd(11)}${version.padEnd(16)}${mark}`);
    say(`  ${description}`);
  }
}

async function setup(
  names: readonly string[],
  options: { readonly folder?: string; readonly open: boolean },
) {
  const registry = openRegistry(undefined);
  const chosen = [...new Set(names)];
  for (const name of chosen) await loadManifest(name, registry);
  const project = new SetupProject(await setupFolder(options.folder));
  const { address, opened, closed } = await serveSetup({
    project,
    chosen,
    tell: say,
  });
  const forget =
    options.open && isInteractive() ? await openBrowser(address) : null;
  if (forget) {
    void opened.then(forget);
    for (const signal of STOP_SIGNALS) {
      process.once(signal, async () => {
        await forget();
        process.exit(EXIT_STOPPED);
      });
    }
  }
  say(forget ? "The page is open in your browser. If not, go to:" : "Go to:");
  say(`  ${address}`);
  say("It works once, on this machine only. Press Ctrl+C to stop.");
  await closed;
  await forget?.();
  // Under Bun, a request that never ends would keep this alive.
  process.exit();
}

// Windows looks for a program in the current folder before PATH, and a project could hold a docker.exe of its own.
if (process.platform === "win32") {
  process.env.NoDefaultCurrentDirectoryInExePath = "1";
}

const program = new Command(PRODUCT)
  .description(packageJson.description)
  .version(packageJson.version);

program
  .command("setup")
  .description("Choose modules on a local page, check the files and start them")
  .argument("[module...]", "modules to switch on at first")
  .option(
    "-f, --folder <folder>",
    "default: this folder if it is empty or a project, or else my-backend in it",
  )
  .option("--no-open", "print the address and open no browser")
  .action(setup);

program
  .command("init")
  .description("Start a project: Postgres and an empty list of modules")
  .argument("[folder]", "default: this folder")
  .option("--overwrite", "replace files you changed")
  .action(init);

program
  .command("add")
  .description(
    `Add modules, or bring them to this version. "${GATEWAY}" gives them one address`,
  )
  .argument("<module...>", "names in the registry, or URLs of manifests")
  .option("-r, --registry <place>", "the URL or folder of another registry")
  .option("-y, --yes", "write without asking")
  .option(
    "--trust <digest...>",
    "agree to these exact manifests from another registry",
  )
  .option("--overwrite", "replace files you changed")
  .action(add);

program
  .command("list")
  .description("Show the registry's modules")
  .option("-r, --registry <place>", "the URL or folder of another registry")
  .option("--json", "print JSON")
  .action(list);

program
  .command("remove")
  .description("Remove modules from the project and keep their data")
  .argument("<module...>")
  .option("-y, --yes", "write without asking")
  .option("--overwrite", "delete files you changed")
  .action(remove);

process.stdout.on("error", (error: NodeJS.ErrnoException) => {
  if (error.code === "EPIPE") process.exit();
  throw error;
});

try {
  const isBare = process.argv.length === ARGUMENTS_BEFORE_COMMAND;
  await program.parseAsync(
    isBare && isInteractive() ? [...process.argv, "setup"] : process.argv,
  );
} catch (error) {
  const isStopped = error instanceof Error && error.name === "ExitPromptError";
  if (isStopped) {
    process.stderr.write("Stopped. Nothing was written.\n");
    process.exitCode = EXIT_STOPPED;
  } else if (error instanceof Failure) {
    process.stderr.write(`${visible(error.message)}\n`);
    process.exitCode = EXIT_REFUSED;
  } else {
    throw error;
  }
}
