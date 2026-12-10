import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { Resvg, initWasm } from "@resvg/resvg-wasm";
import { MODE_BOX_LABEL, MODE_ORDER } from "../modes.ts";
import { defaultAvatarUrl, isDiscordAvatarUrl } from "./avatar-url.ts";

export { defaultAvatarIndex, defaultAvatarUrl, isDiscordAvatarUrl } from "./avatar-url.ts";

const here = dirname(fileURLToPath(import.meta.url));

/** Logical pixels. The PNG is this layout multiplied by CHANNEL_IMAGE_SCALE. */
const PAD_X = 32;
const PAD_Y = 20;
const TITLE_SIZE = 16;
const TITLE_GAP = 16;
const AVATAR = 80;
const AVATAR_GAP = 12;
const BOX_BASE = 28;
const BOX_GAP = 6;
/** Font size is this fraction of the rendered box side, and never under BOX_LABEL_MIN_PX. */
const BOX_LABEL_FONT_RATIO = 0.4;
const BOX_LABEL_MIN_PX = 12;
/** Gap from the bottom of the label to the top of the box, as a fraction of the rendered box. */
const BOX_LABEL_GAP_RATIO = 0.15;
/** Label row height between the avatar and the boxes: font ratio plus gap ratio. */
const BOX_LABEL_ROW_RATIO = 0.55;
/** S/S is about this fraction of the box wide at the design font size. */
const BOX_LABEL_WIDE_RATIO = 0.75;
const BOX_LABEL_WEIGHT = 700;
export const BOX_LABEL_ON_LIGHT = "#5A5A5A";
export const BOX_LABEL_ON_DARK = "#D8D8D8";
const BOX_LABEL_CONTRAST = 4.5;
const PANEL_GAP_X = 20;
const PANEL_GAP_Y = 18;
const COLUMNS = 4;
const TITLE_ONLY_INNER = 300;
const BADGE_H = 22;
const BADGE_SIZE = 13;
const BADGE_FLAME_W = 9;
const BADGE_FLAME_H = 12;
const BADGE_PAD = 7;
const BADGE_GAP = 3;
/** Inter SemiBold digits are close to 0.62em wide. The number is centred in its slot, so a small error does not show. */
const BADGE_DIGIT = BADGE_SIZE * 0.62;

export const CHANNEL_IMAGE_SCALE = 2;
export const CHANNEL_IMAGE_FILENAME = "bibdle.png";

export const CHANNEL_PALETTE = {
  background: "#1a1428",
  title: "#b7ad9a",
  /** Muted panel text. Box labels use it when it clears 4.5:1 on the background. */
  secondaryText: "#b7ad9a",
  ring: "#e7d7a8",
  badge: "#1a1428",
  badgeText: "#f4ead2",
  flame: "#f08a3c",
  flameCore: "#ffd27a",
  green: "#1f8a5b",
  yellow: "#e0b045",
  orange: "#e07a32",
  red: "#c84545",
  gray: "#3c3654",
  marker: "#f3e2b3",
} as const;

const PLACEHOLDERS = ["#5c4d8a", "#2f6f6a", "#8a5a3b", "#3d5a80", "#6b3f5b", "#3f6b4a"] as const;

export type ChannelPlayer = {
  discordUserId: string;
  /** Preferred custom avatar. Null when the player has only Discord's default. */
  avatarUrl: string | null;
  /**
   * Custom URLs to try before the default, guild then global.
   * When set, a failed fetch falls through this list. avatarUrl is tried too
   * if it was left off the list.
   */
  avatarChain?: readonly (string | null)[];
  boxes: readonly string[];
  inProgress: readonly boolean[];
  /** Daily streak. A badge is drawn over the avatar when it is 1 or more. */
  streak: number;
};

export type ChannelCard = {
  puzzleNumber: number | null;
  players: readonly ChannelPlayer[];
};

