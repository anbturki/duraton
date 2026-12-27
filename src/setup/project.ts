import { randomUUID } from "node:crypto";
import { mkdir, readdir, realpath } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { CHECK_RESULT, checkKeys } from "../check/index.ts";
import {
  manifestsOf,
  planGateway,
  planInit,
  planModules,
  todoOf,
  withNeeded,
} from "../commands.ts";
import {
  BUILT_IN,
  DEFAULT_PORTS,
  GATEWAY,
  LOCK_FILE,
  MODULE_KINDS,
  type ModuleKind,
  SETTING_KIND,
  STATE_FILE,
} from "../constants.ts";
import { CHANGE, Draft, type FileChange } from "../draft.ts";
import { Failure, visible } from "../failure.ts";
import {
  portVariableOf,
  replaceReferences,
  type Setting,
} from "../manifest.ts";
import { missingIn, moduleGroup, portIn, projectGroup } from "../settings.ts";
import { diffOf } from "../show.ts";
import { type LoadedManifest, loadManifest, openRegistry } from "../source.ts";
import type {
  Answer,
  Choice,
  ModuleView,
  PlannedFile,
  PlanView,
  ProjectView,
  SettingsView,
  SettingView,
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

/** A provider could not be asked, and the person may go on without. */
export class Unasked extends Failure {}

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
    const mine = known.filter(({ manifest }) => installed[manifest.name]);
    const { missing, afterwards } = await todoOf(draft, mine);
    return {
      folder: visible(this.root),
      modules: known.map(({ manifest }): ModuleView => {
        const { name, title, description, ability, client } = manifest;
        const here = installed[name];
        const port = draft.value(portVariableOf(name));
        return {
          name,
          ability: ability?.title ?? title,
          sentence: ability?.sentence ?? description,
          docs: manifest.links.docs,
          version: manifest.version,
          installed: here?.version ?? null,
          hasRoute: manifest.routes.length > 0,
          address: here && port ? localAddress(port) : null,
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
      missing: missing.map(({ module, name, text }) => ({
        module,
        name,
        text,
      })),
      afterwards,
    };
  }

  private async chosen({ modules }: Choice): Promise<LoadedManifest[]> {
    const known = await this.known();
    const isKnown = (name: string) =>
      known.some(({ manifest }) => manifest.name === name);
    if (!modules.every(isKnown)) {
      throw new Failure("There is no module with that name");
    }
    return known.filter(({ manifest }) => modules.includes(manifest.name));
  }

  /** What can be set for a choice, with what `.env` holds. No secret is in it. */
  async settings(choice: Choice): Promise<SettingsView> {
    const draft = await Draft.open(this.root);
    const chosen = await this.chosen(choice);
    const needed = await withNeeded(draft, chosen);
    const manifests = needed.map(({ manifest }) => manifest);
    const groups = [
      ...manifests.map((manifest) => ({
        ...moduleGroup(manifest),
        missing: missingIn(manifest, (name) => draft.value(name)),
      })),
      { ...projectGroup(manifests, choice.gateway), missing: [] },
    ];
    const defaults = new Map(
      groups.flatMap(({ settings }) =>
        settings.map((each) => [each.name, each.default] as const),
      ),
    );
    const read = (name: string) =>
      draft.value(name) ?? defaults.get(name) ?? "";
    return {
      groups: groups.map(({ module, title, settings, missing }) => ({
        name: module ?? "",
        title,
        settings: settings.map((each) =>
          settingView(
            each,
            read,
            missing.find(({ name }) => name === each.name)?.text ?? null,
          ),
        ),
      })),
    };
  }

  /** Works out what the choice would change. Modules already here stay at their version. */
  async plan(choice: Choice): Promise<PlanView> {
    this.open = null;
    const chosen = await this.chosen(choice);
    const known = await this.known();
    const given = new Map(Object.entries(choice.settings ?? {}));
    const draft = await Draft.open(this.root, given);
    const isHere = (name: string) => Object.hasOwn(draft.state.modules, name);
    const removed = known
      .filter(({ source }) => source === BUILT_IN)
      .map(({ manifest }) => manifest.name)
      .filter((name) => isHere(name) && !choice.modules.includes(name));
    // One that is here is written again only for a setting its file may not have yet.
    const isSet = ({ manifest }: LoadedManifest) =>
      moduleGroup(manifest).settings.some(({ name }) => given.has(name));
    const added = chosen.filter(
      (each) => !isHere(each.manifest.name) || isSet(each),
    );
    for (const { manifest } of added.filter(isSet)) {
      const earlier = draft.state.modules[manifest.name]?.version;
      if (earlier === undefined || earlier === manifest.version) continue;
      draft.notices.push(
        `${manifest.name} goes from ${earlier} to ${manifest.version} with this.`,
      );
    }

    if (draft.isNew) await planInit(draft);
    if (choice.gateway) await planGateway(draft);
    else if (draft.state.gateway) removed.push(GATEWAY);
    await planModules(draft, added, removed);
    await draft.writeGateway();
    const checked = await this.tryKeys(draft, choice);

    const id = draft.isEmpty ? null : randomUUID();
    if (id !== null) this.open = { id, draft };
    return {
      id,
      files: [...draft.changes, ...draft.rootChanges()].map((each) =>
        plannedFile(draft, each),
      ),
      newNames: draft.newVariables.map(({ name }) => name),
      changedNames: draft.changedVariables.map(({ name }) => name),
      keptNames: draft.keptVariables,
      checked,
      removed,
      notices: draft.notices.map(visible),
    };
  }

  private async tryKeys(draft: Draft, choice: Choice): Promise<string[]> {
    if (choice.isUnchecked) return [];
    const checked = await checkKeys(draft, await manifestsOf(draft), true);
    const words = checked.map(({ module, text }) => `${module}: ${text}.`);
    const isAny = (result: string) =>
      checked.some((each) => each.result === result);
    if (isAny(CHECK_RESULT.refused)) throw new Failure(words.join("\n"));
    if (isAny(CHECK_RESULT.unreachable)) throw new Unasked(words.join("\n"));
    return words;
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
    const old = draft.sqlOfOldImages(new Set(kept));
    await draft.apply(new Set([...kept, ...old]));
  }

  /** The variable that sets each host port. */
  async ports(): Promise<Map<string, string>> {
    return (await Draft.open(this.root)).usedPorts();
  }
}

const FIELD_OF = {
  [SETTING_KIND.text]: "text",
  [SETTING_KIND.choice]: "choice",
  [SETTING_KIND.number]: "number",
  [SETTING_KIND.url]: "text",
  [SETTING_KIND.urls]: "text",
} as const;

function settingView(
  setting: Setting,
  read: (name: string) => string,
  missing: string | null,
): SettingView {
  const { name, description, accepts, secret } = setting;
  const value = read(name);
  const port = portIn(setting);
  const isDefault = value === setting.default;
  return {
    name,
    description,
    kind: FIELD_OF[accepts.kind],
    options: accepts.kind === SETTING_KIND.choice ? accepts.options : [],
    minimum: accepts.kind === SETTING_KIND.number ? accepts.minimum : null,
    maximum: accepts.kind === SETTING_KIND.number ? accepts.maximum : null,
    value: secret ? "" : visible(replaceReferences(value, read)),
    isSecret: secret,
    isSet: secret && value !== "" && !isDefault,
    isMore: setting.more,
    missing,
    follows: port !== null && isDefault ? port : null,
  };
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
