import assert from "node:assert/strict";
import { after, before, beforeEach } from "node:test";
import { readFile } from "node:fs/promises";
import { newSession, readToken } from "../src/auth/tokens.ts";
import { ensureMembership, upsertPlayer } from "../src/auth/players.ts";
import { closePool, sql } from "../src/db.ts";
import { handleRequest } from "../src/api/router.ts";

export function useDatabase(): void {
  before(async () => {
    process.env.BIBDLE_SESSION_SECRET ??= "test-session-secret-value";
    if (!process.env.NETLIFY_DB_URL) {
      throw new Error("Set NETLIFY_DB_URL to a local Postgres database before running tests.");
    }
    const existing = await sql().one<{ name: string | null }>("SELECT to_regclass('public.players') AS name");
    if (!existing?.name) {
      const migration = await readFile("netlify/database/migrations/0001_init/migration.sql", "utf8");
      await sql().all(migration);
    }
  });

  beforeEach(async () => {
    await sql().all(
      `TRUNCATE guesses, games, summary_posts, live_embeds, session_guilds, memberships, puzzles, characters, content_imports, players, guilds RESTART IDENTITY CASCADE`,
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
  options?: { token?: string; body?: unknown; guild?: string; channel?: string },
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
  const response = await handleRequest(new Request(url, { method, headers, body }));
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
