import {
  ALLOWED_ORIGINS,
  DEFAULT_PORTS,
  GATEWAY_PORT,
  POSTGRES_PORT,
  SETTING_KIND,
} from "./constants.ts";
import { UNWRITABLE } from "./env-file.ts";
import {
  type Manifest,
  portVariableOf,
  referencesIn,
  type Setting,
} from "./manifest.ts";

const LONGEST_VALUE = 2_000;
const FIRST_PORT = 1;
const LAST_PORT = 65_535;
const WHOLE_NUMBER = /^-?\d{1,15}$/;

/** What the settings of one part of a project are listed under. */
export interface SettingGroup {
  /** The module, or null for the project's own. */
  readonly module: string | null;
  readonly title: string;
  readonly settings: readonly Setting[];
}

const portSetting = (name: string, what: string, port: number): Setting => ({
  name,
  description: `${what}: port on 127.0.0.1`,
  default: String(port),
  accepts: {
    kind: SETTING_KIND.number,
    minimum: FIRST_PORT,
    maximum: LAST_PORT,
  },
  secret: false,
  more: true,
  replaces: [],
});

export const POSTGRES_PORT_SETTING = portSetting(
  POSTGRES_PORT,
  "Postgres",
  DEFAULT_PORTS.postgres,
);
export const GATEWAY_PORT_SETTING = portSetting(
  GATEWAY_PORT,
  "The gateway",
  DEFAULT_PORTS.gateway,
);
export const ORIGINS_SETTING: Setting = {
  name: ALLOWED_ORIGINS,
  description:
    "Browser origins that may call, split by commas, such as https://app.example.com",
  default: "",
  accepts: { kind: SETTING_KIND.urls },
  secret: false,
  more: false,
  replaces: [],
};

export function portSettingsOf({
  name,
  title,
  service,
  companions,
}: Manifest): Setting[] {
  return [
    portSetting(portVariableOf(name), title, service.port.host),
    ...companions.map((each) =>
      portSetting(
        portVariableOf(name, each.name),
        `${title} ${each.name}`,
        each.port.host,
      ),
    ),
  ];
}

/** The keys a person may bring in place of the random ones. */
const givenSecretsOf = ({ secrets }: Manifest): Setting[] =>
  secrets
    .filter(({ mayGive }) => mayGive)
    .map(({ name, description }) => ({
      name,
      description: `${description}. Made for you when you give none`,
      default: "",
      accepts: { kind: SETTING_KIND.text },
      secret: true,
      more: true,
      replaces: [],
    }));

/** Everything a person may set for a module, in the order it is shown. */
export function moduleGroup(manifest: Manifest): SettingGroup {
  return {
    module: manifest.name,
    title: manifest.title,
    settings: [
      ...manifest.settings,
      ...givenSecretsOf(manifest),
      ...portSettingsOf(manifest),
    ],
  };
}

export function projectGroup(
  manifests: readonly Manifest[],
  hasGateway: boolean,
): SettingGroup {
  const hasOrigins = manifests.some(({ uses }) =>
    uses.includes(ALLOWED_ORIGINS),
  );
  const settings = [POSTGRES_PORT_SETTING];
  if (hasGateway) settings.push(GATEWAY_PORT_SETTING);
  if (hasOrigins) settings.unshift(ORIGINS_SETTING);
  return { module: null, title: "The project", settings };
}

function isAddress(text: string, protocols: readonly string[]): boolean {
  if (/\s/.test(text) || !URL.canParse(text)) return false;
  const { protocol, hostname } = new URL(text);
  return hostname !== "" && protocols.includes(protocol.slice(0, -1));
}

/** What a setting takes, in words. */
export function rangeOf({ accepts }: Setting): string {
  switch (accepts.kind) {
    case SETTING_KIND.text:
      return "text";
    case SETTING_KIND.choice:
      return accepts.options.join(", ");
    case SETTING_KIND.number:
      return `a whole number from ${accepts.minimum} to ${accepts.maximum}`;
    case SETTING_KIND.url:
      return `an address that starts with ${accepts.protocols.map((each) => `${each}://`).join(" or ")}`;
    case SETTING_KIND.urls:
      return "addresses that start with http:// or https://, split by commas";
  }
}

function isTaken({ accepts }: Setting, value: string): boolean {
  switch (accepts.kind) {
    case SETTING_KIND.text:
      return true;
    case SETTING_KIND.choice:
      return accepts.options.includes(value);
    case SETTING_KIND.number: {
      const number = Number(value);
      const isInside = number >= accepts.minimum && number <= accepts.maximum;
      return WHOLE_NUMBER.test(value) && isInside;
    }
    case SETTING_KIND.url:
      return isAddress(value, accepts.protocols);
    case SETTING_KIND.urls:
      return value
        .split(",")
        .every((each) => isAddress(each.trim(), ["http", "https"]));
  }
}

/** Why a value cannot be used, without the value, which may be a secret. */
export function problemWith(setting: Setting, value: string): string | null {
  const { name } = setting;
  if (setting.secret && value === "") return `${name} is empty`;
  if (value === setting.default) return null;
  if (value.length > LONGEST_VALUE) return `${name} is too long`;
  if (UNWRITABLE.test(value)) {
    return `${name} holds a quote, a backslash or a line break, which .env cannot keep`;
  }
  return isTaken(setting, value) ? null : `${name} takes ${rangeOf(setting)}`;
}

/** The port a default address follows. */
export const portIn = (setting: Setting): string | null =>
  referencesIn(setting.default)[0] ?? null;

export interface Missing {
  readonly module: string;
  readonly name: string;
  /** What does not work without it. */
  readonly text: string;
  readonly isSecret: boolean;
}

/** What a module still waits for. `read` gives what `.env` holds. */
export function missingIn(
  manifest: Manifest,
  read: (name: string) => string | undefined,
): Missing[] {
  return manifest.settings.flatMap((setting) => {
    const { name, required, secret } = setting;
    if (required === undefined) return [];
    const value = read(name) ?? "";
    if (value !== "" && value !== setting.default) return [];
    return [{ module: manifest.name, name, text: required, isSecret: secret }];
  });
}
