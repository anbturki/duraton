import { basename } from "node:path";
import { isSeq, parseDocument, YAMLSeq } from "yaml";
import {
  COMPOSE_FILE,
  CORE_COMPOSE_FILE,
  DATABASE_FILE,
  DEFAULT_PORTS,
  ENV_FILE,
  GATEWAY_COMPOSE_FILE,
  GATEWAY_PORT,
  GITIGNORE_FILE,
  LOCK_FILE,
  POSTGRES_PORT,
  STATE_FILE,
} from "./constants.ts";
import {
  appendLines,
  type EnvLine,
  isAbove,
  randomHex,
  replaceValue,
  valuesIn,
} from "./env-file.ts";
import { Failure } from "./failure.ts";
import { replaceReferences } from "./manifest.ts";
import {
  digestOf,
  lockProject,
  readProjectFile,
  removeProjectFile,
  writeProjectFile,
} from "./project-files.ts";
import { coreFiles, gatewayFiles, HEADER } from "./render-core.ts";
import {
  emptyState,
  PROJECT_NAME,
  type ProjectState,
  parseState,
  stateText,
} from "./state.ts";

export const CHANGE = {
  create: "create",
  update: "update",
  /** The user changed the file, and the tool has a new version of it. */
  edited: "edited",
  remove: "remove",
} as const;
export type Change = (typeof CHANGE)[keyof typeof CHANGE];

/** A value this long is hidden whatever its name. */
const SHORTEST_SECRET = 10;
const SHORTEST_NAMED_SECRET = 4;
export const SECRET_NAME = /PASSWORD|SECRET|KEY|TOKEN/;
/** Random bytes at the end of a new project's name. */
const NAME_BYTES = 2;

export interface FileChange {
  readonly path: string;
  readonly change: Change;
  readonly before: string;
  readonly after: string;
  /** The digest of the version offered before this one. */
  readonly offered?: string;
}

/** What a person asked to set, by name. */
export type Given = ReadonlyMap<string, string>;
const NOTHING_GIVEN: Given = new Map();

/** The ways a person may have written a value into a YAML file or a URL. */
function writtenForms(value: string): string[] {
  const parts = [value, ...value.split("\n")].filter(
    (part) => part.length >= SHORTEST_NAMED_SECRET,
  );
  return parts.flatMap((part) => [
    part,
    part.replaceAll("$", "$$$$"),
    JSON.stringify(part).slice(1, -1),
    part.replaceAll("'", "''"),
    encodeURIComponent(part),
  ]);
}

/** The image of the module's own service in its compose.yaml, without the digest. */
export function imageIn(text: string, module: string): string | null {
  const file = parseDocument(text);
  if (file.errors.length) return null;
  const image = file.getIn(["services", module, "image"]);
  return typeof image === "string" ? (image.split("@")[0] ?? null) : null;
}

/** Everything one command would do to a project, worked out before anything is written. */
export class Draft {
  readonly changes: FileChange[] = [];
  readonly newVariables: EnvLine[] = [];
  /** Already in `.env`, and a person asked for another value. */
  readonly changedVariables: EnvLine[] = [];
  /** Names already in `.env`, whose values are used as they are. */
  readonly keptVariables: string[] = [];
  /** What the person should know before a yes, beside the files. */
  readonly notices: string[] = [];
  /** Changed by the user while the tool's own version stayed the same. */
  readonly keptEdits: string[] = [];
  /** Files that are the person's from the start: made when missing, and never looked at again. */
  private readonly starters = new Map<string, string>();

  private constructor(
    readonly root: string,
    readonly given: Given,
    readonly state: ProjectState,
    private readonly stateBefore: string | null,
    private readonly envBefore: string | null,
    private readonly env: Readonly<Record<string, string>>,
    private composeText: string | null,
    private readonly composeBefore: string | null,
    private readonly gitignore: string | null,
  ) {}