export type ChannelImageBox = {
  x: number;
  y: number;
  w: number;
  h: number;
  /** A point on the fill, away from the color-blind mark and the in-progress pip. */
  fillX: number;
  fillY: number;
  marker: { cx: number; cy: number };
};

export type ChannelImageBadge = {
  x: number;
  y: number;
  w: number;
  h: number;
  /** A point on the badge fill, left of the flame. */
  fillX: number;
  fillY: number;
  flame: { x: number; y: number; w: number; h: number };
  text: { x: number; y: number; value: string };
};

export type ChannelImageLabel = {
  text: string;
  /** Center of the label, above the box. */
  x: number;
  /** Baseline. The gap from here to the box top is 0.15 × the box. */
  y: number;
  size: number;
  weight: number;
  fill: string;
};

export type ChannelImagePanel = {
  avatar: { cx: number; cy: number; r: number };
  /** Null when the player has no streak to show. */
  badge: ChannelImageBadge | null;
  labels: ChannelImageLabel[];
  boxes: ChannelImageBox[];
};

export type ChannelBoxMetrics = {
  /** Logical box side. The rendered side is this times the scale. */
  box: number;
  rendered: number;
  fontPx: number;
  font: number;
  gap: number;
  row: number;
  weight: number;
};

/** WCAG contrast ratio of two #rrggbb colors. */
export function contrastRatio(foreground: string, background: string): number {
  const lighter = Math.max(relativeLuminance(foreground), relativeLuminance(background));
  const darker = Math.min(relativeLuminance(foreground), relativeLuminance(background));
  return (lighter + 0.05) / (darker + 0.05);
}

/**
 * One neutral label color. The secondary text wins when it clears 4.5:1.
 * Otherwise a dark panel gets a light gray and a light panel gets a dark gray.
 */
export function boxLabelFill(background: string = CHANNEL_PALETTE.background, secondary: string = CHANNEL_PALETTE.secondaryText): string {
  if (contrastRatio(secondary, background) >= BOX_LABEL_CONTRAST) return secondary;
  return relativeLuminance(background) >= 0.4 ? BOX_LABEL_ON_LIGHT : BOX_LABEL_ON_DARK;
}

/**
 * Box size in logical pixels. If a 12px label would be wider than the box,
 * the box grows instead of the label shrinking. S/S stays the same font size.
 */
export function channelBoxMetrics(scale = CHANNEL_IMAGE_SCALE): ChannelBoxMetrics {
  const minRendered = Math.max(BOX_LABEL_MIN_PX / BOX_LABEL_FONT_RATIO, (BOX_LABEL_WIDE_RATIO * BOX_LABEL_MIN_PX) / BOX_LABEL_FONT_RATIO);
  const rendered = Math.max(BOX_BASE * scale, minRendered);
  const box = rendered / scale;
  const fontPx = Math.max(BOX_LABEL_MIN_PX, BOX_LABEL_FONT_RATIO * rendered);
  return {
    box,
    rendered,
    fontPx,
    font: fontPx / scale,
    gap: BOX_LABEL_GAP_RATIO * box,
    row: BOX_LABEL_ROW_RATIO * box,
    weight: BOX_LABEL_WEIGHT,
  };
}

const BOX_METRICS = channelBoxMetrics();
const BOX = BOX_METRICS.box;
const LABEL_FILL = boxLabelFill();

export type ChannelImageLayout = {
  width: number;
  height: number;
  columns: number;
  rows: number;
  titleOnly: boolean;
  title: { x: number; y: number; size: number };
  panels: ChannelImagePanel[];
};

export type AvatarLoader = (url: string) => Promise<Uint8Array | null>;

type Renderer = (card: ChannelCard) => Promise<Uint8Array>;

let rendererOverride: Renderer | null = null;
let avatarLoader: AvatarLoader = fetchAvatar;
let wasmReady: Promise<void> | undefined;
let fontCache: Uint8Array | undefined;

