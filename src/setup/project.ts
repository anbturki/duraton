import { randomUUID } from "node:crypto";
import { mkdir, readdir, realpath } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { planAdd, planGateway, planInit, planRemove } from "../commands.ts";
import {
  BUILT_IN,
  DEFAULT_PORTS,
  GATEWAY,
  LOCK_FILE,
  MODULE_KINDS,
  type ModuleKind,
  STATE_FILE,
} from "../constants.ts";
import { CHANGE, Draft, type FileChange } from "../draft.ts";
import { Failure, visible } from "../failure.ts";
import { portVariableOf } from "../manifest.ts";
import { diffOf } from "../show.ts";
import { type LoadedManifest, loadManifest, openRegistry } from "../source.ts";
import type {
  Answer,
  Choice,
  ModuleView,
  PlannedFile,
  PlanView,
  ProjectView,
} from "./protocol.ts";

const NEW_FOLDER = "my-backend";
/** What a folder may hold and still count as empty. */
const UNNOTICED = [".DS_Store", ".git", LOCK_FILE];

const isMissing = (error: unknown) =>
  error instanceof Error && "code" in error && error.code === "ENOENT";

/** The real path of a folder that may not exist yet. */
async function realFolder(path: string): Promise<string> {
  try {
    return await realpath(path);
  } catch (error) {
    if (!isMissing(error) || dirname(path) === path) throw error;
    return join(await realFolder(dirname(path)), basename(path));
  }
}

/** The folder named, or else this one when it is empty or holds a project, or else a new one inside it. */
export async function setupFolder(given: string | undefined): Promise<string> {
  if (given !== undefined) return realFolder(resolve(given));
  const here = await realpath(process.cwd());
  const names = await readdir(here);
  const isUsable =
    names.includes(STATE_FILE) ||
    names.every((name) => UNNOTICED.includes(name));
  return isUsable ? here : realFolder(join(here, NEW_FOLDER));
}

const localAddress = (port: string | number) => `http://127.0.0.1:${port}`;

export class SetupProject {
  private readonly registry = openRegistry(undefined);
  private open: { readonly id: string; readonly draft: Draft } | null = null;

  constructor(readonly root: string) {}

  /** The names this package knows, which are the only ones the page can choose. */
  private async known(): Promise<LoadedManifest[]> {
    const { modules } = await this.registry.index();
    const place = ({ kind }: { kind: ModuleKind }) =>
      MODULE_KINDS.indexOf(kind);
    return Promise.all(
      modules
        .toSorted((a, b) => place(a) - place(b))
        .map(({ name }) => loadManifest(name, this.registry)),
    );
  }

  async view(): Promise<Omit<ProjectView, "start">> {
    const [draft, known] = await Promise.all([
      Draft.open(this.root),
      this.known(),
    ]);
    const installed = draft.state.modules;
    const names = known.map(({ manifest }) => manifest.name);
    return {
      folder: visible(this.root),
      modules: known.map(({ manifest }): ModuleView => {
        const { name, title, description, ability, client } = manifest;
        const mine = installed[name];
        const port = draft.value(portVariableOf(name));
        return {
          name,
          ability: ability?.title ?? title,
          sentence: ability?.sentence ?? description,
          docs: manifest.links.docs,
          version: manifest.version,
          installed: mine?.version ?? null,
          hasRoute: manifest.routes.length > 0,
          address: mine && port ? localAddress(port) : null,
          install: client
            ? `npm install ${client.package}@${client.version}`
            : null,
        };
      }),
      others: Object.keys(installed).filter((name) => !names.includes(name)),
      hasGateway: draft.state.gateway,
      gatewayAddress: draft.state.gateway
        ? localAddress(draft.value("GATEWAY_PORT") ?? DEFAULT_PORTS.gateway)
        : null,
    };
  }

  /** Works out what the choice would change. Modules already here stay at their version. */
  async plan(choice: Choice): Promise<PlanView> {
    this.open = null;
    const known = await this.known();
    const unknown = choice.modules.some(
      (name) => !known.some(({ manifest }) => manifest.name === name),
    );
    if (unknown) throw new Failure("There is no module with that name");
    const draft = await Draft.open(this.root);
    const isHere = (name: string) => Object.hasOwn(draft.state.modules, name);
    const removed = known
      .filter(({ source }) => source === BUILT_IN)
      .map(({ manifest }) => manifest.name)
      .filter((name) => isHere(name) && !choice.modules.includes(name));
    const added = known.filter(
      ({ manifest }) =>
        choice.modules.includes(manifest.name) && !isHere(manifest.name),
    );

    if (draft.isNew) await planInit(draft);
    for (const name of removed) await planRemove(draft, name);
    for (const each of added) await planAdd(draft, each);
    if (choice.gateway !== draft.state.gateway) {
      if (choice.gateway) planGateway(draft);
      else {
        await planRemove(draft, GATEWAY);
        removed.push(GATEWAY);
      }
    }
    await draft.writeGateway();

    const id = draft.isEmpty ? null : randomUUID();
    if (id !== null) this.open = { id, draft };
    return {
      id,
      files: [...draft.changes, ...draft.rootChanges()].map((each) =>
        plannedFile(draft, each),
      ),
      newNames: draft.newVariables.map(({ name }) => name),
      keptNames: draft.keptVariables,
      removed,
    };
  }

  /** Writes the plan that was shown, once. */
  async write({ plan, replace }: Answer): Promise<void> {
    const open = this.open;
    this.open = null;
    if (open?.id !== plan) {
      throw new Failure(
        "This is not the last plan that was shown. Check it again.",
      );
    }
    const { draft } = open;
    const kept = draft.changes
      .filter((each) => draft.isTheirs(each) && !replace.includes(each.path))
      .map(({ path }) => path);
    const refuseIfMoved = async () => {
      if ((await realFolder(this.root)) === this.root) return;
      throw new Failure("The folder moved while this was open");
    };
    await refuseIfMoved();
    await mkdir(this.root, { recursive: true });
    await refuseIfMoved();
    await draft.apply(new Set(kept));
  }

  /** The variable that sets each host port. */
  async ports(): Promise<Map<string, string>> {
    return (await Draft.open(this.root)).usedPorts();
  }
}

function plannedFile(draft: Draft, each: FileChange): PlannedFile {
  const isTheirs = draft.isTheirs(each);
  const whole = visible(
    draft.hideSecrets(each.change === CHANGE.create ? each.after : each.before),
  )
    .trimEnd()
    .split("\n");
  const isWhole =
    each.change === CHANGE.create || each.change === CHANGE.remove;
  return {
    path: each.path,
    change: each.change,
    lines: isWhole ? whole : diffOf(draft, each),
    isTheirs,
  };
}