  static async open(root: string, given = NOTHING_GIVEN): Promise<Draft> {
    const [stateFile, envText, compose, gitignore] = await Promise.all(
      [STATE_FILE, ENV_FILE, COMPOSE_FILE, GITIGNORE_FILE].map((path) =>
        readProjectFile(root, path),
      ),
    );
    const state = stateFile ? parseState(stateFile, STATE_FILE) : emptyState();
    return new Draft(
      root,
      given,
      state,
      stateFile ?? null,
      envText ?? null,
      valuesIn(envText ?? ""),
      compose ?? null,
      compose ?? null,
      gitignore ?? null,
    );
  }

  get isNew(): boolean {
    return this.stateBefore === null;
  }

  /** Whether there is a project, or this draft makes one. */
  get hasProject(): boolean {
    return !this.isNew || Object.keys(this.state.files).length > 0;
  }

  start(): void {
    if (this.isNew && this.composeBefore !== null) {
      throw new Failure(
        `There is already a ${COMPOSE_FILE} here that this tool did not write. Start in an empty folder.`,
      );
    }
    if (this.composeText === null) {
      this.state.projectName ??= this.newProjectName();
      const name = JSON.stringify(this.state.projectName);
      this.composeText = `# ${HEADER}\nname: ${name}\n`;
      const files = Object.keys(this.state.files);
      for (const path of files) {
        if (path.endsWith(`/${COMPOSE_FILE}`)) this.include(path);
      }
    }
  }

  /** Compose tells projects apart by name alone, so two folders of one name would share containers and volumes. */
  private newProjectName(): string {
    const folder = basename(this.root)
      .toLowerCase()
      .replace(/[^a-z0-9_-]+/g, "-")
      .replace(/^[^a-z0-9]+/, "");
    const name = folder || "backend";
    // Projects of the first versions have the plain name, and their data is under it.
    return this.isNew ? `${name}-${randomHex(NAME_BYTES)}` : name;
  }

  /** As it will be written. An address may hold the name of a port in it. */
  value(name: string): string | undefined {
    const planned = [...this.changedVariables, ...this.newVariables];
    return planned.find((each) => each.name === name)?.value ?? this.env[name];
  }

  /** As it is in `.env` now. */
  valueBefore(name: string): string | undefined {
    return this.env[name];
  }

  /** As Compose reads it. */
  resolved(name: string): string | undefined {
    const value = this.value(name);
    if (value === undefined || this.isLiteral(name)) return value;
    return replaceReferences(value, (each) => this.value(each) ?? "");
  }

  /** The template with each name in it as Compose reads it. A name that is not in `.env` has its default. */
  resolvedIn(template: string, defaults: ReadonlyMap<string, string>): string {
    return replaceReferences(
      template,
      (name) => this.resolved(name) ?? defaults.get(name) ?? "",
    );
  }

  private isLiteral(name: string): boolean {
    const planned = [...this.changedVariables, ...this.newVariables];
    return planned.some((each) => each.name === name && each.isGiven);
  }

  /** A shell variable of that name would take its place in every container. */
  refuseFromShell(name: string): void {
    const shell = process.env[name];
    if (shell === undefined || shell === this.env[name]) return;
    throw new Failure(
      `${name} is set in your shell, and Docker Compose would use it in place of the one in ${ENV_FILE}. Run "unset ${name}" and try again.`,
    );
  }

  /** Adds `name` to `.env` unless it is there. */
  variable(name: string, comment: string, make: () => string): void {
    this.refuseFromShell(name);
    const given = this.given.get(name);
    if (this.env[name] !== undefined) {
      if (given !== undefined && given !== this.env[name]) {
        this.change(name, comment, given, true);
      } else if (!this.keptVariables.includes(name)) {
        this.keptVariables.push(name);
      }
      return;
    }
    if (this.newVariables.some((each) => each.name === name)) return;
    const value = given ?? make();
    const isGiven = given !== undefined;
    this.newVariables.push({ name, comment, value, isGiven });
  }

