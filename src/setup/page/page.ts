/// <reference lib="dom" />
import type {
  Choice,
  ModuleView,
  PlannedFile,
  PlanView,
  ProgressView,
  ProjectView,
  ServiceState,
  SettingsView,
} from "../protocol.ts";
import { calls, openSession, Refused } from "./calls.ts";
import { type Button, button, el, outsideLink } from "./dom.ts";
import { fieldRow } from "./fields.ts";

const MODULES_PARAMETER = "modules";
const PROGRESS_EVERY_MS = 1_500;
const WORTH_A_GATEWAY = 2;

const CHANGE_TEXT: Readonly<Record<PlannedFile["change"], string>> = {
  create: "new",
  update: "changes",
  edited: "you changed it",
  remove: "goes away",
};
const STATE_TEXT: Readonly<Record<ServiceState, string>> = {
  waiting: "Waiting",
  starting: "Starting",
  ready: "Ready",
  done: "Done",
  failed: "Failed",
};

const page = document.querySelector("main") ?? document.body;

interface Screen {
  readonly title: string;
  readonly content: readonly (Node | null)[];
  readonly note?: string;
  readonly buttons: readonly Button[];
}

const problemLine = el("p", { className: "problem note", role: "alert" });

function show({ title, content, note, buttons }: Screen): void {
  const heading = el("h1", { tabIndex: -1 }, title);
  problemLine.textContent = "";
  page.replaceChildren(
    el("div", { className: "content" }, heading, ...content),
    el(
      "div",
      { className: "actions" },
      ...buttons.map((each) => button({ ...each, run: guarded(each.run) })),
      note ? el("p", { className: "note" }, note) : null,
      problemLine,
    ),
  );
  heading.focus();
  scrollTo(0, 0);
}

function showEnd(title: string, text: string): void {
  page.replaceChildren(
    el(
      "div",
      { className: "middle" },
      el("h1", { tabIndex: -1 }, title),
      el("p", {}, text),
    ),
  );
}

const wordsOf = (error: unknown) =>
  error instanceof Refused ? error.message : "Something went wrong here.";

/** A refusal is shown beside the buttons, and the page stays as it was. */
const guarded = (run: Button["run"]) => async () => {
  problemLine.textContent = "";
  try {
    await run();
  } catch (error) {
    problemLine.textContent = wordsOf(error);
  }
};

const isWorthAGateway = (modules: readonly ModuleView[]) =>
  modules.filter((each) => each.hasRoute).length >= WORTH_A_GATEWAY;

function toggle(
  isOn: boolean,
  changed: (isOn: boolean) => void,
): HTMLInputElement {
  const made = el("input", { type: "checkbox", checked: isOn });
  made.setAttribute("role", "switch");
  made.addEventListener("change", () => changed(made.checked));
  return made;
}

/** Null when the address names no choice. */
function chosenInAddress(): string[] | null {
  const named = new URLSearchParams(location.search).get(MODULES_PARAMETER);
  return named === null ? null : named.split(",");
}

function keepInAddress(names: Iterable<string>): void {
  const address = new URL(location.href);
  address.searchParams.set(MODULES_PARAMETER, [...names].join(","));
  history.replaceState(null, "", address.href.replaceAll("%2C", ","));
}