export function setChannelImageRenderer(renderer: Renderer | null): void {
  rendererOverride = renderer;
}

export function setAvatarLoader(loader: AvatarLoader | null): void {
  avatarLoader = loader ?? fetchAvatar;
}

export function channelTitle(puzzleNumber: number | null): string {
  const number =
    typeof puzzleNumber === "number" && Number.isInteger(puzzleNumber) && puzzleNumber >= 0
      ? String(puzzleNumber)
      : "?";
  return `Bibdle No. ${number}`;
}

export function placeholderColor(userId: string): string {
  let hash = 0;
  for (const char of userId) hash = (Math.imul(hash, 33) + char.charCodeAt(0)) >>> 0;
  return PLACEHOLDERS[hash % PLACEHOLDERS.length] ?? PLACEHOLDERS[0];
}

/** The number shown on a streak badge, or null when no badge is drawn. */
export function streakLabel(streak: number): string | null {
  if (!Number.isFinite(streak) || streak < 1) return null;
  const whole = Math.floor(streak);
  return whole > 999 ? "999+" : String(whole);
}

function badgeFor(avatar: { cx: number; cy: number; r: number }, streak: number): ChannelImageBadge | null {
  const value = streakLabel(streak);
  if (!value) return null;
  const textW = value.length * BADGE_DIGIT;
  const w = BADGE_PAD + BADGE_FLAME_W + BADGE_GAP + textW + BADGE_PAD;
  const x = avatar.cx + avatar.r + 4 - w;
  const y = avatar.cy + avatar.r + 2 - BADGE_H;
  const flameX = x + BADGE_PAD;
  return {
    x,
    y,
    w,
    h: BADGE_H,
    fillX: x + 3.5,
    fillY: y + BADGE_H / 2,
    flame: { x: flameX, y: y + (BADGE_H - BADGE_FLAME_H) / 2, w: BADGE_FLAME_W, h: BADGE_FLAME_H },
    text: { x: flameX + BADGE_FLAME_W + BADGE_GAP + textW / 2, y: y + BADGE_H / 2 + BADGE_SIZE * 0.36, value },
  };
}

export function channelImageLayout(
  panelCount: number,
  minInnerWidth = 0,
  streaks: readonly number[] = [],
): ChannelImageLayout {
  const count = Math.max(0, panelCount);
  const boxRow = 5 * BOX + 4 * BOX_GAP;
  const panelW = Math.max(AVATAR, boxRow);
  const labelRow = BOX_METRICS.row;
  const panelH = AVATAR + AVATAR_GAP + labelRow + BOX;
  const columns = count === 0 ? 0 : Math.min(COLUMNS, count);
  const rows = count === 0 ? 0 : Math.ceil(count / COLUMNS);
  const gridW = columns === 0 ? 0 : columns * panelW + (columns - 1) * PANEL_GAP_X;
  const inner = Math.max(gridW, minInnerWidth, count === 0 ? TITLE_ONLY_INNER : 0);
  const width = Math.round(PAD_X * 2 + inner);
  const titleBaseline = PAD_Y + Math.round(TITLE_SIZE * 0.82);
  const panelsTop = titleBaseline + (count === 0 ? 0 : TITLE_GAP);
  const panelsH = rows === 0 ? 0 : rows * panelH + (rows - 1) * PANEL_GAP_Y;
  const bottomPad = count === 0 ? PAD_Y + 10 : PAD_Y;
  const height = Math.round(panelsTop + panelsH + bottomPad);
  const gridX = PAD_X + (inner - gridW) / 2;
  const panels: ChannelImagePanel[] = [];
  for (let index = 0; index < count; index += 1) {
    const column = index % COLUMNS;
    const row = Math.floor(index / COLUMNS);
    const x = gridX + column * (panelW + PANEL_GAP_X);
    const y = panelsTop + row * (panelH + PANEL_GAP_Y);
    const boxesX = x + (panelW - boxRow) / 2;
    const boxesY = y + AVATAR + AVATAR_GAP + labelRow;
    const boxes: ChannelImageBox[] = [];
    const labels: ChannelImageLabel[] = [];
    for (let box = 0; box < 5; box += 1) {
      const boxX = boxesX + box * (BOX + BOX_GAP);
      const mode = MODE_ORDER[box];
      boxes.push({
        x: boxX,
        y: boxesY,
        w: BOX,
        h: BOX,
        fillX: boxX + 4,
        fillY: boxesY + BOX * 0.5,
        marker: { cx: boxX + BOX * 0.8, cy: boxesY + BOX * 0.2 },
      });
      labels.push({
        text: mode ? MODE_BOX_LABEL[mode] : "",
        x: boxX + BOX / 2,
        y: boxesY - BOX_METRICS.gap,
        size: BOX_METRICS.font,
        weight: BOX_METRICS.weight,
        fill: LABEL_FILL,
      });
    }
    const avatar = { cx: x + panelW / 2, cy: y + AVATAR / 2, r: AVATAR / 2 };
    panels.push({ avatar, badge: badgeFor(avatar, streaks[index] ?? 0), labels, boxes });
  }
  return {
    width,
    height,
    columns,
    rows,
    titleOnly: count === 0,
    title: { x: width / 2, y: titleBaseline, size: TITLE_SIZE },
    panels,
  };
}

