import { type CHECK_KIND, MODEL_PROVIDER } from "../constants.ts";
import {
  accepted,
  CHECK_TIMEOUT_MS,
  type Checker,
  type CheckOf,
  isNearby,
  type Outcome,
  reachableHost,
  refused,
  unreachable,
  unsure,
} from "./checker.ts";

type ModelCheck = CheckOf<typeof CHECK_KIND.modelKey>;

const ANTHROPIC = "https://api.anthropic.com/v1/models";
const ANTHROPIC_VERSION = "2023-06-01";
const OPENAI = "https://api.openai.com/v1/models";
const HEADER_VALUE = /^[\x21-\x7e]+$/;

const statusOf = async (url: string, headers: Record<string, string>) => {
  const response = await fetch(url, {
    headers,
    redirect: "error",
    signal: AbortSignal.timeout(CHECK_TIMEOUT_MS),
  });
  await response.body?.cancel();
  return response.status;
};

function outcomeOf(status: number, provider: string, model: string): Outcome {
  switch (status) {
    case 200:
      return accepted(
        model
          ? `${provider} accepts the key and has the model ${model}`
          : `${provider} accepts the key`,
      );
    case 400:
    case 401:
      return refused(`${provider} refuses this key`);
    case 403:
      return unsure(
        `${provider} knows the key, and does not let it list models. Whether it may use one shows when it does`,
      );
    case 404:
      return refused(
        `${provider} has no model named ${model}, or not for this key`,
      );
    default:
      return unreachable(`${provider} answered ${status}`);
  }
}

const withModel = (url: string, model: string) =>
  model ? `${url}/${encodeURIComponent(model)}` : url;

/** The list is all that servers of this kind have in common, and some show it to anyone. */
async function checkCompatible({ key, url }: ModelCheck): Promise<Outcome> {
  if (url === "") return refused("The provider compatible needs its address");
  const address = new URL(url);
  const { host } = address;
  if (address.protocol !== "https:" && !isNearby(address.hostname)) {
    return refused(
      `${host} would get the key unencrypted over http, so it was not sent. Use an https address`,
    );
  }
  address.hostname = reachableHost(address.hostname);
  const list = `${address.href.replace(/\/+$/, "")}/models`;
  const status = await statusOf(list, { authorization: `Bearer ${key}` });
  if (status === 404) {
    return unsure(
      `${host} answers, and has no list of models to try the key on`,
    );
  }
  if (status !== 200) return outcomeOf(status, host, "");
  const isOpen = (await statusOf(list, {})) === 200;
  if (!isOpen) return accepted(`${host} accepts the key`);
  return unsure(
    `${host} answers, and shows its models to anyone. Whether the key works shows when it is used`,
  );
}

export const checkModelKey: Checker<typeof CHECK_KIND.modelKey> = async (
  check,
) => {
  const { provider, key, model } = check;
  if (!HEADER_VALUE.test(key)) {
    return refused("The key holds a space or a letter that no key has");
  }
  try {
    if (provider === MODEL_PROVIDER.compatible) {
      return await checkCompatible(check);
    }
    if (provider === MODEL_PROVIDER.openai) {
      const status = await statusOf(withModel(OPENAI, model), {
        authorization: `Bearer ${key}`,
      });
      return outcomeOf(status, "OpenAI", model);
    }
    const status = await statusOf(withModel(ANTHROPIC, model), {
      "x-api-key": key,
      "anthropic-version": ANTHROPIC_VERSION,
    });
    return outcomeOf(status, "Anthropic", model);
  } catch {
    return unreachable("The model's provider could not be reached");
  }
};
