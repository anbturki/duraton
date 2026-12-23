#!/usr/bin/env node
import { mkdir, realpath } from "node:fs/promises";
import { resolve } from "node:path";
import confirm from "@inquirer/confirm";
import { Command } from "commander";
import packageJson from "../package.json" with { type: "json" };
import {
  isBuiltIn,
  planAdd,
  planGateway,
  planInit,
  planRemove,
} from "./commands.ts";
import { GATEWAY, PRODUCT } from "./constants.ts";
import { CHANGE, Draft } from "./draft.ts";
import { Failure, visible } from "./failure.ts";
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
    const isRemoval =
      change.change === CHANGE.remove && draft.keptEdits.includes(change.path);
    if (change.change !== CHANGE.edited && !isRemoval) continue;
    heading(`You changed ${change.path}`);
    sayDiff(change);
    if (options.overwrite) continue;
    const message = isRemoval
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
    return false;
  }
  sayPlan(draft);
  for (const each of added) sayModule(each);
  sayWarnings(added);
  if (!(await agreed("Write this?", options, added))) {
    say("Nothing was written.");
    return false;
  }
  await draft.apply(await keptPaths(draft, options));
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
  const added: LoadedManifest[] = [];
  for (const name of new Set(names)) {
    if (name === GATEWAY) {
      planGateway(draft);
      continue;
    }
    const loaded = await loadManifest(name, registry);
    await planAdd(draft, loaded);
    added.push(loaded);
  }
  await draft.writeGateway();
  if (await carryOut(draft, options, added)) sayNext(added);
}

async function remove(names: readonly string[], options: WriteOptions) {
  const draft = await Draft.open(await projectRoot());
  for (const name of new Set(names)) await planRemove(draft, name);
  await draft.writeGateway();
  if (!(await carryOut(draft, options, []))) return;
  heading("Next");
  say("  docker compose up -d --wait --remove-orphans");
  say(
    "The data stays: volumes, databases, their logins and the names in .env.",
  );
}

async function list(options: {
  readonly registry?: string;
  readonly json?: boolean;
}) {
  const { modules } = (await Draft.open(await projectRoot())).state;
  const index = await openRegistry(options.registry).index();
  if (options.json) {
    const rows = index.modules.map((each) => ({
      ...each,
      installed: modules[each.name]?.version ?? null,
    }));
    say(JSON.stringify(rows, null, 2));
    return;
  }
  for (const { name, kind, version, description } of index.modules) {
    const installed = modules[name];
    const mark = installed ? `added ${installed.version}` : "";
    heading(`${name.padEnd(12)}${kind.padEnd(11)}${version.padEnd(16)}${mark}`);
    say(`  ${description}`);
  }
}

const program = new Command(PRODUCT)
  .description(packageJson.description)
  .version(packageJson.version);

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

try {
  await program.parseAsync();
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
