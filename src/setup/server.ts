import { readFile } from "node:fs/promises";
import {
  createServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from "node:http";
import { z } from "zod";
import { Failure, visible } from "../failure.ts";
import { Starter } from "./docker.ts";
import { type SetupProject, Unasked } from "./project.ts";
import {
  CALLS,
  type Call,
  type Problem,
  type ProjectView,
} from "./protocol.ts";
import { Session } from "./session.ts";

const HOST = "127.0.0.1";
const MAX_BODY_BYTES = 64 * 1024;
const IDLE_MS = 15 * 60_000;
const MAX_NAMES = 100;

const HEADERS = {
  "cache-control": "no-store",
  "content-security-policy":
    "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  "cross-origin-opener-policy": "same-origin",
  "cross-origin-resource-policy": "same-origin",
  "referrer-policy": "no-referrer",
  "x-content-type-options": "nosniff",
} as const;

const PAGE_FILES: Readonly<Record<string, { file: string; type: string }>> = {
  "/": { file: "index.html", type: "text/html; charset=utf-8" },
  "/page.js": { file: "page.js", type: "text/javascript; charset=utf-8" },
  "/page.css": { file: "page.css", type: "text/css; charset=utf-8" },
};

const nothingSchema = z.strictObject({});
const tokenSchema = z.strictObject({ token: z.string().max(100) });
const choiceSchema = z.strictObject({
  modules: z.array(z.string().max(30)).max(MAX_NAMES),
  gateway: z.boolean(),
  settings: z
    .record(z.string().max(64), z.string().max(2_000))
    .refine((all) => Object.keys(all).length <= MAX_NAMES)
    .optional(),
  isUnchecked: z.boolean().optional(),
});
const answerSchema = z.strictObject({
  plan: z.string().max(100),
  replace: z.array(z.string().max(300)).max(MAX_NAMES),
});

/** An answer other than 200, with words the page may show. */
class Refusal extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

/** Without its message, which could quote a file of the project. */
function placeOf(error: unknown): string {
  if (!(error instanceof Error)) return "Something went wrong.";
  const frames = error.stack
    ?.replace(error.message, "")
    .split("\n")
    .filter((line) => /^\s+at /.test(line));
  return visible(
    [`Something went wrong: ${error.name}`, ...(frames ?? [])].join("\n"),
  );
}

const isCall = (path: string): path is Call =>
  Object.values<string>(CALLS).includes(path);

async function bodyOf<Schema extends z.ZodType>(
  request: IncomingMessage,
  schema: Schema,
): Promise<z.infer<Schema>> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > MAX_BODY_BYTES) throw new Refusal(413, "Too large");
    chunks.push(chunk);
  }
  try {
    return schema.parse(JSON.parse(Buffer.concat(chunks).toString("utf8")));
  } catch {
    throw new Refusal(400, "Not understood");
  }
}

export interface SetupServer {
  /** The address that opens the page once. */
  readonly address: string;
  /** When the page has used the address, or the server closes before that. */
  readonly opened: Promise<void>;
  readonly closed: Promise<void>;
}

export interface SetupOptions {
  readonly project: SetupProject;
  readonly chosen: readonly string[];
  /** Tells the person in the terminal. */
  readonly tell: (text: string) => void;
}

