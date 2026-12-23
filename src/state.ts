import { z } from "zod";
import { BUILT_IN, SCHEMA_VERSION } from "./constants.ts";
import { Failure } from "./failure.ts";
import { problemsOf, version } from "./manifest.ts";

const ownedPath = z
  .string()
  .regex(/^modules\/[a-z][a-z0-9-]*\/(compose\.yaml|database\.sql|Caddyfile)$/);
const plainName = z.string().regex(/^[a-z][a-z0-9-]*$/);

/** `files` holds the digest of what the tool last offered for each path: a file that differs from it holds the user's own edits. */
const stateSchema = z.object({
  schemaVersion: z.literal(SCHEMA_VERSION),
  gateway: z.boolean().default(false),
  modules: z.record(
    plainName,
    z.object({
      version,
      source: z.string().describe(`${BUILT_IN}, a URL or a folder`),
      digest: z.string(),
      services: z.array(plainName),
      variables: z.array(z.string()),
      routes: z.array(
        z.object({
          path: z.string().regex(/^(\/[a-z0-9_.-]+)+$/),
          stripPrefix: z.boolean(),
          upstream: z.string().regex(/^[a-z][a-z0-9-]*:\d+$/),
        }),
      ),
    }),
  ),
  files: z.record(ownedPath, z.string()),
  /** Which module each variable was made for. Kept when the module is removed, as its secrets and data are. */
  owners: z.record(z.string(), z.string()).default({}),
});

export type ProjectState = z.infer<typeof stateSchema>;
export type InstalledModule = ProjectState["modules"][string];
export type InstalledRoute = InstalledModule["routes"][number];

export const emptyState = (): ProjectState => ({
  schemaVersion: SCHEMA_VERSION,
  gateway: false,
  modules: {},
  files: {},
  owners: {},
});

export function parseState(text: string, path: string): ProjectState {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    throw new Failure(`${path} is not valid JSON`);
  }
  const parsed = stateSchema.safeParse(json);
  if (parsed.success) return parsed.data;
  throw new Failure(`${path} cannot be read:\n${problemsOf(parsed.error)}`);
}

export const stateText = (state: ProjectState) =>
  `${JSON.stringify(state, null, 2)}\n`;
