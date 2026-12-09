import { env } from "../env.ts";
import { DISCORD_APPLICATION_ID } from "./constants.ts";
import { sanitizeDiscordMessage } from "./error-detail.ts";

export type DiscordUser = {
  id: string;
  username: string;
  global_name?: string | null;
  avatar?: string | null;
};

export type DiscordToken = {
  access_token: string;
  expires_in?: number;
  token_type?: string;
};

export function discordApiBase(): string {
  return env("DISCORD_API_BASE") ?? "https://discord.com/api/v10";
}

const MAX_ATTEMPTS = 3;
/** Cap one wait so a function cannot sleep for the whole Discord ban window. */
const MAX_WAIT_MS = 5_000;

type Bucket = { remaining: number; resetAt: number };

const buckets = new Map<string, Bucket>();
let globalReadyAt = 0;

export function resetDiscordRateLimits(): void {
  buckets.clear();
  globalReadyAt = 0;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

/** Status and Discord JSON error code only. The message never includes a token, URL, or body. */
export class DiscordHttpError extends Error {
  readonly status: number;
  readonly code: number | undefined;

  constructor(status: number, code?: number) {
    super(code === undefined ? `Discord request failed (${status})` : `Discord request failed (${status}, ${code})`);
    this.name = "DiscordHttpError";
    this.status = status;
    this.code = code;
  }
}

export type BotMessageResult =
  | { ok: true; id: string }
  | {
      ok: false;
      status: number;
      code?: number;
      /** Raw Discord `message`, sanitized before it is logged or stored. */
      message?: string;
      missingMessage: boolean;
      missingPermission: boolean;
    };

type DiscordJson = {
  code?: unknown;
  message?: unknown;
  retry_after?: unknown;
  global?: unknown;
  id?: unknown;
};

/**
 * Mentions stay visible and notify nobody. Replaces any caller `allowed_mentions`,
 * including `users`, `roles`, and `replied_user`. Interaction callbacks keep the
 * field inside `data` (types 4 and 7). Every other message body gets it at the top.
 */
export function silenceMentions(body: unknown): unknown {
  if (!body || typeof body !== "object" || Array.isArray(body)) return body;
  const record = { ...(body as Record<string, unknown>) };
  const data = record.data;
  const callback = typeof record.type === "number" && !!data && typeof data === "object" && !Array.isArray(data);
  if (callback) {
    record.data = { ...(data as Record<string, unknown>), allowed_mentions: { parse: [] } };
    return record;
  }
  record.allowed_mentions = { parse: [] };
  return record;
}

function fileForm(payload: unknown, file: Uint8Array, filename: string): FormData {
  const description = attachmentDescription(payload);
  const record =
    payload && typeof payload === "object" && !Array.isArray(payload) ? { ...(payload as Record<string, unknown>) } : {};
  record.attachments = [{ id: 0, filename, ...(description ? { description } : {}) }];
  const form = new FormData();
  form.set("payload_json", JSON.stringify(record));
  form.set("files[0]", new Blob([Buffer.from(file)], { type: "image/png" }), filename);
  return form;
}

function attachmentDescription(payload: unknown): string | undefined {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return undefined;
  const attachments = (payload as { attachments?: unknown }).attachments;
  const first = Array.isArray(attachments) ? attachments[0] : undefined;
  if (!first || typeof first !== "object" || Array.isArray(first)) return undefined;
  const description = (first as { description?: unknown }).description;
  if (typeof description !== "string") return undefined;
  const trimmed = description.trim();
  return trimmed.length > 0 ? trimmed.slice(0, 1024) : undefined;
}

function silentForm(form: FormData): FormData {
  const next = new FormData();
  let payload: unknown = {};
  for (const [key, value] of form.entries()) {
    if (key === "payload_json" && typeof value === "string") {
      try {
        payload = JSON.parse(value) as unknown;
      } catch {
        payload = {};
      }
      continue;
    }
    next.append(key, value);
  }
  next.set("payload_json", JSON.stringify(silenceMentions(payload)));
  return next;
}

export function logDiscordFailure(event: string, result: { status: number; code?: number; id?: string; message?: string }): void {
  const code = result.code ?? 0;
  const presence = result.id ? "message" : "no-message";
  const message = sanitizeDiscordMessage(result.message, [env("DISCORD_BOT_TOKEN") ?? ""]);
  console.log(`discord ${event} ${result.status} ${code} ${presence}${message ? ` ${message}` : ""}`);
}

function routeKey(method: string, path: string): string {
  const scrubbed = path
    .replace(/\/webhooks\/[^/]+\/[^/]+/, "/webhooks/:application/:token")
    .replace(/\/messages\/[^/]+$/, "/messages/:id");
  return `${method} ${scrubbed}`;
}

function asCode(value: unknown): number | undefined {
  return typeof value === "number" ? value : undefined;
}

function failure(status: number, code: number | undefined, message?: string): BotMessageResult {
  return {
    ok: false,
    status,
    code,
    message,
    missingMessage: status === 404 || code === 10008,
    missingPermission: code === 50001 || code === 50013,
  };
}

async function readJson(response: Response): Promise<DiscordJson> {
  const text = await response.text();
  if (!text) return {};
  try {
    const parsed = JSON.parse(text) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    return parsed as DiscordJson;
  } catch {
    return {};
  }
}

/** Discord's retry_after and Retry-After are seconds, including fractions. */
function retryAfterMs(response: Response, body: DiscordJson): number {
  const header = response.headers.get("retry-after");
  const headerSeconds = header !== null && header.trim() !== "" ? Number(header) : Number.NaN;
  const bodySeconds = typeof body.retry_after === "number" ? body.retry_after : Number.NaN;
  const resetAfter = Number(response.headers.get("x-ratelimit-reset-after"));
  const seconds = Number.isFinite(headerSeconds) ? headerSeconds : Number.isFinite(bodySeconds) ? bodySeconds : resetAfter;
  if (!Number.isFinite(seconds) || seconds <= 0) return 0;
  return Math.min(MAX_WAIT_MS, Math.ceil(seconds * 1000));
}

function rememberLimits(route: string, response: Response): void {
  const remaining = Number(response.headers.get("x-ratelimit-remaining"));
  const resetAfter = Number(response.headers.get("x-ratelimit-reset-after"));
  if (!Number.isFinite(remaining) || !Number.isFinite(resetAfter) || resetAfter < 0) return;
  const state = { remaining, resetAt: Date.now() + resetAfter * 1000 };
  const bucket = response.headers.get("x-ratelimit-bucket");
  if (bucket) buckets.set(bucket, state);
  buckets.set(route, state);
}

async function waitForTurn(route: string): Promise<void> {
  const now = Date.now();
  const bucket = buckets.get(route);
  const bucketWait = bucket && bucket.remaining <= 0 ? bucket.resetAt - now : 0;
  const globalWait = globalReadyAt - now;
  const delay = Math.min(MAX_WAIT_MS, Math.max(0, bucketWait, globalWait));
  if (delay > 0) await sleep(delay);
}

async function send(
  base: string,
  method: string,
  path: string,
  init: { json?: unknown; form?: FormData; botToken?: string },
): Promise<{ status: number; body: DiscordJson }> {
  const route = routeKey(method, path);
  let lastStatus = 0;
  let lastBody: DiscordJson = {};
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
    await waitForTurn(route);
    let response: Response;
    try {
      const headers: Record<string, string> = {};
      if (init.botToken) headers.authorization = `Bot ${init.botToken}`;
      let body: BodyInit | undefined;
      if (init.form) {
        body = silentForm(init.form);
      } else {
        headers["content-type"] = "application/json";
        body = JSON.stringify(silenceMentions(init.json ?? {}));
      }
      response = await fetch(`${base}${path}`, { method, headers, body });
    } catch {
      throw new DiscordHttpError(0);
    }
    const body = await readJson(response);
    if (response.status !== 429) {
      rememberLimits(route, response);
      return { status: response.status, body };
    }
    lastStatus = response.status;
    lastBody = body;
    if (attempt === MAX_ATTEMPTS) break;
    const wait = retryAfterMs(response, body);
    if (body.global === true || response.headers.get("x-ratelimit-scope") === "global") {
      globalReadyAt = Date.now() + wait;
    }
    await sleep(wait);
  }
  return { status: lastStatus || 429, body: lastBody };
}

