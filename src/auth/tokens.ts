import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { env } from "../env.ts";

export type SessionClaims = {
  typ: "session";
  sid: string;
  sub: string;
  name: string;
  avatar: string | null;
  accessToken: string;
  exp: number;
};

export type PracticeClaims = {
  typ: "practice";
  mode: string;
  puzzleId: string;
  exp: number;
};

/** Minted only after the server has scored that practice puzzle as finished. */
export type PortraitClaims = {
  typ: "portrait";
  mode: string;
  puzzleId: string;
  exp: number;
};

type Claims = SessionClaims | PracticeClaims | PortraitClaims;

function secret(): string {
  const value = env("BIBDLE_SESSION_SECRET");
  if (!value) throw new Error("Missing environment variable BIBDLE_SESSION_SECRET");
  return value;
}

function sign(body: string): string {
  return createHmac("sha256", secret()).update(body).digest("base64url");
}

export function issueToken(claims: Claims): string {
  const body = Buffer.from(JSON.stringify(claims)).toString("base64url");
  return `${body}.${sign(body)}`;
}

export function readToken<T extends Claims["typ"]>(token: string, typ: T): Extract<Claims, { typ: T }> | undefined {
  const parts = token.split(".");
  if (parts.length !== 2) return undefined;
  const [body, signature] = parts;
  const expected = sign(body);
  const got = Buffer.from(signature);
  const want = Buffer.from(expected);
  if (got.length !== want.length || !timingSafeEqual(got, want)) return undefined;
  try {
    const claims = JSON.parse(Buffer.from(body, "base64url").toString("utf8")) as Claims;
    if (claims.typ !== typ) return undefined;
    if (typeof claims.exp !== "number" || claims.exp * 1000 <= Date.now()) return undefined;
    return claims as Extract<Claims, { typ: T }>;
  } catch {
    return undefined;
  }
}

export function newSession(input: {
  discordUserId: string;
  name: string;
  avatar: string | null;
  accessToken: string;
  expiresInSeconds: number;
}): { token: string; expiresAt: string } {
  const exp = Math.floor(Date.now() / 1000) + Math.min(input.expiresInSeconds, 60 * 60 * 24 * 7);
  const token = issueToken({
    typ: "session",
    sid: randomBytes(16).toString("hex"),
    sub: input.discordUserId,
    name: input.name,
    avatar: input.avatar,
    accessToken: input.accessToken,
    exp,
  });
  return { token, expiresAt: new Date(exp * 1000).toISOString() };
}

export function practiceToken(mode: string, puzzleId: string): string {
  const exp = Math.floor(Date.now() / 1000) + 60 * 60 * 24;
  return issueToken({ typ: "practice", mode, puzzleId, exp });
}

export function portraitToken(mode: string, puzzleId: string): string {
  const exp = Math.floor(Date.now() / 1000) + 60 * 60 * 24;
  return issueToken({ typ: "portrait", mode, puzzleId, exp });
}
