/** A refusal meant for the person at the terminal: its message is shown alone, with no stack. */
export class Failure extends Error {}

/** Text from a file or a registry may hold control or direction characters, which could hide or fake what the terminal shows. */
export const visible = (text: string) => text.replace(/[^\P{C}\n\t]/gu, "?");
