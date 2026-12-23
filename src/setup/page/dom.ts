/// <reference lib="dom" />
/// <reference lib="dom.iterable" />
/// <reference lib="dom.asynciterable" />

type Child = Node | string | null;

/** Text goes in as text and never as HTML. */
export function el<Tag extends keyof HTMLElementTagNameMap>(
  tag: Tag,
  properties: Partial<HTMLElementTagNameMap[Tag]>,
  ...children: readonly Child[]
): HTMLElementTagNameMap[Tag] {
  const made = Object.assign(document.createElement(tag), properties);
  made.append(...children.filter((each) => each !== null));
  return made;
}

export const outsideLink = (href: string, text: string) =>
  el("a", { href, target: "_blank", rel: "noreferrer" }, text);

export interface Button {
  readonly text: string;
  readonly busyText?: string;
  readonly isMain?: boolean;
  readonly isDisabled?: boolean;
  readonly run: () => void | Promise<void>;
}

/** Works once at a time: every button is off until `run` ends. */
export function button(each: Button): HTMLButtonElement {
  const made = el(
    "button",
    {
      type: "button",
      className: each.isMain ? "main" : "",
      disabled: each.isDisabled ?? false,
    },
    each.text,
  );
  made.addEventListener("click", async () => {
    const all = [...document.querySelectorAll("button")].filter(
      (other) => !other.disabled,
    );
    for (const other of all) other.disabled = true;
    if (each.busyText) made.textContent = each.busyText;
    await each.run();
    for (const other of all) other.disabled = false;
    made.textContent = each.text;
  });
  return made;
}