export async function renderChannelImage(card: ChannelCard): Promise<Uint8Array> {
  if (rendererOverride) return rendererOverride(card);
  const rendered = await renderChannelCard(card);
  return rendered.png;
}

export async function renderChannelCard(card: ChannelCard): Promise<{ png: Uint8Array; layout: ChannelImageLayout }> {
  await ensureWasm();
  const title = channelTitle(card.puzzleNumber);
  const layout = channelImageLayout(
    card.players.length,
    0,
    card.players.map((player) => player.streak),
  );
  const images = new Map<string, Uint8Array>();
  const avatars: Array<Uint8Array | null> = [];
  for (let index = 0; index < card.players.length; index += 1) {
    const player = card.players[index];
    const bytes = player ? await loadAvatar(player) : null;
    avatars.push(bytes);
    if (bytes) images.set(avatarHref(index), bytes);
  }
  const svg = cardSvg(layout, title, card.players, avatars);
  const resvg = new Resvg(svg, {
    fitTo: { mode: "zoom", value: CHANNEL_IMAGE_SCALE },
    font: {
      fontBuffers: [fontBytes().slice()],
      defaultFontFamily: "Inter",
      sansSerifFamily: "Inter",
    },
    textRendering: 1,
    shapeRendering: 2,
  });
  try {
    const pending = new Set(resvg.imagesToResolve() as string[]);
    for (const [href, bytes] of images) {
      if (!pending.has(href)) {
        const error = new Error("channel image avatar was not attached");
        error.name = "ChannelImageError";
        throw error;
      }
      resvg.resolveImage(href, bytes);
    }
    const rendered = resvg.render();
    try {
      const png = rendered.asPng();
      if (!isPng(png)) {
        const error = new Error("channel image was not a png");
        error.name = "ChannelImageError";
        throw error;
      }
      return { png, layout };
    } finally {
      rendered.free();
    }
  } finally {
    resvg.free();
  }
}

function avatarHostAllowed(value: string, initial: boolean): boolean {
  if (initial) return isDiscordAvatarUrl(value);
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  if (url.protocol !== "https:" || url.username !== "" || url.password !== "") return false;
  if (url.port !== "" && url.port !== "443") return false;
  const host = url.hostname.toLowerCase();
  return host === "cdn.discordapp.com" || host === "media.discordapp.net";
}

function sizedAvatar(url: string): string {
  const parsed = new URL(url);
  parsed.searchParams.set("size", "128");
  return parsed.toString();
}

