import { newSession, readToken, type SessionClaims } from "../auth/tokens.ts";
import { playerLabel, readMemberName } from "../auth/names.ts";
import { avatarHash, globalAvatarUrl } from "../discord/avatar-url.ts";
import { ensureMembership, markHelpSeen, noteLaunch, rememberAccountName, upsertPlayer, type PlayerRow } from "../auth/players.ts";
import { bookGuessList } from "../content/books.ts";
import { publicCharacterGuessList } from "../content/character-pool.ts";
import { contentHashOf } from "../content/guess-list.ts";
import { ensureImported } from "../content/import.ts";
import { ensureCommandsRegistered } from "../discord/register.ts";
import { databaseUrl, postgresConfig, sql } from "../db.ts";
import { DiscordApi, DiscordHttpError } from "../discord/api.ts";
import { handleInteraction } from "../discord/interactions.ts";
import { isDirectChannel, refreshLiveEmbed } from "../discord/live.ts";
import { env, requireEnv } from "../env.ts";
import { ApiError, DbNotConfiguredError } from "../errors.ts";
import { apiError, json } from "../http.ts";
import { leaderboard, scoreboard } from "../game/boards.ts";
import { practiceGuess, nextPractice } from "../game/practice.ts";
import { dayIsComplete, dayState, getGame, submitGuess } from "../game/service.ts";
import { dailyPortrait, practicePortrait } from "../portraits.ts";
import { isPng, shareCard } from "../game/share.ts";
import { healthReport } from "../health.ts";
import { parseMode, type Mode } from "../modes.ts";
import { guessLimiter } from "../rate-limit.ts";
const MAX_PNG = 4 * 1024 * 1024;

export type RequestContext = {
  waitUntil?: (promise: Promise<unknown>) => void;
  /** Netlify function context.deploy. Missing values fail closed and do not register. */
  deploy?: { context?: string; id?: string };
};

export async function handleRequest(request: Request, context: RequestContext = {}): Promise<Response> {
  try {
    return await route(request, context);
  } catch (error) {
    if (error instanceof ApiError) return apiError(error);
    const code = typeof error === "object" && error && "code" in error ? String((error as { code: unknown }).code) : "";
    console.error(error instanceof Error ? error.name : "error", code);
    return json({ error: { code: "internal", message: "Something went wrong." } }, 500);
  }
}

async function route(request: Request, context: RequestContext): Promise<Response> {
  const url = new URL(request.url);
  const path = url.pathname.replace(/\/+$/, "") || "/";
  if (path === "/api/interactions") return handleInteraction(request, context.waitUntil, context.deploy);
  if (path === "/api/health") {
    if (request.method !== "GET") return methodNotAllowed();
    return json(await healthReport(context.deploy));
  }
  const configuredUrl = databaseUrl();
  if (!configuredUrl) throw new DbNotConfiguredError();
  postgresConfig(configuredUrl);
  await ensureCommandsRegistered(context.deploy);
  await ensureImported();

  if (path === "/api/auth/discord" && request.method === "POST") return authDiscord(request);
  if (path === "/api/day" && request.method === "GET") return getDay(request, url);
  if (path === "/api/help-seen" && request.method === "POST") return postHelp(request);
  if (path === "/api/guess-list" && request.method === "GET") return guessManifest();
  if (path === "/api/share" && request.method === "POST") return postShare(request);
  if (path === "/api/scoreboard" && request.method === "GET") return getScoreboard(request, url);
  if (path === "/api/leaderboard" && request.method === "GET") return getLeaderboard(request, url);

  const guessList = match(path, "/api/guess-list/:hash");
  if (guessList && request.method === "GET") return guessFile(guessList.hash);
  const practiceImage = match(path, "/api/practice/:game/portrait");
  if (practiceImage && request.method === "GET") {
    return practicePortrait(modeOr404(practiceImage.game), url.searchParams.get("practice_id") ?? "");
  }
  const practiceNext = match(path, "/api/practice/:game/next");
  if (practiceNext && request.method === "POST") return postPracticeNext(request, practiceNext.game);
  const practiceTurn = match(path, "/api/practice/:game/guess");
  if (practiceTurn && request.method === "POST") return postPracticeGuess(request, practiceTurn.game);
  const gameImage = match(path, "/api/game/:game/portrait");
  if (gameImage && request.method === "GET") return getGamePortrait(request, url, gameImage.game);
  const guess = match(path, "/api/game/:game/guess");
  if (guess && request.method === "POST") return postGuess(request, guess.game, context);
  const game = match(path, "/api/game/:game");
  if (game && request.method === "GET") return getOneGame(request, url, game.game);

  if (
    path === "/api/auth/discord" ||
    path === "/api/day" ||
    path === "/api/help-seen" ||
    path === "/api/guess-list" ||
    path === "/api/share" ||
    path === "/api/scoreboard" ||
    path === "/api/leaderboard" ||
    guessList ||
    practiceImage ||
    practiceNext ||
    practiceTurn ||
    gameImage ||
    guess ||
    game
  ) {
    return methodNotAllowed();
  }
  return json({ error: { code: "not_found", message: "Not found." } }, 404);
}

