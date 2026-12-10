import { avatarHash, guildAvatarUrl, normalizeGlobalAvatar } from "../discord/avatar-url.ts";

/** One name for every surface. In a server the nickname wins. In a DM it does not. */
export function playerLabel(input: {
  nickname?: string | null;
  globalName?: string | null;
  username?: string | null;
  inGuild: boolean;
}): string {
  const nick = tidy(input.nickname);
  const globalName = tidy(input.globalName);
  const username = tidy(input.username);
  if (input.inGuild && nick) return nick;
  if (globalName) return globalName;
  if (username) return username;
  return "Player";
}

export type MemberName = {
  nickname: string | null;
  globalName: string | null;
  username: string | null;
  /**
   * Guild avatar hash when the payload included `avatar`.
   * Absent when the field was missing, so a caller does not wipe a stored hash.
   * Null when the member has no server avatar.
   */
  guildAvatar?: string | null;
  /** Account avatar hash. Same presence rules as `guildAvatar`, read from `user.avatar`. */
  globalAvatar?: string | null;
};

/**
 * A guild member payload. Objects that are not member profiles (no nick and no
 * user) return undefined so a caller does not wipe a stored nickname.
 */
export function readMemberName(member: unknown): MemberName | undefined {
  if (!member || typeof member !== "object" || Array.isArray(member)) return undefined;
  const record = member as Record<string, unknown>;
  const user = record.user;
  const userRecord = user && typeof user === "object" && !Array.isArray(user) ? (user as Record<string, unknown>) : undefined;
  const hasNick = Object.prototype.hasOwnProperty.call(record, "nick");
  if (!hasNick && !userRecord) return undefined;
  const name: MemberName = {
    nickname: typeof record.nick === "string" ? record.nick : null,
    globalName: typeof userRecord?.global_name === "string" ? userRecord.global_name : null,
    username: typeof userRecord?.username === "string" ? userRecord.username : null,
  };
  if (Object.prototype.hasOwnProperty.call(record, "avatar")) name.guildAvatar = avatarHash(record.avatar);
  if (userRecord && Object.prototype.hasOwnProperty.call(userRecord, "avatar")) {
    name.globalAvatar = avatarHash(userRecord.avatar);
  }
  return name;
}

export type AvatarChoice = {
  /** Preferred custom avatar, or null when only Discord's default remains. */
  avatar: string | null;
  /** Guild URL, then global URL. The image renderer adds the default after these. */
  chain: string[];
};

/**
 * One avatar for every surface, in the same order as the name: server picture,
 * then account picture. The default avatar is not stored; the renderer adds it.
 * In a DM the guild avatar does not apply.
 */
export function playerAvatar(input: {
  guildId?: string | null;
  userId: string;
  guildAvatar?: string | null;
  globalAvatar?: string | null;
  inGuild: boolean;
}): AvatarChoice {
  const chain: string[] = [];
  if (input.inGuild && input.guildId) {
    const guild = guildAvatarUrl(input.guildId, input.userId, input.guildAvatar);
    if (guild) chain.push(guild);
  }
  const global = normalizeGlobalAvatar(input.userId, input.globalAvatar);
  if (global && !chain.includes(global)) chain.push(global);
  return { avatar: chain[0] ?? null, chain };
}

const avatarChains = new WeakMap<object, readonly string[]>();

/** Remember the fallback chain on a player row without adding a JSON field. */
export function attachAvatarChain<T extends object>(player: T, chain: readonly string[]): T {
  avatarChains.set(player, [...chain]);
  return player;
}

export function readAvatarChain(player: object): readonly string[] | undefined {
  return avatarChains.get(player);
}

function tidy(value: string | null | undefined): string {
  if (!value) return "";
  return value.replace(/\s+/g, " ").trim();
}
