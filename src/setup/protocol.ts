/** What the page and the local server say to each other. */

export const CALLS = {
  session: "/session",
  project: "/project",
  plan: "/plan",
  write: "/write",
  start: "/start",
  progress: "/progress",
  finish: "/finish",
} as const;
export type Call = (typeof CALLS)[keyof typeof CALLS];

export const SERVICE_STATES = [
  "waiting",
  "starting",
  "ready",
  "done",
  "failed",
] as const;
export type ServiceState = (typeof SERVICE_STATES)[number];

export const START_STATES = ["idle", "running", "ready", "failed"] as const;
export type StartState = (typeof START_STATES)[number];

export interface ModuleView {
  readonly name: string;
  readonly ability: string;
  readonly sentence: string;
  readonly docs: string;
  readonly version: string;
  /** The version in the project, or null. */
  readonly installed: string | null;
  readonly hasRoute: boolean;
  readonly address: string | null;
  readonly install: string | null;
}

export interface ProjectView {
  readonly folder: string;
  readonly modules: readonly ModuleView[];
  /** In the project, and not from this package: left as they are. */
  readonly others: readonly string[];
  readonly hasGateway: boolean;
  readonly gatewayAddress: string | null;
  readonly start: StartState;
}

export interface Choice {
  readonly modules: readonly string[];
  readonly gateway: boolean;
}

export interface PlannedFile {
  readonly path: string;
  readonly change: "create" | "update" | "edited" | "remove";
  /** Its content when it is new, or else the difference. */
  readonly lines: readonly string[];
  /** The person changed this file, so they say what happens to it. */
  readonly isTheirs: boolean;
}

export interface PlanView {
  /** Null when there is nothing to change. */
  readonly id: string | null;
  readonly files: readonly PlannedFile[];
  readonly newNames: readonly string[];
  readonly keptNames: readonly string[];
  readonly removed: readonly string[];
  /** What to know before a yes, beside the files. */
  readonly notices: readonly string[];
}

export interface Answer {
  readonly plan: string;
  /** Their files that may be replaced or deleted. The others stay. */
  readonly replace: readonly string[];
}

export interface ServiceView {
  readonly name: string;
  readonly state: ServiceState;
}

export interface ProgressView {
  readonly state: StartState;
  readonly services: readonly ServiceView[];
  readonly problem: string | null;
}

export interface Problem {
  readonly problem: string;
}
