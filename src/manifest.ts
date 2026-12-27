import { z } from "zod";
import {
  CHECK_KIND,
  DATABASE_EXTENSIONS,
  DATABASE_PLACE,
  DATABASE_ROLES,
  HEALTH_PROBE,
  MODULE_KINDS,
  RESERVED_NAMES,
  SCHEMA_VERSION,
  SECRET_ENCODINGS,
  SETTING_KIND,
  SHARED_VALUES,
  TOKEN_VALUES,
  URL_PROTOCOLS,
} from "./constants.ts";

export const TEMPORARY_FOLDER = "/tmp";
const REFERENCE = /\$\{([A-Z][A-Z0-9_]*)\}/g;

const described = (schema: z.ZodString, text: string) => schema.describe(text);

/** Visible letters only: a control or direction character could hide part of what is shown before a yes. */
const text = (maximum: number) =>
  z
    .string()
    .min(1)
    .max(maximum)
    .regex(/^[^\p{C}\p{Zl}\p{Zp}]+$/u);
const name = z
  .string()
  .regex(/^[a-z][a-z0-9]*(-[a-z0-9]+)*$/)
  .max(30);
export const version = z
  .string()
  .regex(/^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/)
  .max(64);
const link = z
  .string()
  .regex(/^https:\/\/[A-Za-z0-9.-]+(\/[A-Za-z0-9_.~/#-]*)?$/)
  .max(300);
const variable = z
  .string()
  .regex(/^[A-Z][A-Z0-9_]*$/)
  .max(64);
const port = z.int().min(1).max(65_535);
/** Absolute, with no empty, `.` or `..` part. */
const absolutePath = z
  .string()
  .regex(/^(\/(?!\.{1,2}(\/|$))[A-Za-z0-9_.-]+)+$/)
  .max(200);
/** Lower case only: the gateway matches paths without regard to case. */
const routePath = z
  .string()
  .regex(/^(\/(?!\.{1,2}(\/|$))[a-z0-9_.-]+)+$/)
  .max(200);
const argument = z
  .string()
  .regex(/^[A-Za-z0-9_./:=@,+-]+$/)
  .max(200);
/** Printable ASCII. `$` only as `${NAME}`; no quote or backtick. */
const value = z
  .string()
  .regex(/^([ !#%&()*+,\-./0-9:;<=>?@A-Z[\]^_a-z{|}~]|\$\{[A-Z][A-Z0-9_]*\})*$/)
  .max(500);
const MAX_VARIABLES = 60;
const environment = z
  .record(variable, value)
  .refine((all) => Object.keys(all).length <= MAX_VARIABLES, {
    error: `has more than ${MAX_VARIABLES} names`,
  });

const image = z.strictObject({
  repository: described(
    z
      .string()
      .regex(/^[a-z0-9.-]+\.[a-z]+(\/[a-z0-9]+([._-]+[a-z0-9]+)*)+$/)
      .max(200),
    "With its registry, such as ghcr.io/owner/name",
  ),
  tag: z
    .string()
    .regex(/^[A-Za-z0-9_][A-Za-z0-9_.-]*$/)
    .max(128),
  digest: described(
    z.string().regex(/^sha256:[0-9a-f]{64}$/),
    "The digest the tag had when the manifest was written; this is what runs",
  ),
});

const command = z.array(argument).min(1).max(20);

const health = z.discriminatedUnion("probe", [
  z.strictObject({ probe: z.literal(HEALTH_PROBE.image), path: absolutePath }),
  z.strictObject({
    probe: z.literal(HEALTH_PROBE.command),
    path: absolutePath,
    command,
  }),
  z.strictObject({ probe: z.literal(HEALTH_PROBE.bun), path: absolutePath }),
  z.strictObject({ probe: z.literal(HEALTH_PROBE.wget), path: absolutePath }),
]);

const limits = z
  .strictObject({
    memoryMb: z.int().min(32).max(16_384).optional(),
    cpus: z.number().min(0.1).max(16).optional(),
    processes: z.int().min(16).max(4096).optional(),
  })
  .refine((all) => Object.values(all).some((each) => each !== undefined), {
    error: "sets no limit",
  })
  .meta({ minProperties: 1 })
  .describe("The most a container may use, so it cannot slow down the others");

const readOnly = z
  .strictObject({ tmpMb: z.int().min(1).max(1024) })
  .describe(
    "Makes the container's files read-only, but for its volumes and /tmp, which is kept in memory and has this size. Less than limits.memoryMb, and no volume may be at /tmp",
  );

const containerFields = {
  image,
  command: command.optional().describe("Arguments for the image's entrypoint"),
  port: z
    .strictObject({ container: port, host: port })
    .describe("host is the default on 127.0.0.1"),
  health,
  env: environment.describe(
    `A value may hold \${NAME}, where NAME is in uses or is the module's own`,
  ),
  volumes: z
    .array(z.strictObject({ name, path: absolutePath }))
    .max(10)
    .default([]),
  limits: limits.optional(),
  readOnly: readOnly.optional(),
  stopSeconds: z
    .int()
    .min(1)
    .max(120)
    .optional()
    .describe(
      "How long a stop waits before the container is ended. 10 if left out",
    ),
};

const keySet = z
  .strictObject({
    omit: z
      .array(variable)
      .max(10)
      .describe("Names in env to leave out, such as the one for JWT_SECRET"),
    env: environment.describe(
      `Set in their place. A value may also hold ${TOKEN_VALUES.map((each) => `\${${each}}`).join(", ")}`,
    ),
  })
  .describe(
    "How env changes when the project has a sign-in module, so that this one checks its tokens against its public keys. For modules of this package",
  );

/** What a person writes themselves: code the module runs. */
const folder = z
  .strictObject({
    name: name.describe("At the project's root"),
    path: absolutePath.describe("Where the container reads it"),
    starter: z.strictObject({
      file: z
        .string()
        .regex(/^[a-z0-9-]+\.[a-z]+$/)
        .max(60),
      lines: z
        .array(
          z
            .string()
            .regex(/^[ -~]*$/)
            .max(200),
        )
        .min(1)
        .max(80)
        .describe("Written once, when the file is not there"),
    }),
    reads: z
      .strictObject({
        variable,
        settings: z.array(variable).min(1).max(10),
        change: text(200),
      })
      .optional()
      .describe(
        "Settings that do nothing until the first file reads this variable. They are refused while a person's own file does not, with what to change in it",
      ),
  })
  .describe(
    "A folder of the project that the container may read. It is the person's: nothing in it is replaced or removed. For modules of this package",
  );

const whenAdded = z
  .record(name, z.strictObject({ env: environment }))
  .refine((all) => Object.keys(all).length <= MAX_VARIABLES, {
    error: `has more than ${MAX_VARIABLES} modules`,
  })
  .describe(
    "More env for each other module that is in the project, by its name. A value may hold the names of that module and the shared ones. For modules of this package",
  );

const service = z.strictObject({
  ...containerFields,
  keySet: keySet.optional(),
  folder: folder.optional(),
  whenAdded: whenAdded.optional(),
  callsThisMachine: z
    .boolean()
    .optional()
    .describe(
      "A person may point it at a server on their own machine, as host.docker.internal, which Docker on Linux knows only when told",
    ),
});
const companion = z.strictObject({ name, ...containerFields });

const postgres = z.strictObject({
  minimumVersion: z.int().min(14).max(99),
  database: z
    .enum(DATABASE_PLACE)
    .describe("app: the project's database. own: one named after the module"),
  login: z
    .strictObject({
      schema: z
        .string()
        .regex(/^[a-z_][a-z0-9_]*$/)
        .max(63)
        .optional()
        .describe("A schema made for this login in the app database"),
      actAs: z.array(z.enum(DATABASE_ROLES)).max(DATABASE_ROLES.length),
    })
    .optional()
    .describe(
      "Makes a login named after the module; its password is <NAME>_DB_PASSWORD",
    ),
  appLogin: z
    .strictObject({
      actAs: z.array(z.enum(DATABASE_ROLES)).min(1).max(DATABASE_ROLES.length),
    })
    .optional()
    .describe(
      "Makes a second login, <name>_app, to the app database, which only acts as these roles; its password is <NAME>_APP_DB_PASSWORD",
    ),
  extensions: z.array(z.enum(DATABASE_EXTENSIONS)).default([]),
  logicalReplication: z.boolean().default(false),
});

const setup = z.strictObject({
  command,
  env: z.array(variable).describe("Names from service.env the step is given"),
  adminUrlVariable: variable
    .optional()
    .describe(
      "Gives the step a superuser URL of the app database in this variable",
    ),
});

const secret = z.strictObject({
  name: variable,
  description: text(200),
  prefix: z
    .string()
    .regex(/^[A-Za-z0-9_-]*$/)
    .max(20)
    .default(""),
  bytes: z.int().min(10).max(64).default(32).describe("How many random bytes"),
  encoding: z
    .enum(SECRET_ENCODINGS)
    .default("hex")
    .describe("How the bytes are written. base64url has no padding"),
  mayGive: z
    .boolean()
    .default(false)
    .describe("A person may give their own in place of the random one"),
});

const settingValue = z
  .string()
  .regex(/^[A-Za-z0-9_./:=@,+*-]*$/)
  .max(200);

const accepts = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal(SETTING_KIND.text) }),
  z.strictObject({
    kind: z.literal(SETTING_KIND.choice),
    options: z.array(settingValue.min(1)).min(2).max(60),
  }),
  z.strictObject({
    kind: z.literal(SETTING_KIND.number),
    minimum: z.int(),
    maximum: z.int(),
  }),
  z.strictObject({
    kind: z.literal(SETTING_KIND.url),
    protocols: z.array(z.enum(URL_PROTOCOLS)).min(1),
  }),
  z
    .strictObject({ kind: z.literal(SETTING_KIND.urls) })
    .describe("http or https addresses, split by commas"),
]);

const setting = z.strictObject({
  name: variable,
  description: text(200),
  default: z
    .string()
    .regex(/^([A-Za-z0-9_./:=@,+*-]|\$\{[A-Z][A-Z0-9_]*\})*$/)
    .max(200)
    .describe(
      `May hold \${NAME} for a port of the module, so that an address follows it`,
    ),
  accepts: accepts
    .default({ kind: SETTING_KIND.text })
    .describe("What it may hold, beside its default. Any text if left out"),
  secret: z
    .boolean()
    .default(false)
    .describe("Never shown, and never taken from the command line itself"),
  required: text(200)
    .optional()
    .describe(
      "What does not work until a person sets it. Said at the end of a setup for as long as it holds its default",
    ),
  more: z
    .boolean()
    .default(false)
    .describe(
      "Not in .env until a person sets it, and under More settings on the page",
    ),
  with: variable
    .optional()
    .describe("Another setting of the module that must be set as well"),
  alongside: z
    .record(variable, settingValue)
    .optional()
    .describe(
      "Other settings of the module that change to these values when a person sets this one, unless they were changed before",
    ),
  replaces: z
    .array(settingValue)
    .max(5)
    .default([])
    .describe(
      "Earlier defaults that still work but should go. A project that has one is told, and its value stays",
    ),
});

const checkedValue = value.describe(
  `A value, or \${NAME} for one of the module's own`,
);
const check = z
  .discriminatedUnion("kind", [
    z.strictObject({
      kind: z.literal(CHECK_KIND.modelKey),
      provider: checkedValue.describe("anthropic, openai or compatible"),
      key: checkedValue,
      url: checkedValue.describe("For compatible"),
      model: checkedValue,
    }),
    z.strictObject({
      kind: z.literal(CHECK_KIND.smtpLogin),
      url: checkedValue,
      plaintextHosts: checkedValue.describe(
        "Servers that may be used without TLS, split by commas",
      ),
    }),
    z.strictObject({
      kind: z.literal(CHECK_KIND.s3),
      endpoint: checkedValue,
      region: checkedValue,
      bucket: checkedValue,
      accessKeyId: checkedValue,
      secretAccessKey: checkedValue,
      pathStyle: checkedValue,
    }),
  ])
  .describe(
    "Asks a provider whether what a person gave works, before it is written. For modules of this package",
  );

const afterwards = z
  .strictObject({ text: text(200), link })
  .describe("A step after the start that no setting can do");

const route = z.strictObject({
  path: routePath,
  stripPrefix: z.boolean().default(false),
});

const tokens = z
  .strictObject({
    keySetPath: absolutePath.describe("Where the service has its public keys"),
    issuer: value.describe("The `iss` of its tokens"),
    audience: argument.describe("The `aud` of its tokens"),
  })
  .describe(
    "For the module that signs people in: the others check its tokens in place of ones signed with JWT_SECRET. One in a project, and only from this package",
  );

const need = z
  .strictObject({
    module: name,
    values: z
      .array(variable)
      .min(1)
      .max(5)
      .describe("Names of that module in .env, which env may then hold"),
  })
  .describe(
    "Another module this one calls. It is added too, and not removed while this one stays. For modules of this package",
  );

const ability = z
  .strictObject({ title: text(30), sentence: text(90) })
  .describe(
    "What an app can do with it, for people who do not know the name: a word or two, and one short sentence",
  );

const shape = z.strictObject({
  $schema: z.string().max(300).optional(),
  schemaVersion: z.literal(SCHEMA_VERSION),
  name,
  title: text(60),
  description: text(200),
  ability: ability.optional(),
  kind: z.enum(MODULE_KINDS),
  version,
  license: z
    .string()
    .regex(/^[A-Za-z0-9.+-]+( (OR|AND|WITH) [A-Za-z0-9.+-]+)*$/)
    .max(100),
  links: z.strictObject({ repository: link, docs: link }),
  client: z
    .strictObject({
      package: z
        .string()
        .regex(/^(@[a-z0-9-]+\/)?[a-z0-9][a-z0-9._-]*$/)
        .max(100),
      version,
    })
    .optional(),
  postgres: postgres.optional(),
  uses: z.array(z.enum(SHARED_VALUES)).max(SHARED_VALUES.length).default([]),
  secrets: z.array(secret).max(20).default([]),
  settings: z.array(setting).max(50).default([]),
  checks: z.array(check).max(5).default([]),
  afterwards: z.array(afterwards).max(3).default([]),
  needs: z.array(need).max(3).default([]),
  setup: setup.optional(),
  tokens: tokens.optional(),
  service,
  companions: z.array(companion).max(5).default([]),
  routes: z.array(route).max(10).default([]),
});

export type Manifest = z.infer<typeof shape>;
export type Container = Manifest["service"];
export type Health = Container["health"];
export type Setting = Manifest["settings"][number];
export type Check = Manifest["checks"][number];

/** What the service is given when the project has a sign-in module. */
export function keySetEnvironmentOf({
  env,
  keySet,
}: Container): Container["env"] {
  const kept = Object.entries(env).filter(
    ([variableName]) => !keySet?.omit.includes(variableName),
  );
  return { ...Object.fromEntries(kept), ...keySet?.env };
}

export function variablePrefixOf(moduleName: string): string {
  return `${moduleName.toUpperCase().replaceAll("-", "_")}_`;
}

export const passwordVariableOf = (moduleName: string) =>
  `${variablePrefixOf(moduleName)}DB_PASSWORD`;

export const appPasswordVariableOf = (moduleName: string) =>
  `${variablePrefixOf(moduleName)}APP_DB_PASSWORD`;

export const portVariableOf = (moduleName: string, companionName?: string) => {
  const owner = companionName ? `${moduleName}-${companionName}` : moduleName;
  return `${variablePrefixOf(owner)}PORT`;
};

export function referencesIn(template: string): string[] {
  return [...template.matchAll(REFERENCE)].flatMap(([, found]) => found ?? []);
}

export function replaceReferences(
  template: string,
  replace: (variableName: string) => string,
): string {
  return template.replace(REFERENCE, (_, found: string) => replace(found));
}

export const portVariablesOf = ({ name: owner, companions }: Manifest) => [
  portVariableOf(owner),
  ...companions.map((each) => portVariableOf(owner, each.name)),
];

/** Every name the module puts in `.env`, in the order it is written. */
export function ownVariablesOf(manifest: Manifest): string[] {
  const password = manifest.postgres?.login
    ? [passwordVariableOf(manifest.name)]
    : [];
  const appPassword = manifest.postgres?.appLogin
    ? [appPasswordVariableOf(manifest.name)]
    : [];
  return [
    ...portVariablesOf(manifest),
    ...password,
    ...appPassword,
    ...manifest.secrets.map((each) => each.name),
    ...manifest.settings.map((each) => each.name),
  ];
}

const duplicatesIn = (values: readonly string[]) =>
  values.filter((each, at) => values.indexOf(each) !== at);

export const manifestSchema = shape.superRefine((manifest, context) => {
  const refuse = (path: PropertyKey[], message: string) =>
    context.addIssue({ code: "custom", path, message });

  if (RESERVED_NAMES.includes(manifest.name)) {
    refuse(["name"], "is reserved");
  }
  const prefix = variablePrefixOf(manifest.name);
  for (const list of ["secrets", "settings"] as const) {
    for (const [at, each] of manifest[list].entries()) {
      if (!each.name.startsWith(prefix)) {
        refuse([list, at, "name"], `must start with ${prefix}`);
      }
    }
  }
  const own = ownVariablesOf(manifest);
  for (const repeated of duplicatesIn(own)) {
    refuse(["settings"], `${repeated} is named twice`);
  }
  const ownDatabase = manifest.postgres?.database === DATABASE_PLACE.own;
  if (ownDatabase && !manifest.postgres?.login) {
    refuse(["postgres", "login"], "is needed for a database of its own");
  }
  if (ownDatabase && manifest.postgres?.login?.schema) {
    refuse(["postgres", "login", "schema"], "is for the app database only");
  }
  if (manifest.postgres?.appLogin && !manifest.postgres.login) {
    refuse(["postgres", "appLogin"], "needs `login`");
  }
  if (manifest.setup?.adminUrlVariable && !manifest.postgres) {
    refuse(["setup", "adminUrlVariable"], "needs `postgres`");
  }

  for (const [at, { module, values }] of manifest.needs.entries()) {
    const theirPrefix = variablePrefixOf(module);
    if (values.every((each) => each.startsWith(theirPrefix))) continue;
    refuse(["needs", at, "values"], `must start with ${theirPrefix}`);
  }

  const ports = portVariablesOf(manifest);
  const named = new Map(manifest.settings.map((each) => [each.name, each]));
  for (const [at, each] of manifest.settings.entries()) {
    for (const reference of referencesIn(each.default)) {
      if (ports.includes(reference)) continue;
      refuse(
        ["settings", at, "default"],
        `names \${${reference}}, which is not a port of the module`,
      );
    }
    const others = [...Object.keys(each.alongside ?? {}), each.with];
    for (const other of others) {
      if (other === undefined || named.has(other)) continue;
      refuse(["settings", at], `${other} is not a setting of the module`);
    }
  }
  for (const [at, each] of manifest.checks.entries()) {
    for (const reference of Object.values(each).flatMap(referencesIn)) {
      if (own.includes(reference)) continue;
      refuse(["checks", at], `names \${${reference}}, which is not its own`);
    }
  }
  const { whenAdded: others = {} } = manifest.service;
  for (const [other, { env }] of Object.entries(others)) {
    const theirs = (reference: string) =>
      reference.startsWith(variablePrefixOf(other)) ||
      SHARED_VALUES.some((each) => each === reference);
    for (const reference of Object.values(env).flatMap(referencesIn)) {
      if (theirs(reference)) continue;
      refuse(
        ["service", "whenAdded", other],
        `names \${${reference}}, which is not of ${other}`,
      );
    }
  }

  const known = new Set<string>([
    ...own,
    ...manifest.uses,
    ...manifest.needs.flatMap(({ values }) => values),
  ]);
  const containers = [
    { at: ["service"], container: manifest.service },
    ...manifest.companions.map((container, index) => ({
      at: ["companions", index],
      container,
    })),
  ];
  for (const { at, container } of containers) {
    const hasOwnTmp = container.volumes.some(
      ({ path }) => path === TEMPORARY_FOLDER,
    );
    if (container.readOnly && hasOwnTmp) {
      refuse([...at, "volumes"], "/tmp is in memory with readOnly");
    }
    const memory = container.limits?.memoryMb ?? Number.POSITIVE_INFINITY;
    if (container.readOnly && container.readOnly.tmpMb >= memory) {
      refuse(
        [...at, "readOnly", "tmpMb"],
        "must be less than limits.memoryMb, which it counts towards",
      );
    }
    for (const [variableName, template] of Object.entries(container.env)) {
      for (const reference of referencesIn(template)) {
        if (known.has(reference)) continue;
        refuse(
          [...at, "env", variableName],
          `names \${${reference}}, which the manifest does not declare`,
        );
      }
    }
  }
  for (const reference of referencesIn(manifest.tokens?.issuer ?? "")) {
    if (own.includes(reference)) continue;
    refuse(
      ["tokens", "issuer"],
      `names \${${reference}}, which is not its own`,
    );
  }
  const { keySet } = manifest.service;
  if (keySet) {
    for (const omitted of keySet.omit) {
      if (manifest.service.env[omitted] !== undefined) continue;
      refuse(["service", "keySet", "omit"], `${omitted} is not in service.env`);
    }
    const allowed = new Set<string>([...known, ...TOKEN_VALUES]);
    allowed.delete("JWT_SECRET");
    const left = Object.entries(keySetEnvironmentOf(manifest.service));
    for (const [variableName, template] of left) {
      for (const reference of referencesIn(template)) {
        if (allowed.has(reference)) continue;
        refuse(
          ["service", "keySet"],
          `${variableName} names \${${reference}}, which it may not hold here`,
        );
      }
    }
  }
  for (const variableName of manifest.setup?.env ?? []) {
    if (manifest.service.env[variableName] === undefined) {
      refuse(["setup", "env"], `${variableName} is not in service.env`);
    }
  }
  const services = manifest.companions.map((each) => each.name);
  for (const taken of ["setup", "database"]) {
    if (services.includes(taken))
      refuse(["companions"], `${taken} is reserved`);
  }
  for (const repeated of duplicatesIn(services)) {
    refuse(["companions"], `${repeated} is named twice`);
  }
  const volumes = containers.flatMap(({ container }) =>
    container.volumes.map((each) => each.name),
  );
  for (const repeated of duplicatesIn(volumes)) {
    refuse(["service", "volumes"], `${repeated} is named twice`);
  }
});

export const indexSchema = z.strictObject({
  $schema: z.string().max(300).optional(),
  schemaVersion: z.literal(SCHEMA_VERSION),
  name: text(60),
  modules: z
    .array(
      z.strictObject({
        name,
        title: text(60),
        description: text(200),
        ability: ability.optional(),
        kind: z.enum(MODULE_KINDS),
        version,
        license: z.string().max(100),
        links: z.strictObject({ repository: link, docs: link }),
        client: shape.shape.client,
        manifest: z
          .string()
          .regex(/^modules\/[a-z][a-z0-9-]*\.json$/)
          .describe("Beside the index"),
      }),
    )
    .max(500),
});
export type RegistryIndex = z.infer<typeof indexSchema>;

export function problemsOf(error: z.ZodError): string {
  return error.issues
    .map((issue) => `${issue.path.join(".") || "(top)"}: ${issue.message}`)
    .map((line) => `  ${line.replace(/\p{C}/gu, "?")}`)
    .join("\n");
}