function methodNotAllowed(): Response {
  return json({ error: { code: "not_found", message: "Method not allowed." } }, 405);
}

function match(path: string, pattern: string): Record<string, string> | undefined {
  const left = path.split("/").filter(Boolean);
  const right = pattern.split("/").filter(Boolean);
  if (left.length !== right.length) return undefined;
  const params: Record<string, string> = {};
  for (let index = 0; index < right.length; index += 1) {
    if (right[index].startsWith(":")) params[right[index].slice(1)] = decodeURIComponent(left[index]);
    else if (right[index] !== left[index]) return undefined;
  }
  return params;
}

async function readJson(request: Request): Promise<Record<string, unknown>> {
  try {
    const body = (await request.json()) as unknown;
    if (!body || typeof body !== "object" || Array.isArray(body)) return {};
    return body as Record<string, unknown>;
  } catch {
    throw new ApiError(400, "invalid_guess", "The request body must be JSON.");
  }
}

function stringField(url: URL, body: Record<string, unknown> | undefined, name: string): string | undefined {
  const query = url.searchParams.get(name);
  if (query) return query;
  const value = body?.[name];
  return typeof value === "string" ? value : undefined;
}

async function requirePlayer(request: Request): Promise<{ session: SessionClaims; player: PlayerRow }> {
  const header = request.headers.get("authorization") ?? "";
  const token = header.toLowerCase().startsWith("bearer ") ? header.slice(7).trim() : "";
  if (!token) throw new ApiError(401, "unauthorized", "Sign in with Discord to play.");
  const session = readToken(token, "session");
  if (!session) throw new ApiError(401, "unauthorized", "Sign in with Discord to play.");
  const player = await upsertPlayer(session.sub, session.name, session.avatar, undefined, { preserveAvatar: true });
  return { session, player };
}

async function requireMember(
  session: SessionClaims,
  playerId: string,
  guildId: string | undefined,
  required: boolean,
  channelId?: string,
): Promise<void> {
  if (!guildId) {
    if (required) throw new ApiError(400, "no_guild", "Leaderboards exist only in servers.");
    return;
  }
  if (!/^\d{2,32}$/.test(guildId)) throw new ApiError(403, "not_member", "You are not a member of that server.");
  const seen = await sql().one(`SELECT 1 AS ok FROM session_guilds WHERE session_id = $1 AND guild_id = $2`, [
    session.sid,
    guildId,
  ]);
  let names = undefined as ReturnType<typeof readMemberName>;
  try {
    const member = await new DiscordApi().guildMember(session.accessToken, guildId);
    if (!member) {
      if (!seen) {
        await sql().all(`UPDATE memberships SET active = false WHERE guild_id = $1 AND player_id = $2`, [guildId, playerId]);
        throw new ApiError(403, "not_member", "You are not a member of that server.");
      }
    } else {
      names = readMemberName(member);
    }
  } catch (error) {
    if (error instanceof ApiError) throw error;
    if (!seen) throw error instanceof DiscordHttpError ? error : new ApiError(403, "not_member", "You are not a member of that server.");
  }
  if (names) {
    await rememberAccountName(
      playerId,
      names,
      names.globalAvatar !== undefined ? { userId: session.sub, hash: names.globalAvatar } : undefined,
    );
  }
  // A wiped guild, launch channel, or membership is recreated from this request.
  // A session that was already checked still counts when Discord cannot be reached.
  await ensureMembership(guildId, playerId, {
    channelId,
    ...(names ? { nickname: names.nickname } : {}),
    ...(names && names.guildAvatar !== undefined ? { guildAvatar: names.guildAvatar } : {}),
  });
  if (!seen) {
    await sql().all(
      `INSERT INTO session_guilds (session_id, guild_id, player_id) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING`,
      [session.sid, guildId, playerId],
    );
  }
}

