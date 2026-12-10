/** Discord avatar hash. An animated hash keeps its `a_` prefix and is still requested as PNG. */
const AVATAR_HASH = /^(?:a_)?[0-9a-fA-F]{2,32}$/;
const PATH_ID = /^[A-Za-z0-9_-]{1,32}$/;

export function isAvatarHash(value: string): boolean {
  return AVATAR_HASH.test(value);
}

/** A hash from a Discord payload, or null when the field is empty or not a hash. */
export function avatarHash(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const hash = value.trim();
  return isAvatarHash(hash) ? hash : null;
}

export function guildAvatarUrl(guildId: string, userId: string, hash: string | null | undefined): string | null {
  if (!hash || !isAvatarHash(hash) || !PATH_ID.test(guildId) || !PATH_ID.test(userId)) return null;
  return `https://cdn.discordapp.com/guilds/${guildId}/users/${userId}/avatars/${hash}.png`;
}

export function globalAvatarUrl(userId: string, hash: string | null | undefined): string | null {
  if (!hash || !isAvatarHash(hash) || !PATH_ID.test(userId)) return null;
  return `https://cdn.discordapp.com/avatars/${userId}/${hash}.png`;
}

/** Discord's default avatar index: (user id >> 22) % 6. Non-numeric ids use 0. */
export function defaultAvatarIndex(userId: string): number {
  if (!/^\d+$/.test(userId)) return 0;
  try {
    const index = Number((BigInt(userId) >> 22n) % 6n);
    return index >= 0 && index <= 5 ? index : 0;
  } catch {
    return 0;
  }
}

export function defaultAvatarUrl(userId: string): string {
  return `https://cdn.discordapp.com/embed/avatars/${defaultAvatarIndex(userId)}.png`;
}

/** Guild member avatar on cdn.discordapp.com. Animated hashes are still `.png`. */
export function isGuildAvatarPath(pathname: string): boolean {
  return /^\/guilds\/[A-Za-z0-9_-]+\/users\/[A-Za-z0-9_-]+\/avatars\/[A-Za-z0-9_]+\.png$/.test(pathname);
}

/** Initial avatar URLs we are willing to request. Redirects are checked separately. */
export function isDiscordAvatarUrl(value: string): boolean {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  if (url.protocol !== "https:" || url.username !== "" || url.password !== "") return false;
  if (url.port !== "" && url.port !== "443") return false;
  if (url.hostname.toLowerCase() !== "cdn.discordapp.com") return false;
  return url.pathname.startsWith("/avatars/") || url.pathname.startsWith("/embed/avatars/") || isGuildAvatarPath(url.pathname);
}

/**
 * The account avatar stored on players.avatar: a CDN URL, or a bare hash.
 * Anything else (including a non-Discord host) is dropped. GIF and WebP become PNG.
 */
export function normalizeGlobalAvatar(userId: string, value: string | null | undefined): string | null {
  if (!value) return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  if (isAvatarHash(trimmed)) return globalAvatarUrl(userId, trimmed);
  if (!isDiscordAvatarUrl(trimmed)) return null;
  try {
    const url = new URL(trimmed);
    url.pathname = url.pathname.replace(/\.(gif|webp|jpe?g)$/i, ".png");
    url.search = "";
    url.hash = "";
    const next = url.toString();
    return isDiscordAvatarUrl(next) ? next : null;
  } catch {
    return null;
  }
}
