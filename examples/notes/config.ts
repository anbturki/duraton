export function env(name: string): string {
  const value = process.env[name];
  if (!value)
    throw new Error(`${name} is missing. Run this in the project's folder.`);
  return value;
}

export const GATEWAY_URL = `http://127.0.0.1:${process.env.GATEWAY_PORT ?? 3830}`;
export const APP_PORT = 3837;
export const APP_URL = `http://127.0.0.1:${APP_PORT}`;
export const BUCKET = "attachments";
export const INDEX = "notes";
export const WORKFLOW = { app: "notes", name: "count-words" } as const;
