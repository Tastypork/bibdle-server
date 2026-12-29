import { playerLabel, readMemberName } from "../auth/names.ts";
import { ensureMembership, upsertPlayer, type PlayerRow } from "../auth/players.ts";
import { ensureImported } from "../content/import.ts";
import { ensureCommandsRegistered, type DeployGate } from "./register.ts";
import { databaseUrl, postgresConfig, sql } from "../db.ts";
import { json, text } from "../http.ts";
import { DbNotConfiguredError } from "../errors.ts";
import { env } from "../env.ts";
import { formatRows, leaderboard, scoreboard } from "../game/boards.ts";
import { boardBoxGlyph, storedResultColor } from "../game/scoring.ts";
import { dayIsComplete } from "../game/service.ts";
import { MODE_LABEL, MODE_ORDER, parseMode } from "../modes.ts";
import { addDays, laDateString } from "../time.ts";
import { avatarHash, globalAvatarUrl } from "./avatar-url.ts";
import { DiscordApi, silenceMentions, type DiscordUser } from "./api.ts";
import { optionValue, type CommandOption } from "./commands.ts";
import { isDirectChannel, refreshLiveEmbed } from "./live.ts";
import { verifyDiscordRequest } from "./verify.ts";

type Interaction = {
  type: number;
  token?: string;
  guild_id?: string;
  channel_id?: string;
  channel?: { id?: string; type?: number };
  member?: { nick?: string | null; avatar?: string | null; user?: DiscordUser };
  user?: DiscordUser;
  data?: { name?: string; type?: number; custom_id?: string; options?: CommandOption[] };
};

function isLaunch(interaction: Interaction): boolean {
  if (interaction.type !== 2 || !interaction.token) return false;
  return interaction.data?.name === "start" || interaction.data?.type === 4;
}

function isPlayButton(interaction: Interaction): boolean {
  return interaction.type === 3 && interaction.data?.custom_id === "bibdle_play";
}

export async function handleInteraction(
  request: Request,
  waitUntil?: (promise: Promise<unknown>) => void,
  deploy?: DeployGate,
): Promise<Response> {
  const raw = await request.text();
  const signature = request.headers.get("x-signature-ed25519");
  const timestamp = request.headers.get("x-signature-timestamp");
  if (!verifyDiscordRequest(raw, signature, timestamp)) return text("invalid request signature", 401);
  let interaction: Interaction;
  try {
    interaction = JSON.parse(raw) as Interaction;
  } catch {
    return text("invalid request signature", 401);
  }
  if (interaction.type === 1) return json({ type: 1 });
  if (isPlayButton(interaction)) return json({ type: 12 });
  const configuredUrl = databaseUrl();
  if (!configuredUrl) throw new DbNotConfiguredError();
  postgresConfig(configuredUrl);
  if (isLaunch(interaction)) {
    const task = launchSideEffects(interaction, deploy).catch((error) => {
      console.error(error instanceof Error ? error.name : "launch");
    });
    waitUntil?.(task);
    return json({ type: 12 });
  }
  if (interaction.type !== 2 || !interaction.token) {
    return json(silenceMentions({ type: 4, data: { content: "Bibdle doesn't use that interaction." } }));
  }
  const token = interaction.token;
  const task = commandBody(interaction, deploy)
    .then((body) => new DiscordApi().followUp(token, body))
    .catch((error) => {
      console.error(error instanceof Error ? error.name : "interaction");
      return new DiscordApi().followUp(token, { content: "Bibdle couldn't finish that command." });
    });
  waitUntil?.(task);
  return json({ type: 5 });
}

function interactionChannel(interaction: Interaction): { guildId?: string; channelId?: string; direct: boolean } {
  const channelId = interaction.channel?.id || interaction.channel_id;
  return {
    guildId: interaction.guild_id,
    channelId,
    direct: isDirectChannel(interaction.channel?.type),
  };
}

/** Account name on the player, server nickname and guild avatar on the membership. */
async function rememberInteractionPlayer(interaction: Interaction): Promise<PlayerRow | undefined> {
  const user = interaction.member?.user ?? interaction.user;
  if (!user?.id || !user.username) return undefined;
  const avatar = globalAvatarUrl(user.id, avatarHash(user.avatar));
  const player = await upsertPlayer(
    user.id,
    playerLabel({ globalName: user.global_name, username: user.username, inGuild: false }),
    avatar,
    user.username,
  );
  const { guildId, channelId, direct } = interactionChannel(interaction);
  if (guildId && !direct) {
    const profile = interaction.member ? readMemberName(interaction.member) : undefined;
    await ensureMembership(guildId, player.id, {
      channelId,
      ...(interaction.member ? { nickname: interaction.member.nick ?? null } : {}),
      ...(profile && profile.guildAvatar !== undefined ? { guildAvatar: profile.guildAvatar } : {}),
    });
  }
  return player;
}

