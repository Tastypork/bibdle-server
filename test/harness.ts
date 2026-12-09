import assert from "node:assert/strict";
import { after, before, beforeEach } from "node:test";
import { newSession, readToken } from "../src/auth/tokens.ts";
import { ensureMembership, upsertPlayer } from "../src/auth/players.ts";
import { closePool, ensureMigrated, sql } from "../src/db.ts";
import { setAvatarLoader, setChannelImageRenderer } from "../src/discord/channel-image.ts";
import { handleRequest } from "../src/api/router.ts";

/** 1×1 PNG so channel-image tests do not fetch Discord avatars. */
const TINY_PNG = Uint8Array.from([
  137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82, 0, 0, 0, 1, 0, 0, 0, 1, 8, 6, 0, 0, 0, 31, 21, 196,
  137, 0, 0, 0, 13, 73, 68, 65, 84, 120, 156, 99, 216, 98, 227, 246, 31, 0, 5, 20, 2, 54, 21, 188, 41, 130, 0, 0, 0, 0,
  73, 69, 78, 68, 174, 66, 96, 130,
]);

export function useDatabase(): void {
  before(async () => {
    process.env.BIBDLE_SESSION_SECRET ??= "test-session-secret-value";
    if (!process.env.DATABASE_URL) {
      throw new Error("Set DATABASE_URL to a local Postgres database before running tests.");
    }
    await ensureMigrated();
  });

  beforeEach(async () => {
    setChannelImageRenderer(null);
    setAvatarLoader(async () => TINY_PNG);
    await sql().all(
      `TRUNCATE guesses, games, summary_posts, live_embeds, session_guilds, memberships, puzzles, characters, content_imports, command_registrations, players, guilds RESTART IDENTITY CASCADE`,
    );
  });

  after(async () => {
    await closePool();
  });
}

export async function signIn(discordUserId = "user-1", name = "Ada Player", guildId = "111") {
  const session = newSession({
    discordUserId,
    name,
    avatar: null,
    accessToken: `token-${discordUserId}`,
    expiresInSeconds: 3600,
  });
  const player = await upsertPlayer(discordUserId, name, null);
  const claims = readToken(session.token, "session");
  if (!claims) throw new Error("session was not readable");
  if (guildId) {
    await ensureMembership(guildId, player.id);
    await sql().all(
      `INSERT INTO session_guilds (session_id, guild_id, player_id) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING`,
      [claims.sid, guildId, player.id],
    );
  }
  return { token: session.token, player, claims };
}

export async function api(
  method: string,
  pathname: string,
  options?: { token?: string; body?: unknown; guild?: string; channel?: string; deploy?: { context?: string; id?: string } },
) {
  const url = new URL(pathname, "http://bibdle.test");
  if (options?.guild) {
    url.searchParams.set("guild_id", options.guild);
    url.searchParams.set("channel_id", options.channel ?? "222");
  }
  const headers = new Headers();
  if (options?.token) headers.set("authorization", `Bearer ${options.token}`);
  let body: string | undefined;
  if (options?.body !== undefined) {
    headers.set("content-type", "application/json");
    body = JSON.stringify(options.body);
  }
  const response = await handleRequest(new Request(url, { method, headers, body }), { deploy: options?.deploy });
  const text = await response.text();
  return {
    status: response.status,
    text,
    json: text ? (JSON.parse(text) as Record<string, unknown>) : undefined,
    headers: response.headers,
  };
}

export function hiddenKeys(value: unknown, path = "$"): string[] {
  if (Array.isArray(value)) return value.flatMap((item, index) => hiddenKeys(item, `${path}[${index}]`));
  if (!value || typeof value !== "object") return [];
  return Object.entries(value).flatMap(([key, child]) => {
    const here = /^(points|hidden_points|point_total|score_points)$/i.test(key) ? [`${path}.${key}`] : [];
    return [...here, ...hiddenKeys(child, `${path}.${key}`)];
  });
}

export function assertNoHidden(value: unknown): void {
  assert.deepEqual(hiddenKeys(value), []);
}
