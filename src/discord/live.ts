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
 * and Pacific day. Calls in the same burst share one Discord edit.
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
      await publish(guildId, channelId, now, token);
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

async function store(
  guildId: string,
  channelId: string,
  day: string,
  messageId: string,
  puzzleNumber: number | null,
): Promise<void> {
  await sql().all(
    `INSERT INTO live_embeds (guild_id, channel_id, day, message_id, puzzle_number)
     VALUES ($1, $2, $3, $4, $5)
     ON CONFLICT (guild_id, channel_id, day) DO UPDATE SET
       message_id = EXCLUDED.message_id,
       puzzle_number = EXCLUDED.puzzle_number`,
    [guildId, channelId, day, messageId, puzzleNumber],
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

async function publish(guildId: string, channelId: string, now: Date, interactionToken?: string): Promise<void> {
  const board = await scoreboard(guildId, "today", now);
  const content = clip(playingLine(board.rows.map((row) => row.player.display_name)));
  const card: ChannelCard = { puzzleNumber: board.puzzle_number, players: panelsFromRows(board.rows) };
  let png: Uint8Array;
  try {
    png = await renderChannelImage(card);
  } catch (error) {
    console.error(error instanceof Error ? error.name : "image");
    return;
  }
  const payload = messageBody(content, board.puzzle_number);
  const discord = new DiscordApi();
  const existing = await sql().one<{ message_id: string }>(
    `SELECT message_id FROM live_embeds WHERE guild_id = $1 AND channel_id = $2 AND day = $3`,
    [guildId, channelId, board.date_pt],
  );
  if (existing) {
    const edited = await discord.editChannelFile(channelId, existing.message_id, payload, png, CHANNEL_IMAGE_FILENAME);
    if (edited.ok) {
      await store(guildId, channelId, board.date_pt, edited.id, board.puzzle_number);
      return;
    }
    logDiscordFailure("live-edit", edited);
    // A failed edit leaves the previous attachment in place. Do not post a second message.
    if (!edited.missingMessage) return;
  }
  const created = await discord.createChannelFile(channelId, payload, png, CHANNEL_IMAGE_FILENAME);
  if (!created.ok) {
    logDiscordFailure("live-post", created);
    if (created.missingPermission) await fallback(discord, interactionToken, payload, png);
    return;
  }
  await store(guildId, channelId, board.date_pt, created.id, board.puzzle_number);
}
