import { sql } from "./db.ts";
import { env } from "./env.ts";

/** Names only. The handler reports whether each variable is set, never its value. */
export const HEALTH_ENV_NAMES = [
  "DISCORD_BOT_TOKEN",
  "DISCORD_PUBLIC_KEY",
  "DISCORD_CLIENT_SECRET",
  "BIBDLE_PUZZLE_KEY",
  "BIBDLE_SESSION_SECRET",
  "DISCORD_TEST_GUILD_ID",
  "DATABASE_URL",
] as const;

export type HealthEnvName = (typeof HEALTH_ENV_NAMES)[number];

export type HealthReport = {
  env: Record<HealthEnvName, boolean>;
  db_ok: boolean;
  /** Puzzle row count. Greater than zero after a successful import. Null when the count cannot be read. */
  content_imported: number | null;
};

function envFlags(): Record<HealthEnvName, boolean> {
  const flags = {} as Record<HealthEnvName, boolean>;
  for (const name of HEALTH_ENV_NAMES) flags[name] = env(name) !== undefined;
  return flags;
}

export async function healthReport(): Promise<HealthReport> {
  const flags = envFlags();
  if (!flags.DATABASE_URL) return { env: flags, db_ok: false, content_imported: null };
  try {
    await sql().one("SELECT 1 AS ok");
  } catch {
    return { env: flags, db_ok: false, content_imported: null };
  }
  try {
    const row = await sql().one<{ count: number | string }>("SELECT count(*)::int AS count FROM puzzles");
    return { env: flags, db_ok: true, content_imported: Number(row?.count ?? 0) };
  } catch {
    return { env: flags, db_ok: true, content_imported: null };
  }
}