/**
 * Guild, then global, then Discord's default. A failed fetch, a non-PNG, or a
 * thrown loader moves to the next URL. Null lets the card draw its placeholder.
 * This never throws: a bad avatar must not fail the post.
 */
async function loadAvatar(player: ChannelPlayer): Promise<Uint8Array | null> {
  for (const url of avatarCandidates(player)) {
    let bytes: Uint8Array | null = null;
    try {
      bytes = await avatarLoader(sizedAvatar(url));
    } catch {
      bytes = null;
    }
    if (bytes && isPng(bytes)) return bytes;
  }
  return null;
}

function avatarCandidates(player: ChannelPlayer): string[] {
  const seen = new Set<string>();
  const urls: string[] = [];
  const add = (url: string | null | undefined) => {
    if (!url || seen.has(url) || !isDiscordAvatarUrl(url)) return;
    seen.add(url);
    urls.push(url);
  };
  if (player.avatarChain) {
    for (const url of player.avatarChain) add(url);
    add(player.avatarUrl);
  } else {
    add(player.avatarUrl);
  }
  add(defaultAvatarUrl(player.discordUserId));
  return urls;
}

async function fetchAvatar(url: string): Promise<Uint8Array | null> {
  let current = url;
  for (let hop = 0; hop < 3; hop += 1) {
    if (!avatarHostAllowed(current, hop === 0)) return null;
    let response: Response;
    try {
      response = await globalThis.fetch(current, { redirect: "manual", signal: AbortSignal.timeout(4_000) });
    } catch {
      return null;
    }
    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get("location");
      if (!location) return null;
      current = new URL(location, current).toString();
      continue;
    }
    if (!response.ok) return null;
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (!isPng(bytes) || bytes.byteLength > 1_000_000) return null;
    return bytes;
  }
  return null;
}

function isPng(bytes: Uint8Array): boolean {
  return bytes.length >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47;
}

function avatarHref(index: number): string {
  return `https://bibdle.invalid/avatars/${index}.png`;
}

function cardSvg(
  layout: ChannelImageLayout,
  title: string,
  players: readonly ChannelPlayer[],
  avatars: ReadonlyArray<Uint8Array | null>,
): string {
  const clips: string[] = [];
  const body: string[] = [];
  body.push(`<rect width="${num(layout.width)}" height="${num(layout.height)}" fill="${CHANNEL_PALETTE.background}"/>`);
  body.push(
    `<text x="${num(layout.title.x)}" y="${num(layout.title.y)}" text-anchor="middle" font-family="Inter" font-size="${TITLE_SIZE}" fill="${CHANNEL_PALETTE.title}">${escapeXml(title)}</text>`,
  );
  layout.panels.forEach((panel, index) => {
    const player = players[index];
    const bytes = avatars[index];
    const placeholder = placeholderColor(player?.discordUserId ?? String(index));
    const { cx, cy, r } = panel.avatar;
    body.push(`<circle cx="${num(cx)}" cy="${num(cy)}" r="${num(r)}" fill="${bytes ? "#241c33" : placeholder}"/>`);
    if (bytes) {
      clips.push(`<clipPath id="av${index}"><circle cx="${num(cx)}" cy="${num(cy)}" r="${num(r)}"/></clipPath>`);
      body.push(
        `<image href="${avatarHref(index)}" x="${num(cx - r)}" y="${num(cy - r)}" width="${num(r * 2)}" height="${num(r * 2)}" clip-path="url(#av${index})" preserveAspectRatio="xMidYMid slice"/>`,
      );
    }
    body.push(
      `<circle cx="${num(cx)}" cy="${num(cy)}" r="${num(r)}" fill="none" stroke="${CHANNEL_PALETTE.ring}" stroke-width="3"/>`,
    );
    if (panel.badge) body.push(badgeSvg(panel.badge));
    for (const label of panel.labels) body.push(labelSvg(label));
    panel.boxes.forEach((box, boxIndex) => {
      const color = boxColor(player?.boxes[boxIndex] ?? "gray");
      const inProgress = color === "gray" && player?.inProgress[boxIndex] === true;
      const fill = CHANNEL_PALETTE[color];
      body.push(
        `<rect x="${num(box.x)}" y="${num(box.y)}" width="${BOX}" height="${BOX}" rx="6" fill="${fill}"${color === "gray" ? ' stroke="#6e6888" stroke-width="1.5"' : ""}/>`,
      );
      body.push(boxMark(color, box, inProgress));
    });
  });
  return `<?xml version="1.0" encoding="UTF-8"?><svg width="${num(layout.width)}" height="${num(layout.height)}" viewBox="0 0 ${num(layout.width)} ${num(layout.height)}" xmlns="http://www.w3.org/2000/svg">${clips.length ? `<defs>${clips.join("")}</defs>` : ""}${body.join("")}</svg>`;
}

