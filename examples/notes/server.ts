import { connect, defineWorkflow } from "durarun";
import { createClient } from "durarun/client";
import { jwtVerify, SignJWT } from "jose";
import { Pool } from "pg";
import { createStorageClient, StorageApiError } from "pgbucket";
import { createAdminClient, SearchError } from "rowseek";
import { APP_PORT, BUCKET, env, GATEWAY_URL, INDEX, WORKFLOW } from "./config";

const CONFLICT = 409;
const secretKey = env("SECRET_KEY");
const tokenSecret = new TextEncoder().encode(env("JWT_SECRET"));
const engine = {
  url: `${GATEWAY_URL}/workflows/v1`,
  apiKey: env("DURARUN_API_KEY"),
};
const pool = new Pool({
  host: "127.0.0.1",
  port: Number(process.env.POSTGRES_PORT ?? 3831),
  database: "app",
  user: "app",
  password: env("APP_DB_PASSWORD"),
});

async function prepareBucket() {
  const storage = createStorageClient({ url: GATEWAY_URL, apiKey: secretKey });
  try {
    await storage.createBucket(BUCKET);
  } catch (error) {
    if (error instanceof StorageApiError && error.status === CONFLICT) return;
    throw error;
  }
  for (const operation of ["insert", "select"]) {
    const answer = await fetch(
      `${GATEWAY_URL}/storage/v1/bucket/${BUCKET}/policy`,
      {
        method: "POST",
        headers: { apikey: secretKey, "content-type": "application/json" },
        body: JSON.stringify({ template: "owner_folder", operation }),
      },
    );
    if (!answer.ok) throw new Error(`the ${operation} rule: ${answer.status}`);
  }
}

async function prepareIndex() {
  const search = createAdminClient({
    url: `${GATEWAY_URL}/search`,
    adminKey: secretKey,
  });
  try {
    await search.indexes.create({
      name: INDEX,
      language: "english",
      source: { table: "notes" },
      fields: [{ column: "title", weight: "A" }, { column: "body" }],
    });
  } catch (error) {
    if (error instanceof SearchError && error.status === CONFLICT) return;
    throw error;
  }
}

const countWords = defineWorkflow<{ noteId: string }, number>({
  name: WORKFLOW.name,
  triggers: [{ event: "note/count" }],
  handler: async ({ event, step }) => {
    const words = await step.run("count", async () => {
      const { rows } = await pool.query<{ body: string }>(
        "select body from notes where id = $1",
        [event.data.noteId],
      );
      return (rows[0]?.body ?? "").split(/\s+/).filter(Boolean).length;
    });
    await step.run("save", async () => {
      await pool.query("update notes set words = $1 where id = $2", [
        words,
        event.data.noteId,
      ]);
      return true;
    });
    return words;
  },
});

/** Runs one query as the signed-in user, so row level security decides. */
async function asUser(userId: string, text: string, values: string[]) {
  const client = await pool.connect();
  try {
    await client.query("begin");
    await client.query("set local role authenticated");
    await client.query("select set_config('request.jwt.claims', $1, true)", [
      JSON.stringify({ sub: userId, role: "authenticated" }),
    ]);
    const { rows } = await client.query<{ id: string }>(text, values);
    await client.query("commit");
    return rows[0];
  } catch (error) {
    await client.query("rollback");
    throw error;
  } finally {
    client.release();
  }
}

async function userOf(request: Request): Promise<string | null> {
  const token = request.headers.get("authorization")?.replace(/^Bearer /, "");
  if (!token) return null;
  try {
    const { payload } = await jwtVerify(token, tokenSecret, {
      algorithms: ["HS256"],
    });
    return payload.sub ?? null;
  } catch {
    return null;
  }
}

/** The named fields of a JSON body, `null` unless each is text. */
async function textsIn<Name extends string>(
  request: Request,
  names: readonly Name[],
): Promise<Record<Name, string> | null> {
  const body: unknown = await request.json().catch(() => null);
  if (typeof body !== "object" || body === null) return null;
  const fields = body as Partial<Record<Name, unknown>>;
  const isWhole = names.every((name) => typeof fields[name] === "string");
  return isWhole ? (fields as Record<Name, string>) : null;
}

const refused = (status: number) => new Response(null, { status });

await prepareBucket();
await prepareIndex();
const worker = connect({
  ...engine,
  app: WORKFLOW.app,
  workflows: [countWords],
});
const workflows = createClient(engine);

const server = Bun.serve({
  hostname: "127.0.0.1",
  port: APP_PORT,
  routes: {
    // A real app checks a password or a passkey here. This one believes the name.
    "/sign-in": {
      POST: async (request) => {
        const body = await textsIn(request, ["name"]);
        if (body === null) return refused(400);
        const token = await new SignJWT({ role: "authenticated" })
          .setProtectedHeader({ alg: "HS256" })
          .setSubject(body.name)
          .setIssuedAt()
          .setExpirationTime("1h")
          .sign(tokenSecret);
        return Response.json({ token });
      },
    },
    "/notes": {
      POST: async (request) => {
        const user = await userOf(request);
        if (user === null) return refused(401);
        const body = await textsIn(request, ["title", "body"]);
        if (body === null) return refused(400);
        const note = await asUser(
          user,
          "insert into notes (owner_id, title, body) values ($1, $2, $3) returning id",
          [user, body.title, body.body],
        );
        return Response.json({ id: note?.id }, { status: 201 });
      },
    },
    "/notes/:id/count": {
      POST: async (request) => {
        const user = await userOf(request);
        if (user === null) return refused(401);
        const note = await asUser(user, "select id from notes where id = $1", [
          request.params.id,
        ]);
        if (note === undefined) return refused(404);
        const { runId } = await workflows.events.send({
          name: "note/count",
          data: { noteId: note.id },
        });
        return Response.json({ runId }, { status: 202 });
      },
    },
  },
});
process.stdout.write(`The app is at ${server.url}\n`);

for (const signal of ["SIGINT", "SIGTERM"]) {
  process.once(signal, async () => {
    await server.stop();
    await worker.close();
    await pool.end();
    process.exit();
  });
}