function chooseScreen(project: ProjectView, earlier?: Choice): void {
  const installed = project.modules.filter((each) => each.installed !== null);
  const named = earlier?.modules ?? [
    ...installed.map(({ name }) => name),
    ...(chosenInAddress() ?? []),
  ];
  const chosen = new Set(
    project.modules
      .map(({ name }) => name)
      .filter((each) => named.includes(each)),
  );
  let hasGateway = earlier?.gateway ?? project.hasGateway;

  const gateway = el(
    "label",
    { className: "choice" },
    toggle(hasGateway, (isOn) => {
      hasGateway = isOn;
      update();
    }),
    el(
      "span",
      {},
      el("strong", {}, "One address"),
      el("code", {}, "gateway"),
      el(
        "span",
        { className: "sentence" },
        "Your app calls its modules at one place.",
      ),
    ),
  );

  const chosenModules = () =>
    project.modules.filter(({ name }) => chosen.has(name));
  const update = () => {
    gateway.hidden = !hasGateway && !isWorthAGateway(chosenModules());
    const isSame =
      hasGateway === project.hasGateway &&
      chosen.size === installed.length &&
      installed.every(({ name }) => chosen.has(name));
    const [next, start] = page.querySelectorAll("button");
    if (next) next.disabled = isSame && !installed.length;
    if (start) start.disabled = !isSame;
  };

  const rows = project.modules.map((each) =>
    el(
      "li",
      {},
      el(
        "label",
        { className: "choice" },
        toggle(chosen.has(each.name), (isOn) => {
          if (isOn) chosen.add(each.name);
          else chosen.delete(each.name);
          keepInAddress(chosen);
          update();
        }),
        el(
          "span",
          {},
          el("strong", {}, each.ability),
          el("code", {}, each.name),
          each.installed
            ? el("span", { className: "here" }, "in your project")
            : null,
          el("span", { className: "sentence" }, each.sentence),
        ),
      ),
    ),
  );

  show({
    title: "What does your app need?",
    content: [
      el("p", {}, "In ", el("code", {}, project.folder)),
      el("ul", { className: "choices" }, ...rows, el("li", {}, gateway)),
      project.others.length
        ? el(
            "p",
            {},
            `Added in the terminal, and left as they are: ${project.others.join(", ")}`,
          )
        : null,
    ],
    note: "Nothing is written yet.",
    buttons: [
      {
        text: "Next: settings",
        isMain: true,
        run: () =>
          openSettings(project, {
            modules: [...chosen],
            gateway: hasGateway,
            settings: earlier?.settings,
          }),
      },
      ...(installed.length
        ? [{ text: "Start", run: () => startScreen() }]
        : []),
    ],
  });
  update();
}

const openSettings = async (project: ProjectView, choice: Choice) =>
  settingsScreen(project, choice, await calls.settings(choice));

function settingsScreen(
  project: ProjectView,
  choice: Choice,
  view: SettingsView,
  unasked?: string,
): void {
  const offered = new Set(
    view.groups.flatMap(({ settings }) => settings.map(({ name }) => name)),
  );
  const changed = new Map(
    Object.entries(choice.settings ?? {}).filter(([name]) => offered.has(name)),
  );
  const answer = (isUnchecked: boolean): Choice => ({
    modules: choice.modules,
    gateway: choice.gateway,
    settings: Object.fromEntries(changed),
    isUnchecked,
  });
  const check = async (isUnchecked: boolean) => {
    const next = answer(isUnchecked);
    try {
      checkScreen(project, next, await calls.plan(next));
    } catch (error) {
      if (!(error instanceof Refused && error.canSkip)) throw error;
      settingsScreen(project, next, view, error.message);
    }
  };
  const rows = view.groups.map(({ name, title, settings }) => {
    const rowOf = (each: (typeof settings)[number]) => fieldRow(each, changed);
    const more = settings.filter(({ isMore }) => isMore);
    return el(
      "section",
      {},
      el(
        "h2",
        {},
        title,
        name && name !== title ? el("code", {}, ` ${name}`) : null,
      ),
      ...settings.filter(({ isMore }) => !isMore).map(rowOf),
      more.length
        ? el(
            "details",
            {
              className: "more",
              open: more.some((each) => changed.has(each.name)),
            },
            el("summary", {}, "More settings"),
            ...more.map(rowOf),
          )
        : null,
    );
  });
  show({
    title: "Settings",
    content: [
      el(
        "p",
        {},
        "Everything here can stay as it is. Keys are tried at their provider before anything is written.",
      ),
      ...rows,
    ],
    note: "Nothing is written yet.",
    buttons: [
      {
        text: "Check the files",
        busyText: "Checking",
        isMain: true,
        run: () => check(false),
      },
      ...(unasked
        ? [{ text: "Go on without the check", run: () => check(true) }]
        : []),
      { text: "Back", run: () => chooseScreen(project, answer(false)) },
    ],
  });
  if (unasked) problemLine.textContent = unasked;
}