function labelSvg(label: ChannelImageLabel): string {
  return `<text x="${num(label.x)}" y="${num(label.y)}" text-anchor="middle" font-family="Inter" font-weight="${label.weight}" font-size="${num(label.size)}" fill="${label.fill}">${escapeXml(label.text)}</text>`;
}

function badgeSvg(badge: ChannelImageBadge): string {
  const { flame, text } = badge;
  // The flame is drawn in a 9 by 12 box and scaled to the slot.
  const sx = flame.w / 9;
  const sy = flame.h / 12;
  const at = `translate(${num(flame.x)} ${num(flame.y)}) scale(${num(sx)} ${num(sy)})`;
  return [
    `<rect x="${num(badge.x)}" y="${num(badge.y)}" width="${num(badge.w)}" height="${num(badge.h)}" rx="${num(badge.h / 2)}" fill="${CHANNEL_PALETTE.badge}" stroke="${CHANNEL_PALETTE.ring}" stroke-width="1.5"/>`,
    `<path transform="${at}" d="M4.9 0C5.3 2.2 7 3.3 8 5.1C8.7 6.3 9 7.3 9 8.2C9 10.4 7.1 12 4.5 12C1.9 12 0 10.4 0 8.2C0 6.6 0.8 5.4 1.9 4.3C2.1 5.3 2.6 5.9 3.2 6.2C3 4 3.6 1.7 4.9 0Z" fill="${CHANNEL_PALETTE.flame}"/>`,
    `<path transform="${at}" d="M4.6 6.4C5.4 7.4 6.6 8.2 6.6 9.5C6.6 10.6 5.7 11.3 4.5 11.3C3.3 11.3 2.4 10.6 2.4 9.5C2.4 8.3 3.6 7.6 4.6 6.4Z" fill="${CHANNEL_PALETTE.flameCore}"/>`,
    `<text x="${num(text.x)}" y="${num(text.y)}" text-anchor="middle" font-family="Inter" font-size="${BADGE_SIZE}" fill="${CHANNEL_PALETTE.badgeText}">${escapeXml(text.value)}</text>`,
  ].join("");
}

function boxColor(box: string): "green" | "yellow" | "orange" | "red" | "gray" {
  if (box === "green" || box === "yellow" || box === "orange" || box === "red" || box === "gray") return box;
  return "gray";
}