export async function serveSetup({
  project,
  chosen,
  tell,
}: SetupOptions): Promise<SetupServer> {
  const session = new Session();
  const starter = new Starter(project);
  let origin = "";
  let isWriting = false;
  let markOpened = () => {};
  const opened = new Promise<void>((done) => {
    markOpened = done;
  });

  async function answer(call: Call, request: IncomingMessage): Promise<object> {
    if (call === CALLS.session) {
      const { token } = await bodyOf(request, tokenSchema);
      const wasTraded = session.isTraded;
      const key = session.trade(token);
      if (key !== null) {
        markOpened();
        return { key };
      }
      if (wasTraded) {
        tell(
          "The address was used again and refused: it works once. If you do not have the page open, press Ctrl+C.",
        );
      }
      throw new Refusal(
        403,
        "This address works once. Go back to the tab that opened first, or run the command again.",
      );
    }
    if (!session.isOpen(request)) {
      throw new Refusal(401, "Run the command again to open this page.");
    }
    switch (call) {
      case CALLS.project: {
        await bodyOf(request, nothingSchema);
        const view: ProjectView = {
          ...(await project.view()),
          start: starter.state,
        };
        return view;
      }
      case CALLS.settings:
        return project.settings(await bodyOf(request, choiceSchema));
      case CALLS.plan: {
        const choice = await bodyOf(request, choiceSchema);
        refuseWhileBusy();
        return project.plan(choice);
      }
      case CALLS.write: {
        const yes = await bodyOf(request, answerSchema);
        refuseWhileBusy();
        isWriting = true;
        try {
          await project.write(yes);
        } finally {
          isWriting = false;
        }
        tell(`Written to ${visible(project.root)}`);
        return {};
      }
      case CALLS.start:
        await bodyOf(request, nothingSchema);
        refuseWhileBusy();
        starter.start();
        return {};
      case CALLS.progress:
        await bodyOf(request, nothingSchema);
        return starter.progress();
      case CALLS.finish:
        await bodyOf(request, nothingSchema);
        refuseWhileBusy();
        return {};
    }
  }

  function refuseWhileBusy() {
    if (isWriting) throw new Failure("The files are being written. Try again.");
    if (starter.state === "running") {
      throw new Failure("Docker is starting. Wait until it is done.");
    }
  }

  async function handle(request: IncomingMessage, response: ServerResponse) {
    const send = (status: number, type: string, body: string | Buffer) => {
      response.writeHead(status, { ...HEADERS, "content-type": type });
      response.end(body);
    };
    const sendJson = (status: number, body: object) =>
      send(status, "application/json", JSON.stringify(body));

    try {
      // A page of another site can point its own name at this machine, so only our exact address is served.
      if (request.headers.host !== new URL(origin).host) {
        throw new Refusal(421, "Wrong address");
      }
      if (!URL.canParse(request.url ?? "/", origin)) {
        throw new Refusal(400, "Not understood");
      }
      const { pathname } = new URL(request.url ?? "/", origin);
      if (request.method === "GET") {
        const page = Object.hasOwn(PAGE_FILES, pathname)
          ? PAGE_FILES[pathname]
          : undefined;
        if (page === undefined) throw new Refusal(404, "Not found");
        const url = new URL(`./setup/${page.file}`, import.meta.url);
        send(200, page.type, await readFile(url));
        return;
      }
      if (request.method !== "POST") throw new Refusal(405, "Not allowed");
      if (!isCall(pathname)) throw new Refusal(404, "Not found");
      const isOwn =
        request.headers.origin === origin &&
        request.headers["content-type"] === "application/json";
      if (!isOwn) throw new Refusal(403, "Only this page may ask");
      const body = await answer(pathname, request);
      if (pathname !== CALLS.session && server.listening) idle.refresh();
      if (pathname === CALLS.finish) response.on("finish", close);
      sendJson(200, body);
    } catch (error) {
      if (error instanceof Refusal) {
        const problem: Problem = { problem: error.message };
        sendJson(error.status, problem);
        return;
      }
      if (error instanceof Failure) {
        const problem: Problem = {
          problem: visible(error.message),
          canSkip: error instanceof Unasked,
        };
        sendJson(409, problem);
        return;
      }
      tell(placeOf(error));
      const problem: Problem = {
        problem: "Something went wrong. The terminal says more.",
      };
      sendJson(500, problem);
    }
  }

  const server: Server = createServer((request, response) => {
    void handle(request, response);
  });
  let markClosed = () => {};
  const closed = new Promise<void>((done) => {
    markClosed = done;
  });
  const close = () => {
    markOpened();
    clearTimeout(idle);
    server.close();
    server.closeAllConnections();
    markClosed();
  };
  const idle = setTimeout(() => {
    if (isWriting || starter.state === "running") {
      idle.refresh();
      return;
    }
    tell("The page was not used for 15 minutes, so it was closed.");
    close();
  }, IDLE_MS);

  await new Promise<void>((done, failed) => {
    server.once("error", failed);
    server.listen(0, HOST, done);
  });
  const bound = server.address();
  if (bound === null || typeof bound === "string") {
    throw new Failure("No local port could be opened");
  }
  origin = `http://${HOST}:${bound.port}`;
  const query = chosen.length ? `?modules=${chosen.join(",")}` : "";
  return { address: `${origin}/${query}#${session.token}`, opened, closed };
}