function fileRow(file: PlannedFile, replace: Set<string>): HTMLElement {
  const isWhole = file.change === "create" || file.change === "remove";
  const classOf = (line: string) => {
    if (isWhole) return "";
    if (line.startsWith("+")) return "added";
    return line.startsWith("-") ? "removed" : "";
  };
  return el(
    "details",
    { open: file.isTheirs || file.change === "update" },
    el(
      "summary",
      {},
      el("code", {}, file.path),
      el("span", { className: "change" }, CHANGE_TEXT[file.change]),
    ),
    el(
      "pre",
      {},
      ...file.lines.map((line) =>
        el("span", { className: classOf(line) }, line),
      ),
    ),
    file.isTheirs
      ? el(
          "label",
          { className: "replace" },
          toggle(false, (isOn) => {
            if (isOn) replace.add(file.path);
            else replace.delete(file.path);
          }),
          file.change === "remove"
            ? "Delete your version"
            : "Replace your version with the new one",
        )
      : null,
  );
}

function checkScreen(
  project: ProjectView,
  choice: Choice,
  plan: PlanView,
): void {
  const { id } = plan;
  const replace = new Set<string>();
  const back: Button = {
    text: "Back",
    run: () => openSettings(project, choice),
  };
  if (id === null) {
    show({
      title: "Nothing to change",
      content: [],
      buttons: [back, { text: "Start", isMain: true, run: startScreen }],
    });
    return;
  }
  show({
    title: "These files will be written",
    content: [
      el("p", {}, "In ", el("code", {}, project.folder)),
      plan.removed.length
        ? el(
            "p",
            {},
            `${plan.removed.join(", ")} will be removed. The data stays, so you can add it again.`,
          )
        : null,
      ...plan.checked.map((each) => el("p", {}, each)),
      ...plan.notices.map((each) => el("p", {}, each)),
      el("h2", {}, "Files"),
      ...plan.files.map((each) => fileRow(each, replace)),
      el(
        "p",
        {},
        "And ",
        el("code", {}, "modules.json"),
        ", which lists what was added.",
      ),
      ...namesList("New in .env, whose values are not shown", plan.newNames),
      ...namesList("Changes in .env", plan.changedNames),
      ...namesList("Already in .env, used as they are", plan.keptNames),
    ],
    note: "The files are yours to read and edit.",
    buttons: [
      {
        text: "Write the files",
        busyText: "Writing",
        isMain: true,
        run: async () => {
          try {
            await calls.write({ plan: id, replace: [...replace] });
          } catch (error) {
            // A plan is good for one try, so the next one needs a new look.
            checkScreen(project, choice, await calls.plan(choice));
            throw error;
          }
          writtenScreen(await calls.project());
        },
      },
      back,
    ],
  });
}

const namesList = (title: string, names: readonly string[]) =>
  names.length
    ? [
        el("h2", {}, title),
        el(
          "p",
          { className: "names" },
          ...names.flatMap((name, at) => [
            at ? ", " : "",
            el("code", {}, name),
          ]),
        ),
      ]
    : [];

/** For a shell, which reads nothing inside single quotes. */
const quoted = (text: string) => `'${text.replaceAll("'", "'\\''")}'`;

/** What the project does not have yet, and what no setting can do. */
function todoList({ missing, afterwards }: ProjectView): HTMLElement[] {
  if (!missing.length && !afterwards.length) return [];
  return [
    el("h2", {}, "Still to do"),
    el(
      "ul",
      { className: "todo" },
      ...missing.map(({ name, text }) =>
        el("li", {}, el("code", {}, name), ` is not set. ${text}.`),
      ),
      ...afterwards.map(({ text, link }) =>
        el("li", {}, `${text}. `, outsideLink(link, "How to")),
      ),
    ),
  ];
}

function addMissing(project: ProjectView): Button[] {
  if (!project.missing.length) return [];
  const modules = project.modules
    .filter(({ installed }) => installed !== null)
    .map(({ name }) => name);
  const choice = { modules, gateway: project.hasGateway };
  return [
    { text: "Open the settings", run: () => openSettings(project, choice) },
  ];
}

