import { sql } from "../db.ts";
import { env } from "../env.ts";
import { scoreboard, type BoardRow } from "../game/boards.ts";
import { MODE_ORDER, type Mode } from "../modes.ts";
import { laDateString } from "../time.ts";
import { DiscordApi, logDiscordFailure } from "./api.ts";
import {
  CHANNEL_IMAGE_FILENAME,
  channelTitle,
  renderChannelImage,
  type ChannelCard,
  type ChannelPlayer,
} from "./channel-image.ts";

export type LiveEmbedOptions = {
  now?: Date;
  interactionToken?: string;
};

type Job = {
  timer: ReturnType<typeof setTimeout> | null;
  running: boolean;
  again: boolean;
  now: Date;
  interactionToken?: string;
  waiters: Array<() => void>;
};

const jobs = new Map<string, Job>();
let debounceMs = 50;

export function setLiveEmbedDebounce(ms: number): void {
  debounceMs = Math.max(0, ms);
}

export function resetLiveEmbedQueue(): void {
  for (const job of jobs.values()) {
    if (job.timer) clearTimeout(job.timer);
  }
  jobs.clear();
}

/** Discord channel types 1 (DM) and 3 (group DM). */
export function isDirectChannel(channelType: unknown): boolean {
  const type =
    typeof channelType === "number"
      ? channelType
      : typeof channelType === "string" && channelType.trim() !== ""
        ? Number(channelType)
        : Number.NaN;
  return type === 1 || type === 3;
}

export function playButtonRow(): {
  type: 1;
  components: [{ type: 2; style: 1; label: "Play now!"; custom_id: "bibdle_play" }];
} {
  return {
    type: 1,
    components: [{ type: 2, style: 1, label: "Play now!", custom_id: "bibdle_play" }],
  };
}

/** One name: "Ada is playing". Two or more: "Ada, Bo and Cy are playing". */
export function playingLine(names: readonly string[]): string {
  const clean = names.map(cleanName);
  if (clean.length === 0) return "No finished games yet.";
  if (clean.length === 1) return `${clean[0]} is playing`;
  const last = clean[clean.length - 1] ?? "Player";
  if (clean.length === 2) return `${clean[0]} and ${last} are playing`;
  return `${clean.slice(0, -1).join(", ")} and ${last} are playing`;
}

export function panelsFromRows(rows: readonly BoardRow[]): ChannelPlayer[] {
  return rows.map((row) => {
    const active = new Set<Mode>(row.in_progress);
    const boxes = MODE_ORDER.map((_, index) => row.boxes[index] ?? "gray");
    return {
      discordUserId: row.player.discord_user_id,
      avatarUrl: row.player.avatar,
      boxes,
      inProgress: MODE_ORDER.map((mode, index) => boxes[index] === "gray" && active.has(mode)),
      streak: row.streak,
    };
  });
}

function cleanName(name: string): string {
  const trimmed = name.replace(/\s+/g, " ").trim();
  return trimmed.length > 0 ? trimmed : "Player";
}

function clip(text: string): string {
  if (text.length <= 1900) return text;
  return `${text.slice(0, 1850)}…`;
}

function messageBody(content: string, puzzleNumber: number | null): Record<string, unknown> {
  return {
    content,
    embeds: [],
    components: [playButtonRow()],
    attachments: [{ description: channelTitle(puzzleNumber) }],
  };
}

/**
 * One live embed per guild, channel (a thread id when the launch is in a thread),
 * and Pacific day. Calls in the same burst on one function instance share one
 * Discord edit. Across instances, the lease in publishLiveEmbed keeps it to one
 * publisher at a time.
 */
