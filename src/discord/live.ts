import { sql } from "../db.ts";
import { env } from "../env.ts";
import { scoreboard, type BoardRow } from "../game/boards.ts";
import { boxEmoji, MODE_LABEL } from "../modes.ts";
import { laDateString } from "../time.ts";
import { DiscordApi, logDiscordFailure } from "./api.ts";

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
  components: [{ type: 2; style: 1; label: "Play"; custom_id: "bibdle_play" }];
} {
  return {
    type: 1,
    components: [{ type: 2, style: 1, label: "Play", custom_id: "bibdle_play" }],
  };
}

function liveDescription(rows: BoardRow[]): string {
  if (rows.length === 0) return "No finished games yet.";
  return rows
    .map((row) => {
      const boxes = row.boxes.map((box) => boxEmoji(box)).join("");
      const playing = row.in_progress.length
        ? ` · playing ${row.in_progress.map((mode) => MODE_LABEL[mode]).join(", ")}`
        : "";
      return `<@${row.player.discord_user_id}> ${row.player.display_name}  ${boxes}  🔥 ${row.streak}${playing}`;
    })
    .join("\n");
}

function livePayload(title: string, description: string): unknown {
  return {
    embeds: [
      {
        title,
        description: description.slice(0, 4000),
        footer: { text: "Five daily Bible puzzles, straight from the KJV." },
      },
    ],
    components: [playButtonRow()],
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

async function fallback(discord: DiscordApi, interactionToken: string | undefined, payload: unknown): Promise<void> {
  if (!interactionToken) return;
  const follow = await discord.createFollowUp(interactionToken, payload);
  if (!follow.ok) logDiscordFailure("live-fallback", follow);
}

async function publish(guildId: string, channelId: string, now: Date, interactionToken?: string): Promise<void> {
  const board = await scoreboard(guildId, "today", now);
  const description = liveDescription(board.rows);
  const payload = livePayload(`Bibdle #${board.puzzle_number ?? "?"} · ${board.date_pt}`, description);
  const discord = new DiscordApi();
  const existing = await sql().one<{ message_id: string }>(
    `SELECT message_id FROM live_embeds WHERE guild_id = $1 AND channel_id = $2 AND day = $3`,
    [guildId, channelId, board.date_pt],
  );
  if (existing) {
    const edited = await discord.editMessage(channelId, existing.message_id, payload);
    if (edited.ok) {
      await store(guildId, channelId, board.date_pt, edited.id, board.puzzle_number);
      return;
    }
    logDiscordFailure("live-edit", edited);
    if (!edited.missingMessage) {
      if (edited.missingPermission) await fallback(discord, interactionToken, payload);
      return;
    }
  }
  const created = await discord.createMessage(channelId, payload);
  if (!created.ok) {
    logDiscordFailure("live-post", created);
    if (created.missingPermission) await fallback(discord, interactionToken, payload);
    return;
  }
  await store(guildId, channelId, board.date_pt, created.id, board.puzzle_number);
}
