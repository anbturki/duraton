/// <reference lib="dom" />
import type { SettingView } from "../protocol.ts";
import { el } from "./dom.ts";

function control(
  setting: SettingView,
  value: string,
): HTMLInputElement | HTMLSelectElement {
  const { kind, options, minimum, maximum, isSecret, isSet } = setting;
  if (kind === "choice") {
    const all = options.includes(value) ? options : [value, ...options];
    const made = el(
      "select",
      {},
      ...all.map((each) => el("option", { value: each }, each)),
    );
    made.value = value;
    return made;
  }
  const made = el("input", {
    type: isSecret ? "password" : "text",
    autocomplete: isSecret ? "new-password" : "off",
    spellcheck: false,
    value,
  });
  if (kind === "number") {
    made.type = "number";
    made.min = String(minimum);
    made.max = String(maximum);
  }
  if (isSecret && isSet) made.placeholder = "In .env. Type to replace it";
  return made;
}

const hint = (text: string) => el("span", { className: "hint" }, text);

/** One setting. What differs from the project's own value is put in `changed`. */
export function fieldRow(
  setting: SettingView,
  changed: Map<string, string>,
): HTMLElement {
  const { name, description, value, missing, follows } = setting;
  const field = control(setting, changed.get(name) ?? value);
  field.id = name;
  const note = () => {
    if (field.value === value) changed.delete(name);
    else changed.set(name, field.value);
  };
  field.addEventListener("input", note);
  field.addEventListener("change", note);
  return el(
    "label",
    { className: "field", htmlFor: name },
    el("span", {}, description),
    el("code", {}, name),
    field,
    missing ? hint(`While it is not set: ${missing}.`) : null,
    follows ? hint(`Changes with ${follows} until you set it.`) : null,
  );
}