function writtenScreen(project: ProjectView): void {
  show({
    title: "The files are written",
    content: [
      el("p", {}, "Start them here, or in a terminal:"),
      el(
        "pre",
        {},
        el("span", {}, `cd ${quoted(project.folder)}`),
        el("span", {}, "docker compose up -d --wait --remove-orphans"),
      ),
      ...todoList(project),
    ],
    note: "The first start downloads the images.",
    buttons: [
      { text: "Start", isMain: true, run: startScreen },
      ...addMissing(project),
      { text: "Close", run: () => finish(project) },
    ],
  });
}

async function startScreen(): Promise<void> {
  await calls.start();
  follow();
}

function follow(): void {
  void followStart().catch((error: unknown) =>
    failedScreen(null, wordsOf(error)),
  );
}

async function followStart(): Promise<void> {
  const services = el("ul", { className: "services" });
  const line = el("p", { role: "status" }, "Asking Docker");
  show({ title: "Starting", content: [line, services], buttons: [] });
  const fill = ({ services: all }: ProgressView) => {
    line.textContent = all.length
      ? "This takes a minute the first time."
      : "Downloading the images. This can take a few minutes.";
    services.replaceChildren(
      ...all.map(({ name, state }) =>
        el(
          "li",
          {},
          el("code", {}, name),
          el("span", { className: state }, STATE_TEXT[state]),
        ),
      ),
    );
  };
  for (;;) {
    const progress = await calls.progress();
    if (progress.state === "ready") {
      runningScreen(await calls.project());
      return;
    }
    fill(progress);
    if (progress.state === "failed") {
      failedScreen(services, progress.problem);
      return;
    }
    await new Promise((done) => setTimeout(done, PROGRESS_EVERY_MS));
  }
}

function failedScreen(
  services: HTMLElement | null,
  problem: string | null,
): void {
  show({
    title: "It did not start",
    content: [el("p", { className: "problem" }, problem ?? ""), services],
    buttons: [
      { text: "Try again", isMain: true, run: startScreen },
      { text: "Back", run: async () => chooseScreen(await calls.project()) },
    ],
  });
}

function runningScreen(project: ProjectView): void {
  const running = project.modules.filter((each) => each.address !== null);
  show({
    title: "Your backend is running",
    content: [
      el(
        "ul",
        { className: "addresses choices" },
        project.gatewayAddress
          ? el(
              "li",
              {},
              el("strong", {}, "One address"),
              el("code", {}, project.gatewayAddress),
            )
          : null,
        ...running.map((each) =>
          el(
            "li",
            {},
            el(
              "span",
              {},
              el("strong", {}, each.ability),
              " ",
              outsideLink(each.docs, `${each.name} docs`),
            ),
            el("code", {}, each.address ?? ""),
            each.install
              ? el("code", { className: "install" }, each.install)
              : null,
          ),
        ),
      ),
      ...todoList(project),
      el(
        "p",
        {},
        "Your keys are in ",
        el("code", {}, ".env"),
        ". To stop everything, run ",
        el("code", {}, "docker compose stop"),
        ".",
      ),
    ],
    note: "It keeps running when you close this.",
    buttons: [
      { text: "Close", isMain: true, run: () => finish(project) },
      ...addMissing(project),
      {
        text: "Change modules",
        run: () => {
          keepInAddress(running.map(({ name }) => name));
          chooseScreen(project);
        },
      },
    ],
  });
}

async function finish({ missing }: ProjectView): Promise<void> {
  await calls.finish();
  if (!missing.length) {
    showEnd("All set", "You can close this tab.");
    return;
  }
  const names = missing.map(({ name }) => name).join(", ");
  showEnd(
    "Not everything is set",
    `Missing: ${names}. To add it later, run the same command again. You can close this tab.`,
  );
}

try {
  await openSession();
  const project = await calls.project();
  if (project.start === "running") follow();
  else chooseScreen(project);
} catch (error) {
  showEnd("This page is closed", wordsOf(error));
}