export function refreshLiveEmbed(guildId: string, channelId: string, options: LiveEmbedOptions = {}): Promise<void> {
  if (!guildId || !channelId || !env("DISCORD_BOT_TOKEN")) return Promise.resolve();
  const now = options.now ?? new Date();
  const day = laDateString(now);
  const key = `${guildId}\0${channelId}\0${day}`;
  let job = jobs.get(key);
  if (!job) {
    job = { timer: null, running: false, again: false, now, interactionToken: options.interactionToken, waiters: [] };
    jobs.set(key, job);
  }
  job.now = now;
  if (options.interactionToken) job.interactionToken = options.interactionToken;
  const current = job;
  return new Promise((resolve) => {
    current.waiters.push(resolve);
    if (current.running) {
      current.again = true;
      return;
    }
    if (current.timer) clearTimeout(current.timer);
    current.timer = setTimeout(() => {
      void run(key, guildId, channelId);
    }, debounceMs);
  });
}

async function run(key: string, guildId: string, channelId: string): Promise<void> {
  const job = jobs.get(key);
  if (!job) return;
  job.timer = null;
  job.running = true;
  while (true) {
    job.again = false;
    const now = job.now;
    const token = job.interactionToken;
    try {
      await publishLiveEmbed(guildId, channelId, now, token);
    } catch (error) {
      console.error(error instanceof Error ? error.name : "embed");
    }
    if (job.again) continue;
    job.running = false;
    if (job.again) {
      job.running = true;
      continue;
    }
    break;
  }
  const waiters = job.waiters.splice(0);
  jobs.delete(key);
  for (const resolve of waiters) resolve();
}

/** Longer than one render and send. A holder that dies lets go after this long. */
const LEASE_SECONDS = 45;
/** A holder stops after this many passes so one instance cannot publish forever. */
const MAX_PASSES = 6;

type Key = { guildId: string; channelId: string; day: string };

const KEY = `guild_id = $1 AND channel_id = $2 AND day = $3`;

function keyParams(key: Key): string[] {
  return [key.guildId, key.channelId, key.day];
}

/**
 * Take the lease on this live message, or tell the holder there is more to
 * publish. The token is the lease's own expiry, so every later statement can
 * check that this instance still holds it. Each statement is its own
 * transaction, which is all a transaction-mode pooler allows.
 */
async function acquireLease(key: Key): Promise<string | null> {
  await sql().all(
    `INSERT INTO live_embeds (guild_id, channel_id, day) VALUES ($1, $2, $3)
     ON CONFLICT (guild_id, channel_id, day) DO NOTHING`,
    keyParams(key),
  );
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const taken = await sql().one<{ token: string }>(
      `UPDATE live_embeds
       SET lease_until = clock_timestamp() + make_interval(secs => $4)
       WHERE ${KEY} AND (lease_until IS NULL OR lease_until < clock_timestamp())
       RETURNING lease_until::text AS token`,
      [...keyParams(key), LEASE_SECONDS],
    );
    if (taken) return taken.token;
    const marked = await sql().one(
      `UPDATE live_embeds SET dirty = true
       WHERE ${KEY} AND lease_until >= clock_timestamp()
       RETURNING 1 AS ok`,
      keyParams(key),
    );
    if (marked) return null;
    // The holder let go between the two statements. Try to take the lease again.
  }
  return null;
}

/** Extend the lease. Returns nothing when another instance has taken it over. */
async function renewLease(
  key: Key,
  token: string,
  clearDirty: boolean,
): Promise<{ token: string; message_id: string | null } | undefined> {
  return sql().one<{ token: string; message_id: string | null }>(
    `UPDATE live_embeds
     SET lease_until = clock_timestamp() + make_interval(secs => $5),
         dirty = CASE WHEN $6::boolean THEN false ELSE dirty END
     WHERE ${KEY} AND lease_until = $4::timestamptz
     RETURNING lease_until::text AS token, message_id`,
    [...keyParams(key), token, LEASE_SECONDS, clearDirty],
  );
}

/** Let go, unless another instance asked for one more publish in the meantime. */
async function releaseLease(key: Key, token: string): Promise<boolean> {
  const released = await sql().one(
    `UPDATE live_embeds SET lease_until = NULL
     WHERE ${KEY} AND lease_until = $4::timestamptz AND dirty = false
     RETURNING 1 AS ok`,
    [...keyParams(key), token],
  );
  return released !== undefined;
}

