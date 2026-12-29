import { attachAvatarChain, playerAvatar, playerLabel, readAvatarChain } from "../auth/names.ts";
import { sql } from "../db.ts";
import { MODE_LABEL, MODE_ORDER, type Mode } from "../modes.ts";
import { addDays, laDateString, pacificMonth, pacificWeek } from "../time.ts";
import { boardBoxGlyph, storedResultColor } from "./scoring.ts";
import { dailyStreak, type FinishedDay } from "./streaks.ts";

export type PublicPlayer = {
  discord_user_id: string;
  display_name: string;
  avatar: string | null;
};

export type BoardRow = {
  rank: number;
  player: PublicPlayer;
  boxes: string[];
  in_progress: Mode[];
  streak: number;
  days_played?: number;
  days_in_period?: number;
};

type Member = PublicPlayer & { player_id: string; joined_at: Date };
type MemberRow = {
  player_id: string;
  joined_at: Date;
  nickname: string | null;
  username: string | null;
  account_name: string;
  discord_user_id: string;
  avatar: string | null;
  guild_avatar: string | null;
};
type StoredGame = {
  player_id: string;
  day: string;
  mode: Mode;
  status: "solved" | "missed";
  box: string;
  points: number;
  guesses_used: number;
  correct_count: number;
};
type OpenGame = { player_id: string; day: string; mode: Mode };

export type Period = "today" | "week" | "month" | "all";

type Ranked = {
  player: PublicPlayer;
  points: number;
  greens: number;
  played: number;
  streak: number;
  boxes: string[];
  in_progress: Mode[];
  days_played?: number;
};

function rangeFor(period: Period, today: string): { start: string; end: string } | undefined {
  if (period === "today") return { start: today, end: today };
  if (period === "week") return pacificWeek(today);
  if (period === "month") return pacificMonth(today);
  return undefined;
}

function joinedDay(member: Member): string {
  return laDateString(member.joined_at);
}

/** The name and the avatar are chosen together, then copied onto each board row. */
function shownPlayer(guildId: string, row: MemberRow): PublicPlayer {
  const choice = playerAvatar({
    guildId,
    userId: row.discord_user_id,
    guildAvatar: row.guild_avatar,
    globalAvatar: row.avatar,
    inGuild: true,
  });
  const player: PublicPlayer = {
    discord_user_id: row.discord_user_id,
    display_name: playerLabel({
      nickname: row.nickname,
      globalName: row.account_name,
      username: row.username,
      inGuild: true,
    }),
    avatar: choice.avatar,
  };
  return attachAvatarChain(player, choice.chain);
}

function copyPlayer(source: PublicPlayer): PublicPlayer {
  const player: PublicPlayer = {
    discord_user_id: source.discord_user_id,
    display_name: source.display_name,
    avatar: source.avatar,
  };
  const chain = readAvatarChain(source);
  return chain ? attachAvatarChain(player, chain) : player;
}

async function loadGuild(guildId: string) {
  const rows = await sql().all<MemberRow>(
    `SELECT m.player_id, m.joined_at, m.nickname, m.guild_avatar,
            p.discord_user_id, p.display_name AS account_name, p.username, p.avatar
     FROM memberships m
     JOIN players p ON p.id = m.player_id
     WHERE m.guild_id = $1 AND m.active = true`,
    [guildId],
  );
  const members: Member[] = rows.map((row) =>
    Object.assign(shownPlayer(guildId, row), { player_id: row.player_id, joined_at: row.joined_at }),
  );
  const games = (
    await sql().all<StoredGame>(
      `SELECT g.player_id, g.day::text AS day, g.mode, g.status, g.box, g.points,
              (SELECT count(*)::int FROM guesses q WHERE q.game_id = g.id) AS guesses_used,
              (SELECT count(*)::int FROM guesses q WHERE q.game_id = g.id AND (q.feedback->>'correct') = 'true') AS correct_count
       FROM games g
       JOIN memberships m ON m.player_id = g.player_id AND m.guild_id = g.guild_id AND m.active = true
       WHERE g.guild_id = $1 AND g.status IN ('solved', 'missed')`,
      [guildId],
    )
  ).map(paintStored);
  const open = await sql().all<OpenGame>(
    `SELECT g.player_id, g.day::text AS day, g.mode
     FROM games g
     JOIN memberships m ON m.player_id = g.player_id AND m.guild_id = g.guild_id AND m.active = true
     WHERE g.guild_id = $1 AND g.status = 'open'`,
    [guildId],
  );
  return { members, games, open };
}

