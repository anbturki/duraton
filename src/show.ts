import { styleText } from "node:util";
import { createTwoFilesPatch } from "diff";
import { CHECK_RESULT, type Checked } from "./check/index.ts";
import { isBuiltIn, type Todo } from "./commands.ts";
import {
  type DatabaseRole,
  ENV_FILE,
  SHARED_VALUE_MEANING,
} from "./constants.ts";
import { CHANGE, type Change, type Draft, type FileChange } from "./draft.ts";
import { visible } from "./failure.ts";
import type { Manifest } from "./manifest.ts";
import { imagesOf, moduleFiles } from "./render-module.ts";
import type { Missing } from "./settings.ts";
import type { LoadedManifest } from "./source.ts";

const SIGN: Readonly<Record<Change, string>> = {
  [CHANGE.create]: "+",
  [CHANGE.update]: "~",
  [CHANGE.edited]: "!",
  [CHANGE.remove]: "-",
};

export const say = (line = "") => {
  process.stdout.write(`${line}\n`);
};

export const heading = (text: string) => say(styleText("bold", text));

export const diffOf = (
  draft: Draft,
  { path, before, after }: FileChange,
): string[] =>
  visible(
    draft.hideSecrets(
      createTwoFilesPatch(path, path, before, after, "yours", "new", {
        context: 2,
      }),
    ),
  )
    .split("\n")
    .slice(1);

export function sayDiff(draft: Draft, change: FileChange): void {
  for (const line of diffOf(draft, change)) {
    if (line.startsWith("+")) say(styleText("green", line));
    else if (line.startsWith("-")) say(styleText("red", line));
    else say(line);
  }
}

const rolesIn = (roles: readonly DatabaseRole[]) =>
  `${roles.join(", ")}${roles.includes("app") ? " (app owns your tables)" : ""}`;

/** What a module from someone else may do, said in full before the question. */
function sayAccess(manifest: Manifest): void {
  say("  Runs these images on your machine:");
  for (const image of imagesOf(manifest)) say(`    ${image}`);
  const commands = [manifest.service, ...manifest.companions].flatMap(
    ({ command, health }) => [
      ...(command ? [command] : []),
      ...("command" in health ? [health.command] : []),
    ],
  );
  if (manifest.setup) commands.push(manifest.setup.command);
  for (const command of commands)
    say(`  With the arguments: ${command.join(" ")}`);
  const { postgres } = manifest;
  if (postgres?.login) {
    const place =
      postgres.database === "own"
        ? "a database of its own"
        : "your app database";
    say(`  Gets a login to ${place}`);
    if (postgres.login.actAs.length)
      say(`  Its login may act as: ${rolesIn(postgres.login.actAs)}`);
  }
  if (postgres?.appLogin) {
    say(
      `  Gets a second login, to your app database, which may act as: ${rolesIn(postgres.appLogin.actAs)}`,
    );
  }
  if (manifest.setup?.adminUrlVariable) {
    say(
      styleText(
        "yellow",
        "  Its set-up step signs in to Postgres as the superuser",
      ),
    );
  }
  if (postgres?.logicalReplication)
    say("  Turns on logical replication in Postgres");
  for (const { path } of manifest.routes)
    say(`  Answers at ${path} when you use the gateway`);
  for (const { name, default: value } of manifest.settings)
    say(`  Sets ${name}=${value}`);
  for (const name of manifest.uses) {
    say(
      styleText("yellow", `  Is given ${name}: ${SHARED_VALUE_MEANING[name]}`),
    );
  }
}

export function sayModule(loaded: LoadedManifest): void {
  const { manifest, source, digest } = loaded;
  heading(`${manifest.title} ${manifest.version}`);
  say(`  ${manifest.description}`);
  if (isBuiltIn(loaded)) return;
  say(`  From ${source}`);
  say(`  Manifest ${digest}`);
  for (const [path, content] of moduleFiles(manifest)) {
    heading(path);
    say(visible(content));
  }
}

export function sayWarnings(added: readonly LoadedManifest[]): void {
  for (const loaded of added) {
    if (isBuiltIn(loaded)) continue;
    heading(`What ${loaded.manifest.name} may do`);
    sayAccess(loaded.manifest);
  }
}

export function sayPlan(draft: Draft): void {
  const files = [...draft.changes, ...draft.rootChanges()];
  if (files.length) heading("Files");
  for (const { path, change } of files) say(`  ${SIGN[change]} ${path}`);
  if (draft.newVariables.length) {
    heading(`New in ${ENV_FILE} (values are not shown)`);
    for (const { name } of draft.newVariables) say(`  + ${name}`);
  }
  if (draft.changedVariables.length) {
    heading(`Changes in ${ENV_FILE} (values are not shown)`);
    for (const { name } of draft.changedVariables) say(`  ~ ${name}`);
  }
  if (draft.keptVariables.length) {
    heading(`Already in ${ENV_FILE}, used as they are`);
    say(`  ${draft.keptVariables.join(", ")}`);
  }
  if (draft.notices.length) heading("Know before you say yes");
  for (const notice of draft.notices) say(`  ${notice}`);
  for (const change of files) {
    if (change.change === CHANGE.update) sayDiff(draft, change);
  }
}

export function sayNext(added: readonly LoadedManifest[]): void {
  heading("Next");
  say("  docker compose up -d --wait");
  for (const { manifest } of added) {
    const { client, links } = manifest;
    if (client) say(`  npm install ${client.package}@${client.version}`);
    say(`  ${links.docs}`);
  }
}

const CHECK_COLOR = {
  [CHECK_RESULT.accepted]: "green",
  [CHECK_RESULT.refused]: "red",
  [CHECK_RESULT.unsure]: "yellow",
  [CHECK_RESULT.unreachable]: "yellow",
} as const;

export function sayChecked(checked: readonly Checked[]): void {
  if (!checked.length) return;
  heading("Keys tried at their providers");
  for (const { module, text, result } of checked) {
    say(styleText(CHECK_COLOR[result], `  ${module}: ${visible(text)}`));
  }
}

const COMMAND = "npx @duraton/cli@next";

/** The command that gives one setting, which never holds a secret itself. */
export const commandFor = ({ module, name, isSecret }: Missing) =>
  isSecret
    ? `${COMMAND} add ${module} --set-file ${name}=-`
    : `${COMMAND} add ${module} --set ${name}=<value>`;

export function sayTodo({ missing, afterwards }: Todo): void {
  if (missing.length) heading("Still missing");
  for (const each of missing) {
    say(`  ${each.name}`);
    say(`    ${each.text}.`);
    say(`    ${commandFor(each)}`);
  }
  if (missing.length) say("  Then: docker compose up -d --wait");
  if (afterwards.length) heading("Once it runs");
  for (const { text, link } of afterwards) say(`  ${text}: ${link}`);
}