async function dropLease(key: Key, token: string): Promise<void> {
  await sql().all(`UPDATE live_embeds SET lease_until = NULL WHERE ${KEY} AND lease_until = $4::timestamptz`, [
    ...keyParams(key),
    token,
  ]);
}

async function store(key: Key, messageId: string, puzzleNumber: number | null): Promise<void> {
  await sql().all(
    `INSERT INTO live_embeds (guild_id, channel_id, day, message_id, puzzle_number)
     VALUES ($1, $2, $3, $4, $5)
     ON CONFLICT (guild_id, channel_id, day) DO UPDATE SET
       message_id = EXCLUDED.message_id,
       puzzle_number = EXCLUDED.puzzle_number`,
    [...keyParams(key), messageId, puzzleNumber],
  );
}

async function fallback(
  discord: DiscordApi,
  interactionToken: string | undefined,
  payload: unknown,
  png: Uint8Array,
): Promise<void> {
  if (!interactionToken) return;
  const follow = await discord.createFollowUpFile(interactionToken, payload, png, CHANNEL_IMAGE_FILENAME);
  if (!follow.ok) logDiscordFailure("live-fallback", follow);
}

/**
 * Publish the live message for this guild, channel, and Pacific day. Only the
 * instance that holds the row's lease renders and sends. An instance that finds
 * the lease held marks the row dirty and returns, and the holder publishes once
 * more before it lets go, so the last image always matches the latest board and
 * two instances cannot both post a first message.
 */
export async function publishLiveEmbed(
  guildId: string,
  channelId: string,
  now: Date,
  interactionToken?: string,
): Promise<void> {
  const key: Key = { guildId, channelId, day: laDateString(now) };
  let token = await acquireLease(key);
  if (!token) return;
  try {
    for (let pass = 0; pass < MAX_PASSES; pass += 1) {
      // Clear dirty before the board is read. A change after this point sets it again.
      const held = await renewLease(key, token, true);
      if (!held) {
        token = null;
        return;
      }
      token = await publishOnce(key, now, held.token, interactionToken);
      if (!token) return;
      if (await releaseLease(key, token)) {
        token = null;
        return;
      }
    }
  } finally {
    if (token) await dropLease(key, token).catch(() => undefined);
  }
}

/** One render and send. Returns the current lease token, or null when the lease was lost. */
async function publishOnce(key: Key, now: Date, token: string, interactionToken?: string): Promise<string | null> {
  const board = await scoreboard(key.guildId, "today", now);
  const content = clip(playingLine(board.rows.map((row) => row.player.display_name)));
  const card: ChannelCard = { puzzleNumber: board.puzzle_number, players: panelsFromRows(board.rows) };
  let png: Uint8Array;
  try {
    png = await renderChannelImage(card);
  } catch (error) {
    console.error(error instanceof Error ? error.name : "image");
    return token;
  }
  // Check the lease again right before sending. An instance that lost it must not send an older board.
  const held = await renewLease(key, token, false);
  if (!held) return null;
  const payload = messageBody(content, board.puzzle_number);
  const discord = new DiscordApi();
  if (held.message_id) {
    const edited = await discord.editChannelFile(key.channelId, held.message_id, payload, png, CHANNEL_IMAGE_FILENAME);
    if (edited.ok) {
      await store(key, edited.id, board.puzzle_number);
      return held.token;
    }
    logDiscordFailure("live-edit", edited);
    // A failed edit leaves the previous attachment in place. Do not post a second message.
    if (!edited.missingMessage) return held.token;
  }
  const created = await discord.createChannelFile(key.channelId, payload, png, CHANNEL_IMAGE_FILENAME);
  if (!created.ok) {
    logDiscordFailure("live-post", created);
    if (created.missingPermission) await fallback(discord, interactionToken, payload, png);
    return held.token;
  }
  await store(key, created.id, board.puzzle_number);
  return held.token;
}
