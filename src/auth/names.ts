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
  return {
    nickname: typeof record.nick === "string" ? record.nick : null,
    globalName: typeof userRecord?.global_name === "string" ? userRecord.global_name : null,
    username: typeof userRecord?.username === "string" ? userRecord.username : null,
  };
}

function tidy(value: string | null | undefined): string {
  if (!value) return "";
  return value.replace(/\s+/g, " ").trim();
}
