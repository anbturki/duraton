/// <reference lib="dom" />
import {
  type Answer,
  CALLS,
  type Call,
  type Choice,
  type PlanView,
  type Problem,
  type ProgressView,
  type ProjectView,
  type SettingsView,
} from "../protocol.ts";

const KEY = "key";

export class Refused extends Error {
  constructor(
    message: string,
    /** The person may go on without what was refused. */
    readonly canSkip = false,
  ) {
    super(message);
  }
}

async function ask<Answered>(call: Call, body: object = {}): Promise<Answered> {
  let response: Response;
  try {
    response = await fetch(call, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${sessionStorage.getItem(KEY) ?? ""}`,
      },
      body: JSON.stringify(body),
    });
  } catch {
    throw new Refused(
      "The tool in the terminal has stopped. Run the command again.",
    );
  }
  if (response.ok) return response.json();
  const { problem, canSkip }: Problem = await response.json();
  throw new Refused(problem, canSkip);
}

/** Trades the token in the address for a key, and takes it out of the address. */
export async function openSession(): Promise<void> {
  const token = location.hash.slice(1);
  if (!token) return;
  history.replaceState(null, "", location.pathname + location.search);
  if (sessionStorage.getItem(KEY)) return;
  const { key } = await ask<{ key: string }>(CALLS.session, { token });
  sessionStorage.setItem(KEY, key);
}

export const calls = {
  project: () => ask<ProjectView>(CALLS.project),
  settings: (choice: Choice) => ask<SettingsView>(CALLS.settings, choice),
  plan: (choice: Choice) => ask<PlanView>(CALLS.plan, choice),
  write: (answer: Answer) => ask<object>(CALLS.write, answer),
  start: () => ask<object>(CALLS.start),
  progress: () => ask<ProgressView>(CALLS.progress),
  finish: () => ask<object>(CALLS.finish),
};