function boxMark(color: "green" | "yellow" | "orange" | "red" | "gray", box: ChannelImageBox, inProgress: boolean): string {
  const x = box.x;
  const y = box.y;
  const cx = x + BOX / 2;
  const cy = y + BOX / 2;
  if (color === "green") {
    return `<path d="M${num(x + BOX * 0.26)} ${num(y + BOX * 0.52)} L${num(x + BOX * 0.44)} ${num(y + BOX * 0.7)} L${num(x + BOX * 0.76)} ${num(y + BOX * 0.32)}" fill="none" stroke="#f7fff9" stroke-width="${num(BOX * 0.12)}" stroke-linecap="round" stroke-linejoin="round"/>`;
  }
  if (color === "yellow") {
    return `<circle cx="${num(cx)}" cy="${num(cy)}" r="${num(BOX * 0.16)}" fill="#3a2c10"/>`;
  }
  if (color === "orange") {
    return `<polygon points="${num(cx)},${num(y + BOX * 0.28)} ${num(x + BOX * 0.72)},${num(cy)} ${num(cx)},${num(y + BOX * 0.72)} ${num(x + BOX * 0.28)},${num(cy)}" fill="#3a220f"/>`;
  }
  if (color === "red") {
    const left = x + BOX * 0.3;
    const right = x + BOX * 0.7;
    const top = y + BOX * 0.3;
    const bottom = y + BOX * 0.7;
    return `<path d="M${num(left)} ${num(top)} L${num(right)} ${num(bottom)} M${num(right)} ${num(top)} L${num(left)} ${num(bottom)}" fill="none" stroke="#fff6f4" stroke-width="${num(BOX * 0.11)}" stroke-linecap="round"/>`;
  }
  if (inProgress) {
    return `<circle cx="${num(box.marker.cx)}" cy="${num(box.marker.cy)}" r="${num(BOX * 0.14)}" fill="${CHANNEL_PALETTE.marker}"/>`;
  }
  return "";
}

function num(value: number): string {
  const rounded = Math.round(value * 100) / 100;
  return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(2);
}

function escapeXml(value: string): string {
  return value.replace(/[&<>"']/g, (char) => {
    if (char === "&") return "&amp;";
    if (char === "<") return "&lt;";
    if (char === ">") return "&gt;";
    if (char === '"') return "&quot;";
    return "&apos;";
  });
}

async function ensureWasm(): Promise<void> {
  if (!wasmReady) {
    wasmReady = initWasm(readFirst(wasmPaths())).catch((error: unknown) => {
      wasmReady = undefined;
      throw error;
    });
  }
  await wasmReady;
}

function fontBytes(): Uint8Array {
  if (!fontCache) fontCache = new Uint8Array(readFirst(fontPaths()));
  return fontCache;
}

function wasmPaths(): string[] {
  const relative = join("assets", "resvg", "resvg.wasm");
  const paths = [...walkUp(here, relative), ...assetRoots().map((root) => join(root, relative))];
  try {
    paths.push(createRequire(import.meta.url).resolve("@resvg/resvg-wasm/index_bg.wasm"));
  } catch {
    // The published function includes assets/resvg/resvg.wasm. The package copy is a local fallback.
  }
  for (const root of assetRoots()) {
    paths.push(join(root, "node_modules/@resvg/resvg-wasm/index_bg.wasm"));
  }
  return paths;
}

function fontPaths(): string[] {
  const relative = join("assets", "fonts", "Inter-SemiBold.ttf");
  return [...walkUp(here, relative), ...assetRoots().map((root) => join(root, relative))];
}

function assetRoots(): string[] {
  const roots = [process.cwd(), process.env.LAMBDA_TASK_ROOT];
  return roots.filter((root): root is string => typeof root === "string" && root.length > 0);
}

function walkUp(start: string, relative: string): string[] {
  const paths: string[] = [];
  let dir = start;
  for (let hop = 0; hop < 6; hop += 1) {
    paths.push(join(dir, relative));
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return paths;
}

function relativeLuminance(hex: string): number {
  const [red, green, blue] = [hex.slice(1, 3), hex.slice(3, 5), hex.slice(5, 7)].map((part) => {
    const channel = Number.parseInt(part, 16) / 255;
    return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * (red ?? 0) + 0.7152 * (green ?? 0) + 0.0722 * (blue ?? 0);
}

function readFirst(paths: string[]): Buffer {
  for (const path of paths) {
    try {
      return readFileSync(path);
    } catch {
      // The font and wasm sit next to the source in tests and in the function bundle on Netlify.
    }
  }
  const error = new Error("channel image asset missing");
  error.name = "ChannelImageError";
  throw error;
}
