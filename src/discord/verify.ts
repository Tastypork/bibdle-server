import { createRequire } from "node:module";
import { env } from "../env.ts";

const require = createRequire(import.meta.url);
const nacl = require("tweetnacl") as typeof import("tweetnacl");

function hexToBytes(hex: string): Uint8Array | undefined {
  if (hex.length % 2 !== 0 || !/^[0-9a-fA-F]+$/.test(hex)) return undefined;
  const bytes = new Uint8Array(hex.length / 2);
  for (let index = 0; index < bytes.length; index += 1) {
    bytes[index] = Number.parseInt(hex.slice(index * 2, index * 2 + 2), 16);
  }
  return bytes;
}

export function verifyDiscordRequest(body: string, signature: string | null, timestamp: string | null, publicKey = env("DISCORD_PUBLIC_KEY")): boolean {
  if (!signature || !timestamp || !publicKey) return false;
  const key = hexToBytes(publicKey);
  const sig = hexToBytes(signature);
  if (!key || !sig || key.length !== 32 || sig.length !== 64) return false;
  const skew = Math.abs(Date.now() - Number(timestamp) * 1000);
  if (!Number.isFinite(skew) || skew > 5 * 60 * 1000) return false;
  const message = Buffer.from(timestamp + body);
  return nacl.sign.detached.verify(message, sig, key);
}

export function signDiscordBody(body: string, secretKey: Uint8Array, timestamp = String(Math.floor(Date.now() / 1000))): { signature: string; timestamp: string } {
  const signed = nacl.sign.detached(Buffer.from(timestamp + body), secretKey);
  return { signature: Buffer.from(signed).toString("hex"), timestamp };
}
