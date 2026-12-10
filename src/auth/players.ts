import { sql } from "../db.ts";
import { globalAvatarUrl } from "../discord/avatar-url.ts";
import { playerLabel, type MemberName } from "./names.ts";

export type PlayerRow = {
  id: string;
  discord_user_id: string;
  display_name: string;
  username: string | null;
  avatar: string | null;
  help_seen_at: Date | null;
};

const PLAYER_COLUMNS = `id, discord_user_id, display_name, username, avatar, help_seen_at`;

export async function upsertPlayer(
  discordUserId: string,
  displayName: string,
  avatar: string | null,
  username?: string | null,
  options?: { preserveAvatar?: boolean },
): Promise<PlayerRow> {
  const preserve = options?.preserveAvatar === true;
  const row = await sql().one<PlayerRow>(
    `INSERT INTO players (discord_user_id, display_name, avatar, username)
     VALUES ($1, $2, $3, $4)
     ON CONFLICT (discord_user_id) DO UPDATE SET
       display_name = EXCLUDED.display_name,
       avatar = CASE WHEN $5::boolean THEN players.avatar ELSE EXCLUDED.avatar END,
       username = COALESCE(EXCLUDED.username, players.username)
     RETURNING ${PLAYER_COLUMNS}`,
    [discordUserId, displayName, avatar, username ?? null, preserve],
  );
  if (!row) throw new Error("player upsert failed");
  return row;
}

export async function rememberAccountName(
  playerId: string,
  name: MemberName,
  avatar?: { userId: string; hash: string | null },
): Promise<void> {
  const updateAvatar = avatar !== undefined;
  if (!name.globalName && !name.username && !updateAvatar) return;
  const display = playerLabel({ globalName: name.globalName, username: name.username, inGuild: false });
  if (updateAvatar && avatar) {
    const url = globalAvatarUrl(avatar.userId, avatar.hash);
    if (name.globalName || name.username) {
      await sql().all(
        `UPDATE players SET display_name = $2, username = COALESCE($3, username), avatar = $4 WHERE id = $1`,
        [playerId, display, name.username, url],
      );
    } else {
      await sql().all(`UPDATE players SET avatar = $2 WHERE id = $1`, [playerId, url]);
    }
    return;
  }
  await sql().all(`UPDATE players SET display_name = $2, username = COALESCE($3, username) WHERE id = $1`, [
    playerId,
    display,
    name.username,
  ]);
}

export async function playerById(id: string): Promise<PlayerRow | undefined> {
  return sql().one<PlayerRow>(`SELECT ${PLAYER_COLUMNS} FROM players WHERE id = $1`, [id]);
}

export async function playerByDiscordId(discordUserId: string): Promise<PlayerRow | undefined> {
  return sql().one<PlayerRow>(`SELECT ${PLAYER_COLUMNS} FROM players WHERE discord_user_id = $1`, [discordUserId]);
}

/** The name to show for this player in a server: nickname, then global name, then username. */
export async function guildPlayerName(playerId: string, guildId: string): Promise<string> {
  const row = await sql().one<{ nickname: string | null; display_name: string; username: string | null }>(
    `SELECT m.nickname, p.display_name, p.username
     FROM players p
     LEFT JOIN memberships m ON m.player_id = p.id AND m.guild_id = $2 AND m.active = true
     WHERE p.id = $1`,
    [playerId, guildId],
  );
  return playerLabel({
    nickname: row?.nickname,
    globalName: row?.display_name,
    username: row?.username,
    inGuild: true,
  });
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

export async function ensureMembership(
  guildId: string,
  playerId: string,
  update: { channelId?: string; nickname?: string | null; guildAvatar?: string | null } = {},
): Promise<void> {
  await noteLaunch(guildId, update.channelId);
  const setNick = Object.prototype.hasOwnProperty.call(update, "nickname");
  const setAvatar = Object.prototype.hasOwnProperty.call(update, "guildAvatar");
  await sql().all(
    `INSERT INTO memberships (guild_id, player_id, nickname, guild_avatar) VALUES ($1, $2, $3, $4)
     ON CONFLICT (guild_id, player_id) DO UPDATE SET
       active = true,
       nickname = CASE WHEN $5::boolean THEN EXCLUDED.nickname ELSE memberships.nickname END,
       guild_avatar = CASE WHEN $6::boolean THEN EXCLUDED.guild_avatar ELSE memberships.guild_avatar END`,
    [
      guildId,
      playerId,
      setNick ? (update.nickname ?? null) : null,
      setAvatar ? (update.guildAvatar ?? null) : null,
      setNick,
      setAvatar,
    ],
  );
}
