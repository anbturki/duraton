import { basename } from "node:path";
import { isSeq, parseDocument, YAMLSeq } from "yaml";
import {
  COMPOSE_FILE,
  DEFAULT_PORTS,
  ENV_FILE,
  GITIGNORE_FILE,
  LOCK_FILE,
  STATE_FILE,
} from "./constants.ts";
import { appendLines, type EnvLine, valuesIn } from "./env-file.ts";
import { Failure } from "./failure.ts";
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

export interface FileChange {
  readonly path: string;
  readonly change: Change;
  readonly before: string;
  readonly after: string;
  /** The digest of the version offered before this one. */
  readonly offered?: string;
}

/** Everything one command would do to a project, worked out before anything is written. */
export class Draft {
  readonly changes: FileChange[] = [];
  readonly newVariables: EnvLine[] = [];
  /** Names already in `.env`, whose values are used as they are. */
  readonly keptVariables: string[] = [];
  /** Changed by the user while the tool's own version stayed the same. */
  readonly keptEdits: string[] = [];

  private constructor(
    readonly root: string,
    readonly state: ProjectState,
    private readonly stateBefore: string | null,
    private readonly envBefore: string | null,
    private readonly env: Readonly<Record<string, string>>,
    private composeText: string | null,
    private readonly composeBefore: string | null,
    private readonly gitignore: string | null,
  ) {}

  static async open(root: string): Promise<Draft> {
    const [stateFile, envText, compose, gitignore] = await Promise.all(
      [STATE_FILE, ENV_FILE, COMPOSE_FILE, GITIGNORE_FILE].map((path) =>
        readProjectFile(root, path),
      ),
    );
    const state = stateFile ? parseState(stateFile, STATE_FILE) : emptyState();
    return new Draft(
      root,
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

  start(): void {
    if (this.isNew && this.composeBefore !== null) {
      throw new Failure(
        `There is already a ${COMPOSE_FILE} here that this tool did not write. Start in an empty folder.`,
      );
    }
    if (this.composeText === null) {
      const name = basename(this.root)
        .toLowerCase()
        .replace(/[^a-z0-9_-]+/g, "-")
        .replace(/^[^a-z0-9]+/, "");
      this.composeText = `# ${HEADER}\nname: ${JSON.stringify(name || "backend")}\n`;
      const files = Object.keys(this.state.files);
      for (const path of files) {
        if (path.endsWith(`/${COMPOSE_FILE}`)) this.include(path);
      }
    }
  }

  value(name: string): string | undefined {
    return (
      this.env[name] ??
      this.newVariables.find((each) => each.name === name)?.value
    );
  }

  /** Adds `name` to `.env` unless it is there. A shell variable of that name would take its place in every container, so it is refused. */
  variable(name: string, comment: string, make: () => string): void {
    const shell = process.env[name];
    if (shell !== undefined && shell !== this.env[name]) {
      throw new Failure(
        `${name} is set in your shell, and Docker Compose would use it in place of the one in ${ENV_FILE}. Run "unset ${name}" and try again.`,
      );
    }
    if (this.env[name] !== undefined) {
      if (!this.keptVariables.includes(name)) this.keptVariables.push(name);
      return;
    }
    if (this.newVariables.some((each) => each.name === name)) return;
    this.newVariables.push({ name, comment, value: make() });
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
    this.include("modules/core/compose.yaml");
  }

  async writeGateway(): Promise<void> {
    if (!this.state.gateway) return;
    const routes = Object.values(this.state.modules).flatMap(
      (each) => each.routes,
    );
    await this.write(gatewayFiles(routes));
    this.include("modules/gateway/compose.yaml");
  }

  include(path: string): void {
    this.editIncludes((items) => {
      if (!items.includes(path)) items.push(path);
      return items;
    });
  }

  exclude(path: string): void {
    this.editIncludes((items) => items.filter((each) => each !== path));
  }

  /** Changes the list in the user's own file and leaves its comments and the rest as they are. */
  private editIncludes(edit: (paths: string[]) => string[]): void {
    const document = parseDocument(this.composeText ?? "");
    if (document.errors.length) {
      throw new Failure(
        `${COMPOSE_FILE} is not valid YAML: ${document.errors[0]?.message}`,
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

  /** The host ports of the project, by the variable that sets each. */
  usedPorts(): Map<string, string> {
    const used = new Map<string, string>();
    const all = { ...this.env };
    for (const { name, value } of this.newVariables) all[name] = value;
    for (const [name, value] of Object.entries(all)) {
      if (name.endsWith("_PORT")) used.set(value, name);
    }
    const standard = [
      ["POSTGRES_PORT", DEFAULT_PORTS.postgres],
      ["GATEWAY_PORT", DEFAULT_PORTS.gateway],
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
    return list;
  }

  get isEmpty(): boolean {
    const hasState = this.stateBefore === stateText(this.state);
    const count =
      this.changes.length +
      this.newVariables.length +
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
    for (const { path, change, before } of this.changes)
      read.set(path, change === CHANGE.create ? null : before);
    for (const [path, before] of read) {
      if ((await readProjectFile(this.root, path)) === before) continue;
      throw new Failure(
        `${path} changed while this was running. Nothing was written; run the command again.`,
      );
    }
  }

  async apply(skipped: ReadonlySet<string>): Promise<void> {
    const unlock = await lockProject(this.root, LOCK_FILE);
    try {
      await this.refuseIfChanged();
      await this.writeAll(skipped);
    } finally {
      await unlock();
    }
  }

  /** `.env` first: a compose file must never be there before the secrets it needs. */
  private async writeAll(skipped: ReadonlySet<string>): Promise<void> {
    if (this.newVariables.length) {
      const text = appendLines(this.envBefore ?? "", this.newVariables);
      await writeProjectFile(this.root, ENV_FILE, text, true);
    }
    const all = [...this.changes, ...this.rootChanges()];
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
    await writeProjectFile(this.root, STATE_FILE, stateText(this.state), false);
  }
}
