import { spawn } from "node:child_process";
import { readdir, realpath } from "node:fs/promises";
import { dirname, join } from "node:path";
import { z } from "zod";
import { COMPOSE_FILE } from "../constants.ts";
import { Failure, visible } from "../failure.ts";
import type { SetupProject } from "./project.ts";
import type {
  ProgressView,
  ServiceState,
  ServiceView,
  StartState,
} from "./protocol.ts";

const KEPT_OUTPUT = 8_000;
/** In the order Compose looks for them. */
const OVERRIDE_FILES = [
  "compose.override.yml",
  "compose.override.yaml",
  "docker-compose.override.yml",
  "docker-compose.override.yaml",
];

interface Ran {
  readonly code: number | null;
  readonly out: string;
  readonly errors: string;
  readonly isMissing: boolean;
}

const containerSchema = z.object({
  Service: z.string(),
  State: z.string(),
  Health: z.string().default(""),
  ExitCode: z.number().default(0),
});
type Container = z.infer<typeof containerSchema>;

function docker(folder: string, args: readonly string[]): Promise<Ran> {
  return new Promise((done) => {
    const child = spawn("docker", ["compose", ...args], {
      cwd: folder,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let out = "";
    let errors = "";
    child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
      out += chunk;
    });
    child.stderr.setEncoding("utf8").on("data", (chunk: string) => {
      errors = (errors + chunk).slice(-KEPT_OUTPUT);
    });
    child.on("error", () => done({ code: null, out, errors, isMissing: true }));
    child.on("close", (code) => done({ code, out, errors, isMissing: false }));
  });
}

const projectSchema = z.object({ Name: z.string(), ConfigFiles: z.string() });

function jsonIn<Schema extends z.ZodType>(
  schema: Schema,
  text: string,
): z.infer<Schema> | null {
  try {
    return schema.parse(JSON.parse(text));
  } catch {
    return null;
  }
}

/** Named, so that Compose never takes the files of a folder above or of `COMPOSE_FILE`. */
async function composeArguments(folder: string): Promise<string[]> {
  const names = await readdir(folder);
  const override = OVERRIDE_FILES.find((name) => names.includes(name));
  return [
    "--project-directory",
    folder,
    "--file",
    join(folder, COMPOSE_FILE),
    ...(override ? ["--file", join(folder, override)] : []),
  ];
}

function stateOf({ State, Health, ExitCode }: Container): ServiceState {
  if (State === "exited") return ExitCode === 0 ? "done" : "failed";
  if (State === "dead" || Health === "unhealthy") return "failed";
  if (State !== "running") return "waiting";
  return Health === "" || Health === "healthy" ? "ready" : "starting";
}

/** Compose prints one object on each line, and older versions one list. */
function containersIn(text: string): Container[] {
  const lines = text.trim().startsWith("[") ? [text] : text.split("\n");
  return lines
    .filter((line) => line.trim() !== "")
    .flatMap((line) => {
      const json: unknown = JSON.parse(line);
      return z.array(containerSchema).parse([json].flat());
    });
}

/** Starts the project the way the person would in a terminal, and says how it goes. */
export class Starter {
  state: StartState = "idle";
  private problem: string | null = null;
  /** Until this is known, containers under our name may be those of another folder. */
  private isNameOurs = false;

  constructor(private readonly project: SetupProject) {}

  start(): void {
    if (this.state === "running") return;
    this.state = "running";
    this.problem = null;
    this.isNameOurs = false;
    this.up()
      .then(() => {
        this.state = "ready";
      })
      .catch((error: unknown) => {
        this.problem =
          error instanceof Failure
            ? visible(error.message)
            : "Docker could not be started.";
        this.state = "failed";
      });
  }

  private async compose(args: readonly string[]): Promise<string> {
    const { root } = this.project;
    const ran = await docker(root, [
      ...(await composeArguments(root)),
      ...args,
    ]);
    if (ran.code === 0) return ran.out;
    throw await this.failureOf(ran);
  }

  private async up(): Promise<void> {
    await this.refuseTakenName();
    this.isNameOurs = true;
    await this.compose(["up", "-d", "--wait", "--remove-orphans"]);
  }

  /** Two folders can still have one name, when one is a copy of the other. Starting this one would replace the containers of that one. */
  private async refuseTakenName(): Promise<void> {
    const config = await this.compose(["config", "--format", "json"]);
    const list = await this.compose(["ls", "--all", "--format", "json"]);
    const own = jsonIn(z.object({ name: z.string() }), config);
    const projects = jsonIn(z.array(projectSchema), list);
    if (own === null || projects === null) {
      throw new Failure(
        "Docker Compose did not say which projects it has. Update Docker, then try again.",
      );
    }
    const files = projects
      .filter(({ Name }) => Name === own.name)
      .flatMap(({ ConfigFiles }) => ConfigFiles.split(","));
    for (const file of files) {
      const place = dirname(file);
      const real = await realpath(place).catch(() => place);
      if (real === this.project.root) continue;
      throw new Failure(
        `Docker already has a project named ${own.name}, from ${place}. Give this one another name on the "name:" line of ${COMPOSE_FILE}, then try again.`,
      );
    }
  }

  /** Never in the words of Compose, which can quote a value of `.env`. */
  private async failureOf({ errors, isMissing }: Ran): Promise<Failure> {
    if (isMissing) {
      return new Failure("Docker was not found. Install it, then try again.");
    }
    if (/docker daemon|docker API/i.test(errors)) {
      return new Failure("Docker is not running. Start it, then try again.");
    }
    const taken =
      /(?:Bind for|listen tcp4?) [\d.]+:(\d{1,5})\b/.exec(errors)?.[1] ?? null;
    if (taken !== null) {
      const variable = (await this.project.ports()).get(taken);
      const other = variable ? `, or set another ${variable} in .env` : "";
      return new Failure(
        `Port ${taken} is used by another program. Stop it${other}, then try again.`,
      );
    }
    return new Failure(
      "Docker Compose stopped with an error. To read it, run this in the project's folder: docker compose up -d --wait",
    );
  }

  async progress(): Promise<ProgressView> {
    const { state, problem } = this;
    const services = this.isNameOurs ? await this.services() : [];
    return { state, problem, services };
  }

  private async services(): Promise<ServiceView[]> {
    const { root } = this.project;
    const ran = await docker(root, [
      ...(await composeArguments(root)),
      ...["ps", "--all", "--format", "json"],
    ]);
    if (ran.code !== 0) return [];
    return containersIn(ran.out)
      .map((each) => ({ name: visible(each.Service), state: stateOf(each) }))
      .sort((a, b) => a.name.localeCompare(b.name));
  }
}