  /** Puts a value in the place of the one planned or there. */
  change(name: string, comment: string, value: string, isGiven = false): void {
    const line = { name, comment, value, isGiven };
    const list =
      this.env[name] === undefined ? this.newVariables : this.changedVariables;
    const at = list.findIndex((each) => each.name === name);
    if (at === -1) list.push(line);
    else list[at] = line;
    const kept = this.keptVariables.indexOf(name);
    if (kept !== -1) this.keptVariables.splice(kept, 1);
  }

  /** Whether `first` stands above `second` in `.env`, or will. */
  isAbove(first: string, second: string): boolean {
    return isAbove(this.envAfter, first, second);
  }

  private get envAfter(): string {
    const changed = this.changedVariables.reduce(
      (text, line) => replaceValue(text, line),
      this.envBefore ?? "",
    );
    return appendLines(changed, this.newVariables);
  }

  /** Whether the person changed the file, or wrote it. */
  async isEdited(path: string): Promise<boolean> {
    const text = await readProjectFile(this.root, path);
    return text !== null && digestOf(text) !== this.state.files[path];
  }

  async write(files: ReadonlyMap<string, string>): Promise<void> {
    for (const [path, after] of files) {
      const offered = this.state.files[path];
      const before = await readProjectFile(this.root, path);
      const digest = digestOf(after);
      this.state.files[path] = digest;
      if (before === null) {
        this.changes.push({ path, change: CHANGE.create, before: "", after });
        continue;
      }
      if (before === after) continue;
      if (offered === digest) {
        this.keptEdits.push(path);
        continue;
      }
      const isEdited = offered !== digestOf(before);
      const change = isEdited ? CHANGE.edited : CHANGE.update;
      this.changes.push({ path, change, before, after, offered });
    }
  }

  /** Whether it will be made. One that is there stays as it is. */
  async writeOnce(path: string, text: string): Promise<boolean> {
    if ((await readProjectFile(this.root, path)) !== null) return false;
    this.starters.set(path, text);
    return true;
  }

  async remove(prefix: string): Promise<void> {
    const paths = Object.keys(this.state.files).filter((path) =>
      path.startsWith(prefix),
    );
    for (const path of paths) {
      const before = await readProjectFile(this.root, path);
      const isEdited =
        before !== null && digestOf(before) !== this.state.files[path];
      delete this.state.files[path];
      if (before === null) continue;
      if (isEdited) this.keptEdits.push(path);
      this.changes.push({ path, change: CHANGE.remove, before, after: "" });
    }
  }

  async writeCore(): Promise<void> {
    await this.write(coreFiles());
    this.include(CORE_COMPOSE_FILE);
  }

  async writeGateway(): Promise<void> {
    if (!this.state.gateway) return;
    const routes = Object.values(this.state.modules).flatMap(
      (each) => each.routes,
    );
    await this.write(gatewayFiles(routes));
    this.include(GATEWAY_COMPOSE_FILE);
  }

  include(path: string): void {
    this.changeIncludes((items) => {
      if (!items.includes(path)) items.push(path);
      return items;
    });
  }

  exclude(path: string): void {
    this.changeIncludes((items) => items.filter((each) => each !== path));
  }

  private changeIncludes(edit: (paths: string[]) => string[]): void {
    try {
      this.editIncludes(edit);
    } catch (error) {
      if (error instanceof Failure) throw error;
      // Not in the words of the parser, which quote the file.
      throw new Failure(
        `${COMPOSE_FILE} cannot be read. "docker compose config" says what is wrong with it.`,
      );
    }
  }

