import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { extractRecipient } from "../src/content/age.ts";
import { encryptParts, type ContentParts } from "../src/content/layout.ts";

function arg(name: string): string | undefined {
  const index = process.argv.indexOf(name);
  return index >= 0 ? process.argv[index + 1] : undefined;
}

async function readFirst(dir: string, names: string[]): Promise<string> {
  for (const name of names) {
    try {
      return await readFile(path.join(dir, name), "utf8");
    } catch {
      // try the next accepted filename
    }
  }
  throw new Error(`Missing one of ${names.join(", ")} in ${dir}`);
}

async function readFirstJson(dir: string, names: string[]): Promise<unknown> {
  return JSON.parse(await readFirst(dir, names));
}

const input = arg("--input");
const outDir = arg("--out") ?? path.resolve("content");
const pubkeyPath = arg("--pubkey") ?? path.resolve("content/recipient.txt");
if (!input) {
  console.error("Usage: npm run encrypt -- --input <plaintext-dir> [--out content] [--pubkey content/recipient.txt]");
  process.exit(1);
}

const recipient = extractRecipient(await readFile(pubkeyPath, "utf8"));
const parts: ContentParts = {
  classic: await readFirstJson(input, ["classic.json"]),
  quote: await readFirstJson(input, ["quote.json"]),
  emoji: await readFirstJson(input, ["emoji.json"]),
  verse: await readFirstJson(input, ["verse.json"]),
  scriptureOrShakespeare: await readFirstJson(input, ["scripture-or-shakespeare.json", "sss.json"]),
  schedule: await readFirstJson(input, ["schedule.json"]),
  census: await readFirstJson(input, ["census.json", "characters.census.json"]),
  kjv: await readFirstJson(input, ["kjv.json"]),
  shakespeare: await readFirst(input, ["pg100.txt", "shakespeare.txt"]),
};
const encrypted = await encryptParts(parts, recipient);
await mkdir(outDir, { recursive: true });
for (const [name, bytes] of encrypted) {
  await writeFile(path.join(outDir, name), bytes);
  console.log(`wrote ${name}`);
}
