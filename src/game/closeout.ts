import { sql, tx } from "../db.ts";
import { env } from "../env.ts";
import { DiscordApi, DiscordHttpError, logDiscordFailure } from "../discord/api.ts";
import { CHANNEL_IMAGE_FILENAME, channelTitle, renderChannelImage, type ChannelCard } from "../discord/channel-image.ts";
import { panelsFromRows, playButtonRow } from "../discord/live.ts";
import { playerFacingName } from "../content/character-pool.ts";
import { ensureImported } from "../content/import.ts";
import { MODE_LABEL, MODE_ORDER, type Mode } from "../modes.ts";
import { laDateString, laHour } from "../time.ts";
import { scoreGame } from "./scoring.ts";
import { asPayload } from "./service.ts";
import type { Entry, Feedback, PuzzlePayload } from "./types.ts";
import { formatRows, scoreboard, serverStreak } from "./boards.ts";

type OpenGame = {
  id: string;
  mode: Mode;
  snapshot: PuzzlePayload | string;
};

/**
 * Scheduled at 07:00 and 08:00 UTC. Only the invocation that lands on
 * midnight in America/Los_Angeles opens the database. The other returns
 * immediately so a sleeping database is not woken twice.
 */
export async function runScheduledCloseOut(now = new Date()): Promise<{ acted: boolean; summarized: number }> {
  if (laHour(now) !== 0) return { acted: false, summarized: 0 };
  return closeOpenGames(now);
}

export async function closeOpenGames(now: Date): Promise<{ acted: boolean; summarized: number }> {
  await ensureImported();
  const today = laDateString(now);
  await tx(async (db) => {
    await db.all(
      `DELETE FROM games g
       WHERE g.status = 'open'
         AND g.day < $1::date
         AND NOT EXISTS (SELECT 1 FROM guesses q WHERE q.game_id = g.id)`,
      [today],
    );
    const open = await db.all<OpenGame>(
      `SELECT id, mode, snapshot FROM games WHERE status = 'open' AND day < $1::date FOR UPDATE`,
      [today],
    );
    for (const game of open) {
      const rows = await db.all<{ index: number; guess: string; feedback: Feedback | string }>(
        `SELECT index, guess, feedback FROM guesses WHERE game_id = $1 ORDER BY index`,
        [game.id],
      );
      const entries: Entry[] = rows.map((row) => ({
        index: row.index,
        guess: row.guess,
        feedback: typeof row.feedback === "string" ? (JSON.parse(row.feedback) as Feedback) : row.feedback,
      }));
      const outcome = scoreGame(game.mode, entries, true);
      await db.all(
        `UPDATE games
         SET status = $2, box = $3, points = $4, finished_at = $5, closed_by_reset = true
         WHERE id = $1`,
        [game.id, outcome.status, outcome.box, outcome.points, now.toISOString()],
      );
    }
  });
  const summarized = await postDueSummaries(today);
  return { acted: true, summarized };
}

async function postDueSummaries(today: string): Promise<number> {
  const days = await sql().all<{ day: string }>(
    `SELECT DISTINCT day::text AS day FROM games
     WHERE status IN ('solved', 'missed') AND day < $1::date
     ORDER BY day`,
    [today],
  );
  const guilds = await sql().all<{
    guild_id: string;
    last_launch_channel_id: string | null;
    previous_launch_channel_id: string | null;
  }>(`SELECT guild_id, last_launch_channel_id, previous_launch_channel_id FROM guilds`);
  let posted = 0;
  for (const day of days) {
    for (const guild of guilds) {
      const board = await scoreboard(guild.guild_id, "today", atLaNoon(day.day));
      if (board.rows.length === 0) {
        await sql().all(
          `INSERT INTO summary_posts (guild_id, day, puzzle_number, status)
           VALUES ($1, $2, $3, 'skipped')
           ON CONFLICT (guild_id, day) DO NOTHING`,
          [guild.guild_id, day.day, board.puzzle_number],
        );
        continue;
      }
      const claimed = await sql().one(
        `INSERT INTO summary_posts (guild_id, day, puzzle_number, status)
         VALUES ($1, $2, $3, 'claimed')
         ON CONFLICT (guild_id, day) DO NOTHING
         RETURNING guild_id`,
        [guild.guild_id, day.day, board.puzzle_number],
      );
      if (!claimed) continue;
      const text = await summaryBody(guild.guild_id, day.day, board.rows, board.puzzle_number);
      const card: ChannelCard = { puzzleNumber: board.puzzle_number, players: panelsFromRows(board.rows) };
      const postedTo = await postSummary(guild.last_launch_channel_id, guild.previous_launch_channel_id, text, card);
      if (postedTo.messageId) {
        await sql().all(
          `UPDATE summary_posts
           SET status = 'posted', channel_id = $3, message_id = $4, puzzle_number = $5, posted_at = now()
           WHERE guild_id = $1 AND day = $2`,
          [guild.guild_id, day.day, postedTo.channelId, postedTo.messageId, board.puzzle_number],
        );
        posted += 1;
        continue;
      }
      if (postedTo.denied) {
        await sql().all(
          `UPDATE summary_posts SET status = 'skipped', puzzle_number = $3 WHERE guild_id = $1 AND day = $2 AND status = 'claimed'`,
          [guild.guild_id, day.day, board.puzzle_number],
        );
        continue;
      }
      await sql().all(`DELETE FROM summary_posts WHERE guild_id = $1 AND day = $2 AND status = 'claimed'`, [
        guild.guild_id,
        day.day,
      ]);
    }
  }
  return posted;
}

