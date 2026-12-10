import { readAvatarChain } from "../auth/names.ts";
import { sql } from "../db.ts";
import { env } from "../env.ts";
import { windowBoard, type BoardRow } from "../game/boards.ts";
import { MODE_ORDER, type Mode } from "../modes.ts";
import { laDateString } from "../time.ts";
import { DiscordApi, logDiscordFailure, type BotMessageResult } from "./api.ts";
import { sanitizeDiscordMessage } from "./error-detail.ts";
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
  /** Player whose activity is being published. Omitted when nothing new arrived. */
  playerId?: string;
};

type Arrival = { playerId: string };

type Job = {
  timer: ReturnType<typeof setTimeout> | null;
  running: boolean;
  again: boolean;
  now: Date;
  interactionToken?: string;
  arrivals: Arrival[];
  waiters: Array<() => void>;
};

const jobs = new Map<string, Job>();
/** Players waiting to be drawn on the next send, even if their debounce job already ended. */
const pendingArrivals = new Map<string, string[]>();
let debounceMs = 50;

function arrivalKey(guildId: string, channelId: string, day: string): string {
  return `${guildId}\0${channelId}\0${day}`;
}

function noteArrival(guildId: string, channelId: string, day: string, playerId: string): void {
  const key = arrivalKey(guildId, channelId, day);
  const list = pendingArrivals.get(key) ?? [];
  if (!list.includes(playerId)) list.push(playerId);
  pendingArrivals.set(key, list);
}

function peekArrivals(key: Key): string[] {
  return pendingArrivals.get(arrivalKey(key.guildId, key.channelId, key.day)) ?? [];
}

function dropArrivals(key: Key, playerIds: readonly string[]): void {
  const mapKey = arrivalKey(key.guildId, key.channelId, key.day);
  const list = pendingArrivals.get(mapKey);
  if (!list) return;
  const drop = new Set(playerIds);
  const next = list.filter((playerId) => !drop.has(playerId));
  if (next.length === 0) pendingArrivals.delete(mapKey);
  else pendingArrivals.set(mapKey, next);
}

export function setLiveEmbedDebounce(ms: number): void {
  debounceMs = Math.max(0, ms);
}