  /** Changes the list in the user's own file and leaves its comments and the rest as they are. */
  private editIncludes(edit: (paths: string[]) => string[]): void {
    const document = parseDocument(this.composeText ?? "");
    const [broken] = document.errors;
    if (broken) {
      // Only the place: the message quotes the line, which may hold a password.
      const line = broken.linePos?.[0].line;
      throw new Failure(
        `${COMPOSE_FILE} is not valid YAML${line ? ` at line ${line}` : ""}`,
      );
    }
    const found = document.get("include");
    const list = isSeq(found) ? found : new YAMLSeq();
    const pathOf = (item: unknown): string => {
      const plain: unknown = document.createNode(item).toJSON();
      if (typeof plain === "string") return plain;
      const path =
        plain && typeof plain === "object" && "path" in plain
          ? plain.path
          : null;
      return String(Array.isArray(path) ? path[0] : path);
    };
    const paths = list.items.map(pathOf);
    const wanted = edit([...paths]);
    if (wanted.length === paths.length && isSeq(found)) return;
    list.items = [
      ...list.items.filter((item) => wanted.includes(pathOf(item))),
      ...wanted
        .filter((path) => !paths.includes(path))
        .map((path) => document.createNode(path)),
    ];
    if (!isSeq(found)) document.set("include", list);
    this.composeText = document.toString({ lineWidth: 0 });
  }

  /** The text without any value of `.env` that could be a secret. A person may have pasted one into a file of theirs. */
  hideSecrets(text: string): string {
    const before = Object.entries(this.env);
    return [...before, ...Object.entries(this.allValues)]
      .filter(
        ([name, value]) =>
          value.length >= SHORTEST_SECRET ||
          (SECRET_NAME.test(name) && value.length >= SHORTEST_NAMED_SECRET),
      )
      .flatMap(([, value]) => writtenForms(value))
      .sort((a, b) => b.length - a.length)
      .reduce((left, value) => left.replaceAll(value, "(hidden)"), text);
  }

  private get allValues(): Readonly<Record<string, string>> {
    const all = { ...this.env };
    for (const { name, value } of this.changedVariables) all[name] = value;
    for (const { name, value } of this.newVariables) all[name] = value;
    return all;
  }

  /** The variable that sets a host port of the project, other than `except`. */
  portOwner(port: string, except: string): string | undefined {
    const standard = {
      [POSTGRES_PORT]: String(DEFAULT_PORTS.postgres),
      [GATEWAY_PORT]: String(DEFAULT_PORTS.gateway),
    };
    const all: Readonly<Record<string, string>> = {
      ...standard,
      ...this.allValues,
    };
    return Object.keys(all).find(
      (name) => name.endsWith("_PORT") && name !== except && all[name] === port,
    );
  }

  /** The host ports of the project, by the variable that sets each. */
  usedPorts(): Map<string, string> {
    const used = new Map<string, string>();
    const all = this.allValues;
    for (const [name, value] of Object.entries(all)) {
      if (name.endsWith("_PORT")) used.set(value, name);
    }
    const standard = [
      [POSTGRES_PORT, DEFAULT_PORTS.postgres],
      [GATEWAY_PORT, DEFAULT_PORTS.gateway],
    ] as const;
    for (const [name, port] of standard) {
      if (all[name] === undefined) used.set(String(port), name);
    }
    return used;
  }

  private get newGitignore(): string | null {
    const lines = (this.gitignore ?? "")
      .split("\n")
      .map((line) => line.replace(/[ \r]+$/, ""));
    const later = lines.slice(lines.lastIndexOf(ENV_FILE) + 1);
    const isCovered =
      lines.includes(ENV_FILE) && !later.some((line) => line.startsWith("!"));
    if (isCovered) return null;
    const start = this.gitignore
      ? `${this.gitignore.replace(/\n*$/, "")}\n`
      : "";
    return `${start}${ENV_FILE}\n`;
  }

  /** The files outside `modules/` that change, for the plan. */
  rootChanges(): FileChange[] {
    const list: FileChange[] = [];
    const push = (
      path: string,
      before: string | null,
      after: string | null,
    ) => {
      if (after === null || before === after) return;
      const change = before === null ? CHANGE.create : CHANGE.update;
      list.push({ path, change, before: before ?? "", after });
    };
    push(COMPOSE_FILE, this.composeBefore, this.composeText);
    push(GITIGNORE_FILE, this.gitignore, this.newGitignore);
    for (const [path, text] of this.starters) push(path, null, text);
    return list;
  }

