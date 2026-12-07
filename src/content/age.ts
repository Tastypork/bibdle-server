import { armor, Decrypter, Encrypter, generateIdentity, identityToRecipient } from "age-encryption";

export async function generateAgeIdentity(): Promise<{ identity: string; recipient: string }> {
  const identity = await generateIdentity();
  const recipient = await identityToRecipient(identity);
  return { identity, recipient };
}

export function extractIdentity(raw: string): string {
  const line = raw
    .split(/\r?\n/)
    .map((item) => item.trim())
    .find((item) => item.startsWith("AGE-SECRET-KEY-"));
  if (!line) throw new Error("BIBDLE_PUZZLE_KEY does not contain an age identity");
  return line;
}

/** Recipient lines in an age header. Does not decrypt and does not return the body. */
export function recipientStanzaTypes(ciphertext: Uint8Array): string[] {
  const headerEnd = Buffer.from(ciphertext).indexOf("\n---");
  if (headerEnd < 0) throw new Error("age header is missing its end marker");
  const header = Buffer.from(ciphertext.subarray(0, headerEnd)).toString("utf8");
  return header
    .split("\n")
    .filter((line) => line.startsWith("-> "))
    .map((line) => line.slice(3).split(" ")[0] ?? "");
}

export function extractRecipient(raw: string): string {
  const line = raw
    .split(/\r?\n/)
    .map((item) => item.trim())
    .find((item) => item.startsWith("age1"));
  if (!line) {
    throw new Error(
      "content/recipient.pub is still a placeholder. Replace it with an age recipient (age1...) before encrypting.",
    );
  }
  return line;
}

export async function encryptString(plaintext: string, recipient: string): Promise<string> {
  const encrypter = new Encrypter();
  encrypter.addRecipient(recipient);
  const ciphertext = await encrypter.encrypt(plaintext);
  return armor.encode(ciphertext);
}

export async function decryptString(armored: string, identity: string): Promise<string> {
  const decrypter = new Decrypter();
  decrypter.addIdentity(extractIdentity(identity));
  const decoded = armor.decode(armored);
  return decrypter.decrypt(decoded, "text");
}