export function resetLiveEmbedQueue(): void {
  for (const job of jobs.values()) {
    if (job.timer) clearTimeout(job.timer);
  }
  jobs.clear();
  pendingArrivals.clear();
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
    const chain = readAvatarChain(row.player);
    return {
      discordUserId: row.player.discord_user_id,
      avatarUrl: row.player.avatar,
      ...(chain ? { avatarChain: chain } : {}),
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
    job = { timer: null, running: false, again: false, now, interactionToken: options.interactionToken, arrivals: [], waiters: [] };
    jobs.set(key, job);
  }
  job.now = now;
  if (options.interactionToken) job.interactionToken = options.interactionToken;
  if (options.playerId && !job.arrivals.some((arrival) => arrival.playerId === options.playerId)) {
    job.arrivals.push({ playerId: options.playerId });
    noteArrival(guildId, channelId, day, options.playerId);
  }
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
      await publishLiveEmbed(
        guildId,
        channelId,
        now,
        token,
        () => jobs.get(key)?.now ?? now,
        () => jobs.get(key)?.arrivals.map((arrival) => arrival.playerId) ?? [],
      );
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
/**
 * A play this long after the current board was posted starts a new message.
 * Edits do not restart the clock. Elapsed is checked when the update is sent.
 */
export const BOARD_REPOST_AFTER_MINUTES = 10;
const REPOST_AFTER_MS = BOARD_REPOST_AFTER_MINUTES * 60_000;

/** True when the current board is missing a post time or is at least 10 minutes old. */
export function boardIsDue(createdAt: Date | string | null | undefined, now: Date): boolean {
  if (createdAt == null) return true;
  const at = createdAt instanceof Date ? createdAt.getTime() : Date.parse(String(createdAt));
  if (!Number.isFinite(at)) return true;
  return now.getTime() - at >= REPOST_AFTER_MS;
}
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
type Held = { token: string; message_id: string | null; created_at: Date | string | null };

async function renewLease(key: Key, token: string, clearDirty: boolean): Promise<Held | undefined> {
  return sql().one<Held>(
    `UPDATE live_embeds
     SET lease_until = clock_timestamp() + make_interval(secs => $5),
         dirty = CASE WHEN $6::boolean THEN false ELSE dirty END
     WHERE ${KEY} AND lease_until = $4::timestamptz
     RETURNING lease_until::text AS token, message_id, created_at`,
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

/** Remember an edit. created_at stays at the time the current message was posted. */
async function storeEdit(key: Key, messageId: string, puzzleNumber: number | null): Promise<void> {
  await sql().all(
    `UPDATE live_embeds SET message_id = $4, puzzle_number = $5 WHERE ${KEY}`,
    [...keyParams(key), messageId, puzzleNumber],
  );
}

/** Remember a new board. created_at is this post, not a later edit. */
async function storeCreate(key: Key, messageId: string, puzzleNumber: number | null, createdAt: Date): Promise<void> {
  await sql().all(
    `INSERT INTO live_embeds (guild_id, channel_id, day, message_id, puzzle_number, created_at)
     VALUES ($1, $2, $3, $4, $5, $6)
     ON CONFLICT (guild_id, channel_id, day) DO UPDATE SET
       message_id = EXCLUDED.message_id,
       puzzle_number = EXCLUDED.puzzle_number,
       created_at = EXCLUDED.created_at`,
    [...keyParams(key), messageId, puzzleNumber, createdAt.toISOString()],
  );
}

type LiveOp = "create" | "edit" | "fallback";

async function recordLive(key: Key, op: LiveOp, result: BotMessageResult): Promise<void> {
  const ok = result.ok;
  const status = result.ok ? 200 : result.status;
  const code = result.ok ? null : (result.code ?? null);
  const message = result.ok ? null : sanitizeDiscordMessage(result.message, [env("DISCORD_BOT_TOKEN") ?? ""]);
  try {
    await sql().all(
      `UPDATE live_embeds SET
         last_op = $4,
         last_http_status = $5,
         last_discord_code = $6,
         last_discord_message = $7,
         last_at = clock_timestamp(),
         ok_count = ok_count + CASE WHEN $8::boolean THEN 1 ELSE 0 END,
         fail_count = fail_count + CASE WHEN $8::boolean THEN 0 ELSE 1 END
       WHERE ${KEY}`,
      [...keyParams(key), op, status, code, message, ok],
    );
  } catch (error) {
    console.error(error instanceof Error ? error.name : "live-status");
  }
}

/**
 * Publish the live board for this guild, channel, and Pacific day. Only the
 * instance that holds the row's lease renders and sends. An instance that finds
 * the lease held marks the row dirty and returns, and the holder publishes once
 * more before it lets go, so two instances cannot both post a first message or
 * both post a fresh board when the 10-minute window expires.
 * The current message is edited until it is {@link BOARD_REPOST_AFTER_MINUTES}
 * old, measured from created_at at send time. A new post leaves the previous
 * Discord message in place.
 */
export async function publishLiveEmbed(
  guildId: string,
  channelId: string,
  now: Date,
  interactionToken?: string,
  readNow?: () => Date,
  readPlayers?: () => readonly string[],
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
      token = await publishOnce(key, now, held.token, interactionToken, readNow, readPlayers);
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
function queuedPlayers(key: Key): string[] {
  const job = jobs.get(`${key.guildId}\0${key.channelId}\0${key.day}`);
  return job?.arrivals.map((arrival) => arrival.playerId) ?? [];
}

async function windowIds(key: Key): Promise<string[]> {
  const rows = await sql().all<{ player_id: string }>(
    `SELECT player_id FROM live_board_players
     WHERE guild_id = $1 AND channel_id = $2 AND day = $3
     ORDER BY ordinal, player_id`,
    keyParams(key),
  );
  return rows.map((row) => row.player_id);
}

/** A new window keeps only the players in this send, in arrival order. */
async function replaceWindow(key: Key, playerIds: readonly string[]): Promise<void> {
  await sql().all(`DELETE FROM live_board_players WHERE guild_id = $1 AND channel_id = $2 AND day = $3`, keyParams(key));
  let ordinal = 0;
  for (const playerId of playerIds) {
    ordinal += 1;
    await sql().all(
      `INSERT INTO live_board_players (guild_id, channel_id, day, player_id, ordinal)
       VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (guild_id, channel_id, day, player_id) DO NOTHING`,
      [...keyParams(key), playerId, ordinal],
    );
  }
}

/** The URL chosen for each player, the same one the scoreboard row stores. */
async function storeWindowAvatars(key: Key, rows: readonly BoardRow[]): Promise<void> {
  try {
    for (const row of rows) {
      await sql().all(
        `UPDATE live_board_players AS b
         SET avatar = $4
         FROM players AS p
         WHERE b.guild_id = $1 AND b.channel_id = $2 AND b.day = $3
           AND b.player_id = p.id AND p.discord_user_id = $5`,
        [...keyParams(key), row.player.avatar, row.player.discord_user_id],
      );
    }
  } catch (error) {
    console.error(error instanceof Error ? error.name : "avatar");
  }
}

/** An edit adds anyone who was not already on this board, after the people already listed. */
async function addWindow(key: Key, playerIds: readonly string[]): Promise<void> {
  const current = await sql().one<{ max: number | string }>(
    `SELECT COALESCE(max(ordinal), 0)::int AS max FROM live_board_players
     WHERE guild_id = $1 AND channel_id = $2 AND day = $3`,
    keyParams(key),
  );
  let ordinal = Number(current?.max ?? 0);
  for (const playerId of playerIds) {
    ordinal += 1;
    await sql().all(
      `INSERT INTO live_board_players (guild_id, channel_id, day, player_id, ordinal)
       VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (guild_id, channel_id, day, player_id) DO NOTHING`,
      [...keyParams(key), playerId, ordinal],
    );
  }
}

async function publishOnce(
  key: Key,
  now: Date,
  token: string,
  interactionToken: string | undefined,
  readNow?: () => Date,
  readPlayers?: () => readonly string[],
): Promise<string | null> {
  // The clock and the batch are read when the message is sent, after debounce.
  const sentAt = readNow?.() ?? now;
  const batch = [...new Set([...(readPlayers?.() ?? []), ...queuedPlayers(key), ...peekArrivals(key)])];
  const held = await renewLease(key, token, false);
  if (!held) return null;
  const fresh = !held.message_id || boardIsDue(held.created_at, sentAt);
  if (fresh) await replaceWindow(key, batch);
  else await addWindow(key, batch);
  const board = await windowBoard(key.guildId, await windowIds(key), sentAt);
  await storeWindowAvatars(key, board.rows);
  const content = clip(playingLine(board.rows.map((row) => row.player.display_name)));
  const card: ChannelCard = { puzzleNumber: board.puzzle_number, players: panelsFromRows(board.rows) };
  let png: Uint8Array;
  try {
    png = await renderChannelImage(card);
  } catch (error) {
    console.error(error instanceof Error ? error.name : "image");
    return held.token;
  }
  const still = await renewLease(key, held.token, false);
  if (!still) return null;
  const payload = messageBody(content, board.puzzle_number);
  const discord = new DiscordApi();
  if (still.message_id && !fresh) {
    const edited = await discord.editChannelFile(key.channelId, still.message_id, payload, png, CHANNEL_IMAGE_FILENAME);
    await recordLive(key, "edit", edited);
    if (edited.ok) {
      await storeEdit(key, edited.id, board.puzzle_number);
      dropArrivals(key, batch);
      return still.token;
    }
    logDiscordFailure("live-edit", edited);
    if (edited.missingPermission && interactionToken) {
      const hook = await discord.editFollowUpFile(interactionToken, still.message_id, payload, png, CHANNEL_IMAGE_FILENAME);
      await recordLive(key, "edit", hook);
      if (hook.ok) {
        await storeEdit(key, hook.id, board.puzzle_number);
        dropArrivals(key, batch);
        return still.token;
      }
      logDiscordFailure("live-edit", hook);
    }
    // A failed edit leaves the previous message in place. A deleted message is posted again below.
    if (!edited.missingMessage) return still.token;
  }
  const created = await discord.createChannelFile(key.channelId, payload, png, CHANNEL_IMAGE_FILENAME);
  await recordLive(key, "create", created);
  if (!created.ok) {
    logDiscordFailure("live-post", created);
    if (created.missingPermission && interactionToken) {
      const follow = await discord.createFollowUpFile(interactionToken, payload, png, CHANNEL_IMAGE_FILENAME);
      await recordLive(key, "fallback", follow);
      if (follow.ok) {
        await storeCreate(key, follow.id, board.puzzle_number, sentAt);
        dropArrivals(key, batch);
      }
      else logDiscordFailure("live-fallback", follow);
    }
    return still.token;
  }
  await storeCreate(key, created.id, board.puzzle_number, sentAt);
  dropArrivals(key, batch);
  return still.token;
}