  /** Whether the person's own version would be lost, so they are asked about this file alone. */
  isTheirs({ path, change }: FileChange): boolean {
    if (change === CHANGE.edited) return true;
    return change === CHANGE.remove && this.keptEdits.includes(path);
  }

  get isEmpty(): boolean {
    const hasState = this.stateBefore === stateText(this.state);
    const count =
      this.changes.length +
      this.newVariables.length +
      this.changedVariables.length +
      this.rootChanges().length;
    return hasState && count === 0;
  }

  /** Refuses when a file is no longer what the plan was made from: another command, or the person, changed it meanwhile. */
  private async refuseIfChanged(): Promise<void> {
    const read = new Map<string, string | null>([
      [STATE_FILE, this.stateBefore],
      [ENV_FILE, this.envBefore],
      [COMPOSE_FILE, this.composeBefore],
      [GITIGNORE_FILE, this.gitignore],
    ]);
    for (const path of this.starters.keys()) read.set(path, null);
    for (const { path, change, before } of this.changes)
      read.set(path, change === CHANGE.create ? null : before);
    for (const [path, before] of read) {
      if ((await readProjectFile(this.root, path)) === before) continue;
      throw new Failure(
        `${path} changed while this was running. Nothing was written; run the command again.`,
      );
    }
  }

  /** New SQL of modules whose kept compose.yaml still runs another image: it could end a login that image uses. */
  sqlOfOldImages(kept: ReadonlySet<string>): string[] {
    return this.changes
      .filter(({ change }) => change === CHANGE.edited)
      .flatMap(({ path, before, after }) => {
        const [, name] = /^modules\/([^/]+)\/compose\.yaml$/.exec(path) ?? [];
        if (name === undefined || !kept.has(path)) return [];
        if (imageIn(before, name) === imageIn(after, name)) return [];
        return [`modules/${name}/${DATABASE_FILE}`];
      })
      .filter((path) =>
        this.changes.some(
          (each) => each.path === path && each.change !== CHANGE.create,
        ),
      );
  }

  /** `skipped` are the paths to leave alone. */
  async apply(skipped: ReadonlySet<string>): Promise<void> {
    const unlock = await lockProject(this.root, LOCK_FILE);
    try {
      await this.refuseIfChanged();
      await this.writeAll(skipped);
    } finally {
      await unlock();
    }
  }

  /** The person may have renamed the project in their file. */
  private rememberName(): void {
    const name = parseDocument(this.composeText ?? "").get("name");
    if (typeof name === "string" && PROJECT_NAME.test(name))
      this.state.projectName = name;
  }

  /** `.gitignore` before `.env`, so its secrets are never there to commit. Then `.env`, so a compose file is never there before what it needs. */
  private async writeAll(skipped: ReadonlySet<string>): Promise<void> {
    const env = this.envAfter;
    const roots = this.rootChanges();
    for (const { path, after } of roots) {
      if (path !== GITIGNORE_FILE) continue;
      await writeProjectFile(this.root, path, after, false);
    }
    if (this.newVariables.length || this.changedVariables.length) {
      await writeProjectFile(this.root, ENV_FILE, env, true);
    }
    const rest = roots.filter(({ path }) => path !== GITIGNORE_FILE);
    const all = [...this.changes, ...rest];
    for (const { path, offered } of this.changes) {
      // Left as it was, so the version turned down is offered again next time.
      if (!skipped.has(path)) continue;
      if (offered === undefined) delete this.state.files[path];
      else this.state.files[path] = offered;
    }
    for (const { path, change, after } of all) {
      if (skipped.has(path)) continue;
      if (change === CHANGE.remove) await removeProjectFile(this.root, path);
      else await writeProjectFile(this.root, path, after, false);
    }
    this.rememberName();
    await writeProjectFile(this.root, STATE_FILE, stateText(this.state), false);
  }
}