async function launchSideEffects(interaction: Interaction, deploy?: DeployGate): Promise<void> {
  await ensureCommandsRegistered(deploy);
  await ensureImported();
  const player = await rememberInteractionPlayer(interaction);
  if (!player) return;
  const { guildId, channelId, direct } = interactionChannel(interaction);
  if (guildId && channelId && !direct && env("DISCORD_BOT_TOKEN") && !(await dayIsComplete(player.id, guildId))) {
    await refreshLiveEmbed(guildId, channelId, { interactionToken: interaction.token, playerId: player.id }).catch((error) => {
      console.error(error instanceof Error ? error.name : "embed");
    });
  }
}

async function commandBody(interaction: Interaction, deploy?: DeployGate): Promise<unknown> {
  await ensureCommandsRegistered(deploy);
  await ensureImported();
  const player = await rememberInteractionPlayer(interaction);
  if (!player) return { content: "Bibdle couldn't tell who sent that." };
  const { guildId, channelId, direct } = interactionChannel(interaction);
  const name = interaction.data?.name;

  if (name === "start") {
    if (guildId && channelId && !direct && env("DISCORD_BOT_TOKEN") && !(await dayIsComplete(player.id, guildId))) {
      await refreshLiveEmbed(guildId, channelId, { interactionToken: interaction.token, playerId: player.id }).catch((error) => {
        console.error(error instanceof Error ? error.name : "embed");
      });
    }
    const game = parseMode(optionValue(interaction.data?.options, "game"));
    const which = game ? ` on ${MODE_LABEL[game]}` : "";
    return {
      content: `Bibdle is open in this channel.\nOpen it from the Apps menu${which}.\nFive daily Bible puzzles, straight from the KJV.`,
      components: [
        {
          type: 1,
          components: [{ type: 2, style: 5, label: "Practice on the web", url: "https://bibdle.jdoc.cc" }],
        },
      ],
    };
  }

  if (name === "leaderboard") {
    if (!guildId) return { content: "Leaderboards exist only in servers." };
    const requested = optionValue(interaction.data?.options, "period") ?? "week";
    const period = requested === "today" || requested === "month" || requested === "all" ? requested : "week";
    const board = await leaderboard(guildId, period);
    const title = { today: "Today", week: "This week", month: "This month", all: "All time" }[period];
    return { content: clip(`**${title}** · ${board.date_pt}\n${formatRows(board.rows, { showDays: period === "week" })}`) };
  }

  if (name === "scoreboard") {
    const which = optionValue(interaction.data?.options, "day") === "yesterday" ? "yesterday" : "today";
    if (!guildId) return { content: await ownScoreboard(player.id, which) };
    const board = await scoreboard(guildId, which);
    return { content: clip(`**Scoreboard** · ${board.date_pt}\n${formatRows(board.rows)}`) };
  }

  return { content: "Unknown command." };
}

async function ownScoreboard(playerId: string, which: "today" | "yesterday"): Promise<string> {
  const today = laDateString(new Date());
  const day = which === "today" ? today : addDays(today, -1);
  const games = await sql().all<{
    mode: string;
    status: "solved" | "missed";
    box: string | null;
    guesses_used: number;
    correct_count: number;
  }>(
    `SELECT mode, status, box,
            (SELECT count(*)::int FROM guesses q WHERE q.game_id = games.id) AS guesses_used,
            (SELECT count(*)::int FROM guesses q WHERE q.game_id = games.id AND (q.feedback->>'correct') = 'true') AS correct_count
     FROM games WHERE player_id = $1 AND guild_id = '' AND day = $2 AND status IN ('solved', 'missed')`,
    [playerId, day],
  );
  if (games.length === 0) return "You haven't finished a game that day.";
  const boxes = MODE_ORDER.map((mode) => {
    const game = games.find((item) => item.mode === mode);
    if (!game) return boardBoxGlyph(mode, "gray");
    const parsed = parseMode(game.mode);
    if (!parsed) return boardBoxGlyph(mode, game.box ?? "gray");
    return boardBoxGlyph(parsed, storedResultColor(parsed, game.status, game.guesses_used, game.correct_count, game.box) ?? "gray");
  }).join("");
  return `Your row · ${day}\n${boxes}`;
}

function clip(content: string): string {
  return content.length <= 1900 ? content : `${content.slice(0, 1850)}\n…`;
}