function paintStored(game: StoredGame): StoredGame {
  const box = storedResultColor(game.mode, game.status, game.guesses_used, game.correct_count, game.box);
  return box ? { ...game, box } : game;
}

function gamesFor(member: Member, games: StoredGame[]): StoredGame[] {
  const start = joinedDay(member);
  return games.filter((game) => game.player_id === member.player_id && game.day >= start);
}

function boxesOn(day: string, games: StoredGame[], open: OpenGame[]): { boxes: string[]; in_progress: Mode[] } {
  const boxes = MODE_ORDER.map((mode) => games.find((game) => game.mode === mode && game.day === day)?.box ?? "gray");
  const in_progress = MODE_ORDER.filter((mode) => open.some((game) => game.mode === mode && game.day === day));
  return { boxes, in_progress };
}

function currentStreak(games: StoredGame[], today: string): number {
  const finished: FinishedDay[] = games.map((game) => ({
    day: game.day,
    mode: game.mode,
    status: game.status,
    box: game.box,
  }));
  return dailyStreak(finished, today).current;
}

function rankRows(rows: Ranked[]): BoardRow[] {
  rows.sort(
    (a, b) =>
      b.points - a.points ||
      b.greens - a.greens ||
      b.played - a.played ||
      b.streak - a.streak ||
      a.player.display_name.localeCompare(b.player.display_name),
  );
  let rank = 1;
  return rows.map((row, index) => {
    if (index > 0) {
      const previous = rows[index - 1];
      const tied =
        previous.points === row.points &&
        previous.greens === row.greens &&
        previous.played === row.played &&
        previous.streak === row.streak;
      if (!tied) rank = index + 1;
    }
    return {
      rank,
      player: row.player,
      boxes: row.boxes,
      in_progress: row.in_progress,
      streak: row.streak,
      ...(row.days_played !== undefined ? { days_played: row.days_played, days_in_period: 7 } : {}),
    };
  });
}

export async function leaderboard(guildId: string, period: Period, now = new Date()) {
  const today = laDateString(now);
  const range = rangeFor(period, today);
  const { members, games, open } = await loadGuild(guildId);
  const ranked: Ranked[] = [];
  for (const member of members) {
    const visible = gamesFor(member, games);
    const periodGames = visible.filter((game) => !range || (game.day >= range.start && game.day <= range.end));
    if (periodGames.length === 0) continue;
    const days = new Set(periodGames.map((game) => game.day));
    ranked.push({
      player: copyPlayer(member),
      points: periodGames.reduce((sum, game) => sum + game.points, 0),
      greens: periodGames.filter((game) => game.box === "green").length,
      played: periodGames.length,
      streak: currentStreak(visible, today),
      ...boxesOn(today, visible, open.filter((game) => game.player_id === member.player_id)),
      ...(period === "week" ? { days_played: days.size } : {}),
    });
  }
  return { period, date_pt: today, rows: rankRows(ranked) };
}

/**
 * The live board's players, in the order they joined this window. Unlike the
 * guild scoreboard, someone with no finished game still gets a row of boxes.
 */