function discordMessage(body: DiscordJson): string | undefined {
  return typeof body.message === "string" ? body.message : undefined;
}

function messageResult(status: number, body: DiscordJson): BotMessageResult {
  if (status < 200 || status >= 300) return failure(status, asCode(body.code), discordMessage(body));
  const id = typeof body.id === "string" ? body.id : "";
  if (!id) return failure(status, asCode(body.code), discordMessage(body));
  return { ok: true, id };
}

export class DiscordApi {
  constructor(
    private base = discordApiBase(),
    private botToken = env("DISCORD_BOT_TOKEN"),
  ) {}

  async exchangeCode(code: string, clientSecret: string): Promise<DiscordToken> {
    const body = new URLSearchParams({
      client_id: DISCORD_APPLICATION_ID,
      client_secret: clientSecret,
      grant_type: "authorization_code",
      code,
    });
    const response = await fetch(`${this.base}/oauth2/token`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body,
    });
    if (!response.ok) throw new DiscordHttpError(response.status);
    return (await response.json()) as DiscordToken;
  }

  async currentUser(accessToken: string): Promise<DiscordUser> {
    const response = await fetch(`${this.base}/users/@me`, {
      headers: { authorization: `Bearer ${accessToken}` },
    });
    if (!response.ok) throw new DiscordHttpError(response.status);
    return (await response.json()) as DiscordUser;
  }

  /** Null when the user is not in the guild. Throws on any other Discord failure. */
  async guildMember(accessToken: string, guildId: string): Promise<unknown | null> {
    const response = await fetch(`${this.base}/users/@me/guilds/${guildId}/member`, {
      headers: { authorization: `Bearer ${accessToken}` },
      signal: AbortSignal.timeout(4_000),
    });
    if (response.status === 404 || response.status === 403) return null;
    if (!response.ok) throw new DiscordHttpError(response.status);
    return response.json();
  }

  async followUp(interactionToken: string, body: unknown): Promise<void> {
    const result = await send(this.base, "PATCH", `/webhooks/${DISCORD_APPLICATION_ID}/${interactionToken}/messages/@original`, {
      json: body,
    });
    if (result.status < 200 || result.status >= 300) throw new DiscordHttpError(result.status, asCode(result.body.code));
  }

  /** Interaction follow-up used only when the bot cannot post in the channel. */
  async createFollowUp(interactionToken: string, body: unknown): Promise<BotMessageResult> {
    const result = await send(this.base, "POST", `/webhooks/${DISCORD_APPLICATION_ID}/${interactionToken}`, { json: body });
    return messageResult(result.status, result.body);
  }

  async createMessage(channelId: string, body: unknown): Promise<BotMessageResult> {
    return this.botMessage("POST", `/channels/${channelId}/messages`, { json: body });
  }

  async editMessage(channelId: string, messageId: string, body: unknown): Promise<BotMessageResult> {
    return this.botMessage("PATCH", `/channels/${channelId}/messages/${messageId}`, { json: body });
  }

  async createChannelFile(
    channelId: string,
    body: unknown,
    file: Uint8Array,
    filename: string,
  ): Promise<BotMessageResult> {
    return this.botMessage("POST", `/channels/${channelId}/messages`, { form: fileForm(body, file, filename) });
  }

  /**
   * Multipart edit. `files[0]` is attachment id 0. Attachments not listed are removed,
   * so this call replaces the message's current file.
   */
  async editChannelFile(
    channelId: string,
    messageId: string,
    body: unknown,
    file: Uint8Array,
    filename: string,
  ): Promise<BotMessageResult> {
    return this.botMessage("PATCH", `/channels/${channelId}/messages/${messageId}`, {
      form: fileForm(body, file, filename),
    });
  }

  async uploadMessage(channelId: string, content: string, file: Uint8Array, filename: string): Promise<BotMessageResult> {
    const form = new FormData();
    form.set("payload_json", JSON.stringify({ content }));
    form.set("files[0]", new Blob([Buffer.from(file)]), filename);
    return this.botMessage("POST", `/channels/${channelId}/messages`, { form });
  }

  /** Edit an interaction follow-up while its token is still valid. */
  async editFollowUpFile(
    interactionToken: string,
    messageId: string,
    body: unknown,
    file: Uint8Array,
    filename: string,
  ): Promise<BotMessageResult> {
    const result = await send(this.base, "PATCH", `/webhooks/${DISCORD_APPLICATION_ID}/${interactionToken}/messages/${messageId}`, {
      form: fileForm(body, file, filename),
    });
    return messageResult(result.status, result.body);
  }

  /** Interaction follow-up with a file. The token in the URL is the credential, not the bot token. */
  async createFollowUpFile(
    interactionToken: string,
    body: unknown,
    file: Uint8Array,
    filename: string,
  ): Promise<BotMessageResult> {
    const result = await send(this.base, "POST", `/webhooks/${DISCORD_APPLICATION_ID}/${interactionToken}`, {
      form: fileForm(body, file, filename),
    });
    return messageResult(result.status, result.body);
  }

  private async botMessage(method: string, path: string, init: { json?: unknown; form?: FormData }): Promise<BotMessageResult> {
    if (!this.botToken) throw new DiscordHttpError(0);
    const result = await send(this.base, method, path, { ...init, botToken: this.botToken });
    return messageResult(result.status, result.body);
  }
}

export function discordFromEnv(): DiscordApi {
  return new DiscordApi();
}