/** An open of the app refreshes the board unless today's five games are already finished. */
async function refreshUnlessComplete(playerId: string, guildId: string, channelId: string): Promise<void> {
  if (!env("DISCORD_BOT_TOKEN")) return;
  if (await dayIsComplete(playerId, guildId)) return;
  await refreshLiveEmbed(guildId, channelId, { playerId }).catch((error) => {
    console.error(error instanceof Error ? error.name : "embed");
  });
}

function modeOr404(value: string): Mode {
  const mode = parseMode(value);
  if (!mode) throw new ApiError(404, "not_found", "Unknown game.");
  return mode;
}

async function authDiscord(request: Request): Promise<Response> {
  const body = await readJson(request);
  const code = typeof body.code === "string" ? body.code : "";
  if (!code) throw new ApiError(401, "unauthorized", "Sign in with Discord to play.");
  const discord = new DiscordApi();
  const token = await discord.exchangeCode(code, requireEnv("DISCORD_CLIENT_SECRET")).catch(() => {
    throw new ApiError(401, "unauthorized", "Sign in with Discord to play.");
  });
  const user = await discord.currentUser(token.access_token);
  const name = playerLabel({ globalName: user.global_name, username: user.username, inGuild: false });
  const avatar = globalAvatarUrl(user.id, avatarHash(user.avatar));
  await upsertPlayer(user.id, name, avatar, user.username);
  const session = newSession({
    discordUserId: user.id,
    name,
    avatar,
    accessToken: token.access_token,
    expiresInSeconds: token.expires_in ?? 3600,
  });
  return json({
    access_token: token.access_token,
    session_token: session.token,
    expires_at: session.expiresAt,
    user: { id: user.id, global_name: name, avatar_url: avatar },
  });
}

async function getDay(request: Request, url: URL): Promise<Response> {
  const { session, player } = await requirePlayer(request);
  const guildId = stringField(url, undefined, "guild_id");
  const channelId = stringField(url, undefined, "channel_id");
  await requireMember(session, player.id, guildId, false, channelId);
  if (guildId && channelId) await noteLaunch(guildId, channelId);
  if (guildId && channelId) await refreshUnlessComplete(player.id, guildId, channelId);
  return json(await dayState(player.id, guildId ?? ""));
}

async function postHelp(request: Request): Promise<Response> {
  const { player } = await requirePlayer(request);
  const helpSeenAt = await markHelpSeen(player.id, new Date());
  return json({ help_seen_at: helpSeenAt });
}

async function getGamePortrait(request: Request, url: URL, game: string): Promise<Response> {
  const mode = modeOr404(game);
  const { session, player } = await requirePlayer(request);
  const guildId = stringField(url, undefined, "guild_id");
  await requireMember(session, player.id, guildId, false);
  return dailyPortrait(player.id, guildId ?? "", mode);
}

async function getOneGame(request: Request, url: URL, game: string): Promise<Response> {
  const mode = modeOr404(game);
  const { session, player } = await requirePlayer(request);
  const guildId = stringField(url, undefined, "guild_id");
  const channelId = stringField(url, undefined, "channel_id");
  await requireMember(session, player.id, guildId, false, channelId);
  if (guildId && channelId) await noteLaunch(guildId, channelId);
  if (guildId && channelId) await refreshUnlessComplete(player.id, guildId, channelId);
  return json(await getGame(player.id, guildId ?? "", mode));
}

