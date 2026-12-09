import { contentFileDigests } from "./content/import.ts";
import { sql } from "./db.ts";
import {
  commandsSkip,
  ensureCommandsRegistered,
  latestCommandRegistration,
  type CommandRegistration,
  type CommandsSkip,
  type DeployGate,
} from "./discord/register.ts";
import { env } from "./env.ts";
import { parseMode, publicMode, type PublicMode } from "./modes.ts";
import { laDateString } from "./time.ts";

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

export type ContentImportRecord = {
  content_hash: string;
  imported_at: string;
};

export type HealthReport = {
  env: Record<HealthEnvName, boolean>;
  db_ok: boolean;
  /** Puzzle row count. Greater than zero after a successful import. Null when the count cannot be read. */
  content_imported: number | null;
  /** Latest content_imports row, or null when none can be read. */
  content_import: ContentImportRecord | null;
  /** Repo-relative ciphertext path to the sha256 of the file bytes. */
  content_files: Record<string, string>;
  /** Latest production command registration, or null when none is stored. */
  commands: Omit<CommandRegistration, "entry_point_handler"> | null;
  /** Handler value Discord returned for the entry-point command, or null. */
  entry_point_handler: number | null;
  /** Why this request did not register commands. Null when registration may run. */
  commands_skip: CommandsSkip | null;
  /** Counts only. No channel ids, message ids, or tokens. */
  channel_posts: {
    live_embeds_today: number | null;
    recap_posted: number | null;
    recap_skipped: number | null;
  };
  /** Los Angeles date and that day's published puzzle number per mode. Null when the lookup fails. */
  today: {
    date_pt: string;
    puzzle_numbers: Record<PublicMode, number | null>;
  } | null;
};

const EMPTY_CHANNEL_POSTS: HealthReport["channel_posts"] = {
  live_embeds_today: null,
  recap_posted: null,
  recap_skipped: null,
};

function integerOrNull(value: unknown): number | null {
  if (typeof value === "number" && Number.isInteger(value)) return value;
  if (typeof value === "string" && /^-?\d+$/.test(value)) return Number(value);
  return null;
}

function emptyPuzzleNumbers(): Record<PublicMode, number | null> {
  return {
    classic: null,
    quote: null,
    emoji: null,
    verse: null,
    "scripture-or-shakespeare": null,
  };
}

async function todayNumbers(now: Date): Promise<NonNullable<HealthReport["today"]>> {
  const date_pt = laDateString(now);
  const rows = await sql().all<{ mode: string; puzzle_number: number | string | null }>(
    `SELECT mode, puzzle_number FROM puzzles WHERE day = $1::date`,
    [date_pt],
  );
  const puzzle_numbers = emptyPuzzleNumbers();
  for (const row of rows) {
    const mode = parseMode(row.mode);
    if (!mode) continue;
    puzzle_numbers[publicMode(mode)] = integerOrNull(row.puzzle_number);
  }
  return { date_pt, puzzle_numbers };
}

async function channelPostCounts(now: Date): Promise<HealthReport["channel_posts"]> {
  const today = laDateString(now);
  const live = await sql().one<{ count: number | string }>(
    `SELECT count(*)::int AS count FROM live_embeds WHERE day = $1::date AND message_id IS NOT NULL`,
    [today],
  );
  const recap = await sql().one<{ posted: number | string; skipped: number | string }>(
    `SELECT
       count(*) FILTER (WHERE status = 'posted')::int AS posted,
       count(*) FILTER (WHERE status = 'skipped')::int AS skipped
     FROM summary_posts`,
  );
  return {
    live_embeds_today: Number(live?.count ?? 0),
    recap_posted: Number(recap?.posted ?? 0),
    recap_skipped: Number(recap?.skipped ?? 0),
  };
}

function envFlags(): Record<HealthEnvName, boolean> {
  const flags = {} as Record<HealthEnvName, boolean>;
  for (const name of HEALTH_ENV_NAMES) flags[name] = env(name) !== undefined;
  return flags;
}

function importedAt(value: unknown): string | null {
  if (value instanceof Date && !Number.isNaN(value.getTime())) return value.toISOString();
  if (typeof value === "string" && value.trim()) {
    const parsed = new Date(value);
    if (!Number.isNaN(parsed.getTime())) return parsed.toISOString();
  }
  return null;
}

async function latestImport(): Promise<ContentImportRecord | null> {
  const row = await sql().one<{ content_hash: string; imported_at: unknown }>(
    `SELECT content_hash, imported_at FROM content_imports ORDER BY imported_at DESC, content_hash DESC LIMIT 1`,
  );
  if (!row?.content_hash) return null;
  const imported_at = importedAt(row.imported_at);
  if (!imported_at) return null;
  return { content_hash: row.content_hash, imported_at };
}

export async function healthReport(gate?: DeployGate, now = new Date()): Promise<HealthReport> {
  const flags = envFlags();
  const content_files = await contentFileDigests().catch(() => ({}));
  const commands_skip = commandsSkip(gate);
  const empty = {
    env: flags,
    content_imported: null,
    content_import: null,
    content_files,
    commands: null,
    entry_point_handler: null,
    commands_skip,
    channel_posts: EMPTY_CHANNEL_POSTS,
    today: null,
  };
  if (!flags.DATABASE_URL) return { ...empty, db_ok: false };
  try {
    await sql().one("SELECT 1 AS ok");
  } catch {
    return { ...empty, db_ok: false };
  }
  let content_imported: number | null = null;
  try {
    const row = await sql().one<{ count: number | string }>("SELECT count(*)::int AS count FROM puzzles");
    content_imported = Number(row?.count ?? 0);
  } catch {
    content_imported = null;
  }
  let content_import: ContentImportRecord | null = null;
  try {
    content_import = await latestImport();
  } catch {
    content_import = null;
  }
  let commands: HealthReport["commands"] = null;
  let entry_point_handler: number | null = null;
  let skip = commands_skip;
  try {
    if (skip === null) skip = await ensureCommandsRegistered(gate);
    const registration = await latestCommandRegistration();
    if (registration) {
      entry_point_handler = registration.entry_point_handler;
      commands = {
        names: registration.names,
        http_status: registration.http_status,
        deploy_id: registration.deploy_id,
        at: registration.at,
        step: registration.step,
        error_detail: registration.error_detail,
      };
    }
  } catch {
    commands = null;
    entry_point_handler = null;
  }
  let channel_posts = EMPTY_CHANNEL_POSTS;
  try {
    channel_posts = await channelPostCounts(now);
  } catch {
    channel_posts = EMPTY_CHANNEL_POSTS;
  }
  let today: HealthReport["today"] = null;
  try {
    today = await todayNumbers(now);
  } catch {
    today = null;
  }
  return {
    env: flags,
    db_ok: true,
    content_imported,
    content_import,
    content_files,
    commands,
    entry_point_handler,
    commands_skip: skip,
    channel_posts,
    today,
  };
}
