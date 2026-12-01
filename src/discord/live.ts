import { sql } from "../db.ts";
import { env } from "../env.ts";
import { formatRows, scoreboard } from "../game/boards.ts";
import { DiscordApi } from "./api.ts";

export async function refreshLiveEmbed(guildId: string, channelId: string, now = new Date()): Promise<void> {
  if (!env("DISCORD_BOT_TOKEN")) return;
  const board = await scoreboard(guildId, "today", now);
  const description = board.rows.length === 0 ? "No finished games yet." : formatRows(board.rows);
  const embed = {
    title: `Bibdle #${board.puzzle_number ?? "?"} · ${board.date_pt}`,
    description: description.slice(0, 4000),
    footer: { text: "Five daily Bible puzzles, straight from the KJV." },
  };
  const discord = new DiscordApi();
  const existing = await sql().one<{ message_id: string }>(
    `SELECT message_id FROM live_embeds WHERE guild_id = $1 AND channel_id = $2 AND day = $3`,
    [guildId, channelId, board.date_pt],
  );
  if (existing) {
    const edited = await discord.editMessage(channelId, existing.message_id, { embeds: [embed] });
    if (edited) return;
  }
  const created = await discord.createMessage(channelId, { embeds: [embed] });
  await sql().all(
    `INSERT INTO live_embeds (guild_id, channel_id, day, message_id)
     VALUES ($1, $2, $3, $4)
     ON CONFLICT (guild_id, channel_id, day) DO UPDATE SET message_id = EXCLUDED.message_id`,
    [guildId, channelId, board.date_pt, created.id],
  );
}
