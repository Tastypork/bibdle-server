import { guildPlayerName, noteLaunch, type PlayerRow } from "../auth/players.ts";
import { ApiError } from "../errors.ts";
import { sql } from "../db.ts";
import { DiscordApi, DiscordHttpError, logDiscordFailure } from "../discord/api.ts";
import { isDirectChannel } from "../discord/live.ts";
import { env } from "../env.ts";
import { laDateString } from "../time.ts";
import { MODE_ORDER, parseMode, type Mode } from "../modes.ts";
import { resultColor, resultFacts, resultLabel, storedResultColor } from "./scoring.ts";
import { dayShareText, gameShareText } from "./share-text.ts";
import type { Entry, Feedback } from "./types.ts";

const MAX_PNG = 4 * 1024 * 1024;

export function isPng(bytes: Uint8Array): boolean {
  return bytes.length >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47;
}

export async function shareCard(
  player: PlayerRow,
  guildId: string,
  channelId: string,
  game: string,
  bytes: Uint8Array,
  now = new Date(),
  channelType?: unknown,
) {
  if (isDirectChannel(channelType) || !guildId) return { share: "client" as const };
  if (bytes.byteLength > MAX_PNG) throw new ApiError(400, "invalid_guess", "Images must be 4 MB or smaller.");
  if (!isPng(bytes)) throw new ApiError(400, "invalid_guess", "The card must be a PNG.");
  if (!env("DISCORD_BOT_TOKEN")) throw new ApiError(500, "internal", "Something went wrong.");
  await noteLaunch(guildId, channelId);
  const text = await shareTextFor(player.id, guildId, game, now);
  const discord = new DiscordApi();
  const credit = `Shared by ${await guildPlayerName(player.id, guildId)} (<@${player.discord_user_id}>)`;
  const message = await discord.uploadMessage(channelId, `${credit}\n${text}`, bytes, "bibdle.png");
  if (!message.ok) {
    logDiscordFailure("share", message);
    if (message.missingPermission) return { share: "client" as const };
    throw new DiscordHttpError(message.status, message.code);
  }
  return { share: "bot" as const, message_id: message.id };
}

async function shareTextFor(playerId: string, guildId: string, game: string, now: Date): Promise<string> {
  const today = laDateString(now);
  if (game === "day") {
    const rows = await sql().all<{
      mode: Mode;
      status: "solved" | "missed";
      box: string | null;
      puzzle_number: number | null;
      guesses_used: number;
      correct_count: number;
    }>(
      `SELECT g.mode, g.status, g.box, g.puzzle_number,
              (SELECT count(*)::int FROM guesses q WHERE q.game_id = g.id) AS guesses_used,
              (SELECT count(*)::int FROM guesses q WHERE q.game_id = g.id AND (q.feedback->>'correct') = 'true') AS correct_count
       FROM games g
       WHERE g.player_id = $1 AND g.guild_id = $2 AND g.day = $3 AND g.status IN ('solved', 'missed')`,
      [playerId, guildId, today],
    );
    if (rows.length === 0) throw new ApiError(404, "not_found", "Finish a game before sharing.");
    const boxes = MODE_ORDER.map((mode) => {
      const row = rows.find((item) => item.mode === mode);
      if (!row) return "gray";
      return storedResultColor(row.mode, row.status, row.guesses_used, row.correct_count, row.box) ?? "gray";
    });
    return dayShareText({ puzzleNumber: rows.find((row) => row.puzzle_number !== null)?.puzzle_number ?? null, boxes });
  }
  const mode = parseMode(game);
  if (!mode) throw new ApiError(404, "not_found", "Unknown game.");
  const row = await sql().one<{ box: string; puzzle_number: number | null; id: string }>(
    `SELECT id, box, puzzle_number FROM games
     WHERE player_id = $1 AND guild_id = $2 AND mode = $3 AND day = $4 AND status IN ('solved', 'missed')`,
    [playerId, guildId, mode, today],
  );
  if (!row?.box) throw new ApiError(404, "not_found", "Finish the game before sharing.");
  const guesses = await sql().all<{ index: number; guess: string; feedback: Feedback | string }>(
    `SELECT index, guess, feedback FROM guesses WHERE game_id = $1 ORDER BY index`,
    [row.id],
  );
  const entries: Entry[] = guesses.map((guess) => ({
    index: guess.index,
    guess: guess.guess,
    feedback: typeof guess.feedback === "string" ? (JSON.parse(guess.feedback) as Feedback) : guess.feedback,
  }));
  const facts = resultFacts(mode, entries);
  const box = resultColor(facts.solved, facts.guessCount, mode);
  const result = resultLabel(mode, { status: facts.solved ? "solved" : "missed", box, points: 0 }, entries) ?? "";
  return gameShareText({ mode, puzzleNumber: row.puzzle_number, box, result, entries });
}