async function postGuess(request: Request, game: string, context: RequestContext): Promise<Response> {
  const mode = modeOr404(game);
  const { session, player } = await requirePlayer(request);
  if (guessLimiter.hit(player.id)) throw new ApiError(429, "rate_limited", "Too many requests. Try again shortly.");
  const body = await readJson(request);
  const guildId = stringField(new URL(request.url), body, "guild_id");
  const channelId = stringField(new URL(request.url), body, "channel_id");
  const channelType = body.channel_type;
  const direct = isDirectChannel(channelType);
  await requireMember(session, player.id, guildId, false, direct ? undefined : channelId);
  if (guildId && !direct) await noteLaunch(guildId, channelId);
  const index = body.index;
  if (typeof index !== "number") throw new ApiError(409, "bad_index", "Guesses must use the next index.");
  const rawGuess = mode === "shakespeare" ? (body.answer ?? body.guess_id) : body.guess_id;
  const guess = typeof rawGuess === "string" ? rawGuess : "";
  if (!guess) throw new ApiError(400, "invalid_guess", "Choose a guess from the list.");
  const submitted = await submitGuess({ playerId: player.id, guildId: guildId ?? "", mode, index, guess });
  if (submitted.refreshLive && guildId && channelId && !direct && env("DISCORD_BOT_TOKEN")) {
    const task = refreshLiveEmbed(guildId, channelId, { playerId: player.id }).catch((error) => {
      console.error(error instanceof Error ? error.name : "embed");
    });
    if (context.waitUntil) context.waitUntil(task);
    else await task;
  }
  return json(submitted.view);
}

function lists() {
  const characters = publicCharacterGuessList();
  const books = bookGuessList();
  return { characters, books, characterHash: contentHashOf(characters), bookHash: contentHashOf(books) };
}

async function guessManifest(): Promise<Response> {
  const data = await lists();
  return json(
    {
      characters: { hash: data.characterHash, url: `/api/guess-list/${data.characterHash}` },
      books: { hash: data.bookHash, url: `/api/guess-list/${data.bookHash}` },
    },
    200,
    { "cache-control": "public, max-age=60" },
  );
}

async function guessFile(hash: string): Promise<Response> {
  const data = await lists();
  const body = hash === data.characterHash ? data.characters : hash === data.bookHash ? data.books : undefined;
  if (!body) return json({ error: { code: "not_found", message: "Not found." } }, 404);
  return json(body, 200, { "cache-control": "public, max-age=31536000, immutable" });
}

async function postPracticeNext(request: Request, game: string): Promise<Response> {
  const mode = modeOr404(game);
  const body = await readJson(request);
  const seen = Array.isArray(body.seen_ids) ? body.seen_ids.filter((id): id is string => typeof id === "string") : [];
  return json(await nextPractice(mode, seen));
}

async function postPracticeGuess(request: Request, game: string): Promise<Response> {
  const mode = modeOr404(game);
  const body = await readJson(request);
  const practiceId = typeof body.practice_id === "string" ? body.practice_id : "";
  const entries = Array.isArray(body.entries) ? body.entries : [];
  return json(await practiceGuess(mode, practiceId, entries, body.guess));
}

async function getScoreboard(request: Request, url: URL): Promise<Response> {
  const { session, player } = await requirePlayer(request);
  const guildId = stringField(url, undefined, "guild_id");
  await requireMember(session, player.id, guildId, true, stringField(url, undefined, "channel_id"));
  const which = url.searchParams.get("day") === "yesterday" ? "yesterday" : "today";
  return json(await scoreboard(guildId as string, which));
}

async function getLeaderboard(request: Request, url: URL): Promise<Response> {
  const { session, player } = await requirePlayer(request);
  const guildId = stringField(url, undefined, "guild_id");
  await requireMember(session, player.id, guildId, true, stringField(url, undefined, "channel_id"));
  const requested = url.searchParams.get("period") ?? "week";
  const period = requested === "today" || requested === "month" || requested === "all" ? requested : "week";
  return json(await leaderboard(guildId as string, period));
}

async function postShare(request: Request): Promise<Response> {
  const { session, player } = await requirePlayer(request);
  const form = await request.formData();
  const guildId = String(form.get("guild_id") ?? "");
  const channelId = String(form.get("channel_id") ?? "");
  const game = String(form.get("game") ?? "");
  if (isDirectChannel(form.get("channel_type"))) return json({ share: "client" });
  if (!guildId) throw new ApiError(400, "no_guild", "Share a card from a server channel.");
  await requireMember(session, player.id, guildId, true, channelId);
  const image = form.get("image");
  if (!(image instanceof File)) throw new ApiError(400, "invalid_guess", "The card must be a PNG.");
  const bytes = new Uint8Array(await image.arrayBuffer());
  if (bytes.byteLength > MAX_PNG || !isPng(bytes)) {
    throw new ApiError(400, "invalid_guess", bytes.byteLength > MAX_PNG ? "Images must be 4 MB or smaller." : "The card must be a PNG.");
  }
  return json(await shareCard(player, guildId, channelId, game, bytes, new Date(), form.get("channel_type")));
}
