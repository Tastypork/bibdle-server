import { sql } from "../db.ts";

export type PlayerRow = {
  id: string;
  discord_user_id: string;
  display_name: string;
  avatar: string | null;
  help_seen_at: Date | null;
};

export async function upsertPlayer(discordUserId: string, displayName: string, avatar: string | null): Promise<PlayerRow> {
  const row = await sql().one<PlayerRow>(
    `INSERT INTO players (discord_user_id, display_name, avatar)
     VALUES ($1, $2, $3)
     ON CONFLICT (discord_user_id) DO UPDATE SET
       display_name = EXCLUDED.display_name,
       avatar = EXCLUDED.avatar
     RETURNING id, discord_user_id, display_name, avatar, help_seen_at`,
    [discordUserId, displayName, avatar],
  );
  if (!row) throw new Error("player upsert failed");
  return row;
}

export async function playerById(id: string): Promise<PlayerRow | undefined> {
  return sql().one<PlayerRow>(
    `SELECT id, discord_user_id, display_name, avatar, help_seen_at FROM players WHERE id = $1`,
    [id],
  );
}

export async function playerByDiscordId(discordUserId: string): Promise<PlayerRow | undefined> {
  return sql().one<PlayerRow>(
    `SELECT id, discord_user_id, display_name, avatar, help_seen_at FROM players WHERE discord_user_id = $1`,
    [discordUserId],
  );
}

export async function markHelpSeen(playerId: string, now: Date): Promise<string> {
  const updated = await sql().one<{ help_seen_at: Date }>(
    `UPDATE players SET help_seen_at = $2
     WHERE id = $1 AND help_seen_at IS NULL
     RETURNING help_seen_at`,
    [playerId, now.toISOString()],
  );
  if (updated) return updated.help_seen_at.toISOString();
  const existing = await sql().one<{ help_seen_at: Date }>(`SELECT help_seen_at FROM players WHERE id = $1`, [playerId]);
  if (!existing?.help_seen_at) throw new Error("help_seen_at was not set");
  return existing.help_seen_at.toISOString();
}

export async function noteLaunch(guildId: string, channelId: string | undefined): Promise<void> {
  if (!channelId) {
    await sql().all(`INSERT INTO guilds (guild_id) VALUES ($1) ON CONFLICT DO NOTHING`, [guildId]);
    return;
  }
  await sql().all(
    `INSERT INTO guilds (guild_id, last_launch_channel_id) VALUES ($1, $2)
     ON CONFLICT (guild_id) DO UPDATE SET
       previous_launch_channel_id = CASE
         WHEN guilds.last_launch_channel_id IS NOT NULL
          AND guilds.last_launch_channel_id <> EXCLUDED.last_launch_channel_id
         THEN guilds.last_launch_channel_id
         ELSE guilds.previous_launch_channel_id
       END,
       last_launch_channel_id = EXCLUDED.last_launch_channel_id`,
    [guildId, channelId],
  );
}

export async function ensureMembership(guildId: string, playerId: string): Promise<void> {
  await noteLaunch(guildId, undefined);
  await sql().all(
    `INSERT INTO memberships (guild_id, player_id) VALUES ($1, $2)
     ON CONFLICT (guild_id, player_id) DO UPDATE SET active = true`,
    [guildId, playerId],
  );
}
