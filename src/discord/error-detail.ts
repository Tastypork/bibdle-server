/** Cap for the JSON stored on a registration and returned by /api/health. */
export const COMMAND_ERROR_DETAIL_MAX_CHARS = 2000;

const MAX_MESSAGE = 300;
const MAX_CODE = 80;
const MAX_DEPTH = 10;
const MAX_KEYS = 40;
const MAX_ARRAY = 20;
const REDACTED = "[redacted]";

const DROPPED_KEYS = new Set([
  "authorization",
  "token",
  "access_token",
  "headers",
  "secret",
  "client_secret",
  "password",
  "cookie",
  "set-cookie",
]);

/** Header-shaped values, in case a body echoes them. The matched token is not kept. */
const HEADER_SECRET = /\b(?:Bearer|Basic|Bot)\s+[A-Za-z0-9._~+/=-]{8,}/g;

const LIVE_MESSAGE_MAX = 200;

/**
 * Discord's error message only. Tokens, the Authorization header, and snowflake
 * ids (channels, messages, guilds, users) are removed. Returns null when empty.
 */
export function sanitizeDiscordMessage(message: string | undefined | null, secrets: readonly string[] = []): string | null {
  if (typeof message !== "string") return null;
  let out = message.replace(HEADER_SECRET, "[redacted]");
  out = out.replace(/\bauthorization\b\s*[:=]\s*\S+/gi, "authorization=[redacted]");
  out = out.replace(/\b\d{17,22}\b/g, "[id]");
  const needles = secrets.filter((secret) => secret.length >= 8).sort((left, right) => right.length - left.length);
  for (const secret of needles) {
    if (out.includes(secret)) out = out.split(secret).join("[redacted]");
  }
  out = out.replace(/\s+/g, " ").trim();
  if (!out) return null;
  return out.length <= LIVE_MESSAGE_MAX ? out : out.slice(0, LIVE_MESSAGE_MAX);
}

export type CommandErrorDetail = {
  code: number | null;
  message: string | null;
  errors: unknown;
};

function redact(text: string, secrets: readonly string[]): string {
  let out = text.replace(HEADER_SECRET, REDACTED);
  const needles = secrets.filter((secret) => secret.length >= 8).sort((left, right) => right.length - left.length);
  for (const secret of needles) {
    if (out.includes(secret)) out = out.split(secret).join(REDACTED);
  }
  return out;
}

function clip(text: string, max: number): string {
  return text.length <= max ? text : text.slice(0, max);
}

function integerCode(value: unknown): number | null {
  return typeof value === "number" && Number.isSafeInteger(value) ? value : null;
}

function sanitizeNode(value: unknown, secrets: readonly string[], depth: number): unknown {
  if (depth > MAX_DEPTH) return undefined;
  if (Array.isArray(value)) {
    const items: unknown[] = [];
    for (const item of value) {
      if (items.length >= MAX_ARRAY) break;
      const sanitized = sanitizeNode(item, secrets, depth + 1);
      if (sanitized !== undefined) items.push(sanitized);
    }
    return items.length > 0 ? items : undefined;
  }
  if (!value || typeof value !== "object") return undefined;
  const out: Record<string, unknown> = {};
  let count = 0;
  for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
    if (count >= MAX_KEYS) break;
    if (DROPPED_KEYS.has(key.toLowerCase())) continue;
    if (!/^[A-Za-z0-9_]{1,64}$/.test(key)) continue;
    if (key === "code") {
      const numeric = integerCode(child);
      if (numeric !== null) {
        out.code = numeric;
        count += 1;
        continue;
      }
      if (typeof child === "string") {
        out.code = clip(redact(child, secrets), MAX_CODE);
        count += 1;
      }
      continue;
    }
    if (key === "message" && typeof child === "string") {
      out.message = clip(redact(child, secrets), MAX_MESSAGE);
      count += 1;
      continue;
    }
    if (child && typeof child === "object") {
      const nested = sanitizeNode(child, secrets, depth + 1);
      if (nested !== undefined) {
        out[key] = nested;
        count += 1;
      }
    }
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

function fit(detail: CommandErrorDetail): CommandErrorDetail {
  if (JSON.stringify(detail).length <= COMMAND_ERROR_DETAIL_MAX_CHARS) return detail;
  const message = detail.message === null ? null : detail.message.slice(0, 180);
  const trimmed: CommandErrorDetail = { code: detail.code, message, errors: null };
  if (JSON.stringify(trimmed).length <= COMMAND_ERROR_DETAIL_MAX_CHARS) return trimmed;
  return { code: detail.code, message: null, errors: null };
}

/**
 * Discord's `code`, `message`, and `errors` only. Field paths keep nested
 * `code` and `message` values. Headers, tokens, and supplied secret strings are removed.
 * Returns null when the body has none of those three fields.
 */
export function discordErrorDetail(body: unknown, secrets: readonly string[] = []): CommandErrorDetail | null {
  if (!body || typeof body !== "object" || Array.isArray(body)) return null;
  const record = body as Record<string, unknown>;
  const code = integerCode(record.code);
  const message = typeof record.message === "string" ? clip(redact(record.message, secrets), MAX_MESSAGE) : null;
  const errors = sanitizeNode(record.errors, secrets, 0) ?? null;
  if (code === null && message === null && errors === null) return null;
  return fit({ code, message, errors });
}