export async function windowBoard(guildId: string, playerIds: readonly string[], now = new Date()) {
  const today = laDateString(now);
  const puzzle = await sql().one<{ puzzle_number: number | null }>(
    `SELECT puzzle_number FROM puzzles WHERE day = $1 AND puzzle_number IS NOT NULL LIMIT 1`,
    [today],
  );
  const unique = [...new Set(playerIds)];
  if (unique.length === 0) {
    return { day: "today" as const, date_pt: today, puzzle_number: puzzle?.puzzle_number ?? null, rows: [] as BoardRow[] };
  }
  const people = await sql().all<MemberRow>(
    `SELECT p.id AS player_id, COALESCE(m.joined_at, p.created_at) AS joined_at, m.nickname, m.guild_avatar,
            p.discord_user_id, p.display_name AS account_name, p.username, p.avatar
     FROM players p
     LEFT JOIN memberships m ON m.player_id = p.id AND m.guild_id = $1 AND m.active = true
     WHERE p.id = ANY($2::uuid[])`,
    [guildId, unique],
  );
  const byId = new Map(people.map((person) => [person.player_id, person]));
  const games = (
    await sql().all<StoredGame>(
      `SELECT player_id, day::text AS day, mode, status, box, points,
              (SELECT count(*)::int FROM guesses q WHERE q.game_id = games.id) AS guesses_used,
              (SELECT count(*)::int FROM guesses q WHERE q.game_id = games.id AND (q.feedback->>'correct') = 'true') AS correct_count
       FROM games
       WHERE guild_id = $1 AND player_id = ANY($2::uuid[]) AND status IN ('solved', 'missed')`,
      [guildId, unique],
    )
  ).map(paintStored);
  const open = await sql().all<OpenGame>(
    `SELECT player_id, day::text AS day, mode
     FROM games
     WHERE guild_id = $1 AND player_id = ANY($2::uuid[]) AND status = 'open'`,
    [guildId, unique],
  );
  const rows: BoardRow[] = [];
  unique.forEach((playerId, index) => {
    const member = byId.get(playerId);
    if (!member) return;
    const visible = gamesFor(
      { ...member, display_name: member.account_name, joined_at: member.joined_at },
      games.filter((game) => game.player_id === playerId),
    );
    const theirs = open.filter((game) => game.player_id === playerId);
    rows.push({
      rank: index + 1,
      player: shownPlayer(guildId, member),
      streak: currentStreak(visible, today),
      ...boxesOn(today, visible, theirs),
    });
  });
  return { day: "today" as const, date_pt: today, puzzle_number: puzzle?.puzzle_number ?? null, rows };
}

export async function scoreboard(guildId: string, which: "today" | "yesterday", now = new Date()) {
  const today = laDateString(now);
  const day = which === "today" ? today : addDays(today, -1);
  const { members, games, open } = await loadGuild(guildId);
  const puzzle = await sql().one<{ puzzle_number: number | null }>(
    `SELECT puzzle_number FROM puzzles WHERE day = $1 AND puzzle_number IS NOT NULL LIMIT 1`,
    [day],
  );
  const ranked: Ranked[] = [];
  for (const member of members) {
    const visible = gamesFor(member, games);
    const dayGames = visible.filter((game) => game.day === day);
    if (dayGames.length === 0) continue;
    ranked.push({
      player: copyPlayer(member),
      points: dayGames.reduce((sum, game) => sum + game.points, 0),
      greens: dayGames.filter((game) => game.box === "green").length,
      played: dayGames.length,
      streak: currentStreak(visible, today),
      ...boxesOn(day, visible, open.filter((game) => game.player_id === member.player_id)),
    });
  }
  return {
    day: which,
    date_pt: day,
    puzzle_number: puzzle?.puzzle_number ?? null,
    rows: rankRows(ranked),
  };
}

export function formatRows(rows: BoardRow[], options?: { hideRank?: boolean; showDays?: boolean }): string {
  if (rows.length === 0) return "Nobody has finished a game for that board yet.";
  return rows
    .map((row) => {
      const boxes = row.boxes.map((box, index) => boardBoxGlyph(MODE_ORDER[index] ?? "classic", box)).join("");
      const playing = row.in_progress.length ? ` · playing ${row.in_progress.map((mode) => MODE_LABEL[mode]).join(", ")}` : "";
      const days = options?.showDays && row.days_played !== undefined ? ` ${row.days_played}/7` : "";
      const rank = options?.hideRank ? "" : `#${row.rank} `;
      return `${rank}${row.player.display_name}  ${boxes}${days}  🔥 ${row.streak}${playing}`;
    })
    .join("\n");
}

export async function serverStreak(guildId: string, today: string): Promise<number> {
  const rows = await sql().all<{ day: string; joined_at: Date }>(
    `SELECT g.day::text AS day, m.joined_at
     FROM games g
     JOIN memberships m ON m.player_id = g.player_id AND m.guild_id = g.guild_id AND m.active = true
     WHERE g.guild_id = $1 AND g.status IN ('solved', 'missed')`,
    [guildId],
  );
  const played = new Set<string>();
  for (const row of rows) {
    if (row.day >= laDateString(row.joined_at)) played.add(row.day);
  }
  const games: FinishedDay[] = [...played].map((day) => ({ day, mode: "classic", status: "solved", box: "green" }));
  return dailyStreak(games, today).current;
}