function atLaNoon(day: string): Date {
  const [year, month, date] = day.split("-").map(Number);
  return new Date(Date.UTC(year, month - 1, date, 20, 0, 0));
}

export async function summaryBody(
  guildId: string,
  day: string,
  rows: Awaited<ReturnType<typeof scoreboard>>["rows"],
  puzzleNumber: number | null,
): Promise<string> {
  const answers = await answerLines(day);
  const streak = await serverStreak(guildId, day);
  const lines = [
    `Bibdle #${puzzleNumber ?? "?"} · ${day}`,
    `Server streak: 🔥 ${streak}`,
    "",
    formatRows(rows),
    "",
    "Yesterday's answers",
    ...answers,
  ];
  return clip(lines.join("\n"));
}

async function answerLines(day: string): Promise<string[]> {
  const puzzles = await sql().all<{ mode: Mode; payload: PuzzlePayload | string }>(
    `SELECT mode, payload FROM puzzles WHERE day = $1`,
    [day],
  );
  const byMode = new Map(puzzles.map((puzzle) => [puzzle.mode, asPayload(puzzle.payload)]));
  return MODE_ORDER.map((mode) => {
    const payload = byMode.get(mode);
    return `${MODE_LABEL[mode]}: ${payload ? answerText(payload) : "No puzzle"}`;
  });
}

function answerText(payload: PuzzlePayload): string {
  if (payload.kind === "classic") return payload.displayName?.trim() || playerFacingName(payload.characterId, payload.name);
  if (payload.kind === "emoji") return playerFacingName(payload.characterId, payload.name);
  if (payload.kind === "quote") {
    const name = payload.displayName?.trim() || playerFacingName(payload.speakerId, payload.speakerName);
    return `${name} (${payload.ref})`;
  }
  if (payload.kind === "verse") return payload.ref;
  return payload.rounds.map((round) => `${round.source === "scripture" ? round.attribution : round.attribution}`).join(" · ");
}

function clip(text: string): string {
  if (text.length <= 1900) return text;
  return `${text.slice(0, 1850)}\n…`;
}

async function postSummary(
  channel: string | null,
  previous: string | null,
  content: string,
  card: ChannelCard,
): Promise<{ messageId?: string; channelId?: string; denied: boolean }> {
  if (!env("DISCORD_BOT_TOKEN")) return { denied: false };
  let png: Uint8Array;
  try {
    png = await renderChannelImage(card);
  } catch (error) {
    console.error(error instanceof Error ? error.name : "image");
    return { denied: false };
  }
  const discord = new DiscordApi();
  const payload = {
    content,
    embeds: [],
    components: [playButtonRow()],
    attachments: [{ description: channelTitle(card.puzzleNumber) }],
  };
  const tried = new Set<string>();
  let denied = false;
  for (const target of [channel, previous]) {
    if (!target || tried.has(target)) continue;
    tried.add(target);
    try {
      const message = await discord.createChannelFile(target, payload, png, CHANNEL_IMAGE_FILENAME);
      if (message.ok) return { messageId: message.id, channelId: target, denied: false };
      logDiscordFailure("recap", message);
      if (message.missingPermission || message.status === 404 || message.code === 10003) {
        denied = true;
        continue;
      }
      return { denied: false };
    } catch (error) {
      const status = error instanceof DiscordHttpError ? error.status : 0;
      const code = error instanceof DiscordHttpError ? error.code : undefined;
      logDiscordFailure("recap", { status, code });
      return { denied: false };
    }
  }
  return { denied };
}
