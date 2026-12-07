import { getEnvironment } from "@netlify/runtime-utils";

/**
 * Reads Netlify.env when the function runtime provides it, and process.env
 * everywhere else (tests, scripts, local server).
 */
export function env(name: string): string | undefined {
  const value = getEnvironment().get(name);
  if (value === undefined || value === "") return undefined;
  return value;
}

export function envOr(name: string, fallback: string): string {
  return env(name) ?? fallback;
}

export function requireEnv(name: string): string {
  const value = env(name);
  if (!value) throw new Error(`Missing environment variable ${name}`);
  return value;
}
