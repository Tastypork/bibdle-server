import { env } from "../env.ts";
import { DISCORD_APPLICATION_ID } from "./constants.ts";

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
    if (!response.ok) throw new Error(`Discord token exchange failed (${response.status})`);
    return (await response.json()) as DiscordToken;
  }

  async currentUser(accessToken: string): Promise<DiscordUser> {
    const response = await fetch(`${this.base}/users/@me`, {
      headers: { authorization: `Bearer ${accessToken}` },
    });
    if (!response.ok) throw new Error(`Discord user lookup failed (${response.status})`);
    return (await response.json()) as DiscordUser;
  }

  /** Null when the user is not in the guild. Throws on any other Discord failure. */
  async guildMember(accessToken: string, guildId: string): Promise<unknown | null> {
    const response = await fetch(`${this.base}/users/@me/guilds/${guildId}/member`, {
      headers: { authorization: `Bearer ${accessToken}` },
    });
    if (response.status === 404 || response.status === 403) return null;
    if (!response.ok) throw new Error(`Discord membership check failed (${response.status})`);
    return response.json();
  }

  async followUp(interactionToken: string, body: unknown): Promise<void> {
    const response = await fetch(
      `${this.base}/webhooks/${DISCORD_APPLICATION_ID}/${interactionToken}/messages/@original`,
      {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      },
    );
    if (!response.ok) throw new Error(`Discord follow-up failed (${response.status})`);
  }

  async createMessage(channelId: string, body: unknown): Promise<{ id: string }> {
    return this.botJson(`/channels/${channelId}/messages`, "POST", body);
  }

  async editMessage(channelId: string, messageId: string, body: unknown): Promise<{ id: string } | undefined> {
    const response = await this.botFetch(`/channels/${channelId}/messages/${messageId}`, "PATCH", body);
    if (response.status === 404) return undefined;
    if (!response.ok) throw new Error(`Discord edit failed (${response.status})`);
    return (await response.json()) as { id: string };
  }

  async uploadMessage(channelId: string, content: string, file: Uint8Array, filename: string): Promise<{ id: string }> {
    if (!this.botToken) throw new Error("Missing environment variable DISCORD_BOT_TOKEN");
    const form = new FormData();
    form.set("payload_json", JSON.stringify({ content }));
    form.set("files[0]", new Blob([Buffer.from(file)]), filename);
    const response = await fetch(`${this.base}/channels/${channelId}/messages`, {
      method: "POST",
      headers: { authorization: `Bot ${this.botToken}` },
      body: form,
    });
    if (!response.ok) throw new Error(`Discord upload failed (${response.status})`);
    return (await response.json()) as { id: string };
  }

  private async botJson(path: string, method: string, body: unknown): Promise<{ id: string }> {
    const response = await this.botFetch(path, method, body);
    if (!response.ok) throw new Error(`Discord ${method} ${path} failed (${response.status})`);
    return (await response.json()) as { id: string };
  }

  private botFetch(path: string, method: string, body: unknown): Promise<Response> {
    if (!this.botToken) throw new Error("Missing environment variable DISCORD_BOT_TOKEN");
    return fetch(`${this.base}${path}`, {
      method,
      headers: {
        authorization: `Bot ${this.botToken}`,
        "content-type": "application/json",
      },
      body: JSON.stringify(body),
    });
  }
}

export function discordFromEnv(): DiscordApi {
  return new DiscordApi();
}
