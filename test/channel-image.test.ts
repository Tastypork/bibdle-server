import assert from "node:assert/strict";
import { createServer, type IncomingMessage } from "node:http";
import { afterEach, describe, it } from "node:test";
import { PNG } from "pngjs";
import { noteLaunch, upsertPlayer } from "../src/auth/players.ts";
import { sql } from "../src/db.ts";
import { resetDiscordRateLimits } from "../src/discord/api.ts";
import {
  BOX_LABEL_ON_DARK,
  BOX_LABEL_ON_LIGHT,
  CHANNEL_IMAGE_SCALE,
  CHANNEL_PALETTE,
  boxLabelFill,
  channelBoxMetrics,
  channelImageLayout,
  channelTitle,
  contrastRatio,
  defaultAvatarIndex,
  isDiscordAvatarUrl,
  placeholderColor,
  renderChannelCard,
  setAvatarLoader,
  setChannelImageRenderer,
  streakLabel,
  type ChannelPlayer,
} from "../src/discord/channel-image.ts";
import { MODE_BOX_LABEL, MODE_LABEL, MODE_ORDER } from "../src/modes.ts";
import { dayShareText } from "../src/game/share-text.ts";
import { playingLine, refreshLiveEmbed, resetLiveEmbedQueue, setLiveEmbedDebounce } from "../src/discord/live.ts";
import { runScheduledCloseOut } from "../src/game/closeout.ts";
import { addDays, laDateString, laHour, laMidnightUtc } from "../src/time.ts";
import { ANSWER_NAME, loadCorpus } from "./corpus.ts";
import { signIn, useDatabase } from "./harness.ts";

useDatabase();

type Hit = { method: string; path: string; body: Buffer };

const savedEnv = new Map<string, string | undefined>();

function rememberEnv(name: string, value: string | undefined): void {
  if (!savedEnv.has(name)) savedEnv.set(name, process.env[name]);
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
}

afterEach(() => {
  resetLiveEmbedQueue();
  setLiveEmbedDebounce(50);
  resetDiscordRateLimits();
  setChannelImageRenderer(null);
  globalThis.fetch = originalFetch;
  for (const [name, value] of savedEnv) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  savedEnv.clear();
});

const originalFetch = globalThis.fetch;

describe("channel image", () => {
  it("lists names with is and are", () => {
    assert.equal(playingLine([]), "No finished games yet.");
    assert.equal(playingLine(["  Ada  "]), "Ada is playing");
    assert.equal(playingLine(["Ada", "Bo"]), "Ada and Bo are playing");
    assert.equal(playingLine(["Ada", "Bo", "Cy"]), "Ada, Bo and Cy are playing");
    assert.equal(playingLine(["Ada", "Bo", "Cy", "Dee"]), "Ada, Bo, Cy and Dee are playing");
    assert.equal(playingLine(["", "  Bo\n"]), "Player and Bo are playing");
    assert.equal(channelTitle(42), "Bibdle No. 42");
    assert.equal(channelTitle(null), "Bibdle No. ?");
  });

  it("keeps avatar fetches on Discord's CDN", () => {
    assert.equal(defaultAvatarIndex("user-1"), 0);
    assert.equal(defaultAvatarIndex("4194304"), 1);
    assert.equal(defaultAvatarIndex("25165824"), 0);
    assert.equal(isDiscordAvatarUrl("https://cdn.discordapp.com/avatars/1/abc.png"), true);
    assert.equal(isDiscordAvatarUrl("https://cdn.discordapp.com/embed/avatars/2.png"), true);
    assert.equal(isDiscordAvatarUrl("https://cdn.discordapp.com/avatars/1/abc.png?size=128"), true);
    assert.equal(isDiscordAvatarUrl("http://cdn.discordapp.com/avatars/1/abc.png"), false);
    assert.equal(isDiscordAvatarUrl("https://cdn.discordapp.com/banners/1/abc.png"), false);
    assert.equal(isDiscordAvatarUrl("https://evil.example/avatars/1/a.png"), false);
    assert.equal(isDiscordAvatarUrl("https://cdn.discordapp.com.evil/avatars/1/a.png"), false);
    assert.equal(isDiscordAvatarUrl("https://127.0.0.1/avatars/1/a.png"), false);
    assert.equal(isDiscordAvatarUrl("https://user:pass@cdn.discordapp.com/avatars/1/a.png"), false);
  });

  it("wraps panels in rows of 4 and leaves a title-only card with no panels", () => {
    const none = channelImageLayout(0, 0);
    const one = channelImageLayout(1, 0);
    const four = channelImageLayout(4, 0);
    const five = channelImageLayout(5, 0);
    const eight = channelImageLayout(8, 0);
    assert.equal(none.titleOnly, true);
    assert.equal(none.rows, 0);
    assert.equal(none.panels.length, 0);
    assert.ok(none.height < one.height);
    assert.equal(four.columns, 4);
    assert.equal(four.rows, 1);
    assert.equal(five.columns, 4);
    assert.equal(five.rows, 2);
    assert.equal(five.width, four.width);
    assert.ok(five.height > four.height);
    assert.equal(five.panels[4]?.avatar.cx, five.panels[0]?.avatar.cx);
    assert.ok((five.panels[4]?.avatar.cy ?? 0) > (five.panels[0]?.avatar.cy ?? 0));
    assert.equal(five.panels[3]?.avatar.cy, five.panels[0]?.avatar.cy);
    assert.ok((five.panels[3]?.avatar.cx ?? 0) > (five.panels[0]?.avatar.cx ?? 0));
    assert.equal(eight.rows, 2);
    assert.equal(eight.panels[7]?.avatar.cx, eight.panels[3]?.avatar.cx);
    assert.equal(one.panels[0]?.boxes.length, 5);
    assert.deepEqual(
      one.panels[0]?.labels.map((label) => label.text),
      MODE_ORDER.map((mode) => MODE_BOX_LABEL[mode]),
    );
    assert.deepEqual(
      MODE_ORDER.map((mode) => MODE_BOX_LABEL[mode]),
      ["C", "Q", "E", "V", "S/S"],
    );
    assert.equal(MODE_LABEL.shakespeare, "Scripture or Shakespeare");
    assert.equal(dayShareText({ puzzleNumber: 1, boxes: ["green", "gray", "gray", "gray", "gray"] }).includes("S/S"), false);
    const metrics = channelBoxMetrics();
    assert.ok(metrics.fontPx >= 12);
    assert.ok(metrics.rendered >= 12 / 0.4);
    assert.ok(metrics.fontPx <= metrics.rendered);
    const grown = channelBoxMetrics(1);
    assert.equal(grown.fontPx, 12);
    assert.ok(grown.rendered >= 12 / 0.4);
    assert.ok(0.75 * (grown.fontPx / 0.4) <= grown.rendered);
    const panel = one.panels[0];
    assert.ok(panel);
    panel.labels.forEach((label, index) => {
      const box = panel.boxes[index];
      assert.ok(box);
      assert.equal(label.x, box.x + box.w / 2);
      assert.equal(label.y, box.y - metrics.gap);
      assert.equal(label.size * CHANNEL_IMAGE_SCALE, metrics.fontPx);
      assert.equal(label.weight, 700);
      assert.equal(label.fill, boxLabelFill());
      assert.ok(contrastRatio(label.fill, CHANNEL_PALETTE.background) >= 4.5);
      assert.equal(new Set<string>([CHANNEL_PALETTE.green, CHANNEL_PALETTE.yellow, CHANNEL_PALETTE.orange, CHANNEL_PALETTE.red]).has(label.fill), false);
    });
    assert.equal(panel.boxes[1]!.x - panel.boxes[0]!.x, panel.boxes[0]!.w + 6);
    assert.ok(Math.abs(panel.boxes[0]!.y - (panel.avatar.cy + panel.avatar.r + 12 + metrics.row)) < 0.01);
    const wrapped = five.panels[4];
    assert.deepEqual(
      wrapped?.labels.map((label) => label.text),
      ["C", "Q", "E", "V", "S/S"],
    );
    assert.equal(boxLabelFill("#ffffff", "#ffffff"), BOX_LABEL_ON_LIGHT);
    assert.equal(boxLabelFill("#000000", "#000000"), BOX_LABEL_ON_DARK);
    assert.ok(contrastRatio(BOX_LABEL_ON_LIGHT, "#ffffff") >= 4.5);
    assert.ok(contrastRatio(BOX_LABEL_ON_DARK, "#000000") >= 4.5);
  });

  it("sizes the streak badge to its number and draws none without a streak", () => {
    assert.equal(streakLabel(0), null);
    assert.equal(streakLabel(-3), null);
    assert.equal(streakLabel(Number.NaN), null);
    assert.equal(streakLabel(1), "1");
    assert.equal(streakLabel(42), "42");
    assert.equal(streakLabel(1500), "999+");
    const layout = channelImageLayout(4, 0, [0, 3, 45, 678]);
    const [none, one, two, three] = layout.panels.map((panel) => panel.badge);
    assert.equal(none, null);
    assert.ok(one && two && three);
    assert.ok(one.w < two.w && two.w < three.w);
    assert.equal(one.h, two.h);
    for (const [index, badge] of [one, two, three].entries()) {
      const avatar = layout.panels[index + 1]?.avatar;
      assert.ok(avatar);
      // Right edge and bottom edge stay just outside the avatar ring, whatever the width.
      assert.equal(badge.x + badge.w, avatar.cx + avatar.r + 4);
      assert.equal(badge.y + badge.h, avatar.cy + avatar.r + 2);
      assert.ok(badge.x > avatar.cx - avatar.r);
    }
    // A badge never changes the card size or where the boxes sit.
    const plain = channelImageLayout(4, 0);
    assert.equal(layout.width, plain.width);
    assert.equal(layout.height, plain.height);
    assert.deepEqual(layout.panels[2]?.boxes, plain.panels[2]?.boxes);
    assert.equal(layout.title.size, 16);
  });

  it("renders a title and no player panels when nobody has finished", async () => {
    const rendered = await renderChannelCard({ puzzleNumber: 42, players: [] });
    const png = decode(rendered.png);
    assert.equal(rendered.layout.titleOnly, true);
    assert.equal(png.width, rendered.layout.width * CHANNEL_IMAGE_SCALE);
    assert.equal(png.height, rendered.layout.height * CHANNEL_IMAGE_SCALE);
    assert.equal(countNear(png, CHANNEL_PALETTE.green), 0);
    assert.equal(countNear(png, CHANNEL_PALETTE.yellow), 0);
    assert.equal(countNear(png, CHANNEL_PALETTE.orange), 0);
    assert.equal(countNear(png, CHANNEL_PALETTE.red), 0);
    assert.ok(countNear(png, CHANNEL_PALETTE.title) > 20);
    assert.equal(Buffer.from(rendered.png).includes(Buffer.from("points")), false);
  });

  it("draws five boxes, a round avatar, an in-progress marker, and a second row", async () => {
    const colors = [
      [220, 40, 40],
      [40, 180, 70],
      [40, 80, 210],
      [210, 180, 40],
      [180, 40, 190],
    ] as const;
    setAvatarLoader(async (url) => {
      const match = url.match(/\/avatars\/p(\d)\//);
      const rgb = match ? colors[Number(match[1])] : undefined;
      return rgb ? solidPng(rgb[0], rgb[1], rgb[2]) : null;
    });
    const players: ChannelPlayer[] = colors.map((_, index) => ({
      discordUserId: `p${index}`,
      avatarUrl: `https://cdn.discordapp.com/avatars/p${index}/hash.png`,
      boxes: index === 0 ? ["green", "yellow", "orange", "red", "gray"] : ["green", "gray", "gray", "gray", "gray"],
      inProgress: index === 0 ? [false, false, false, false, true] : [false, false, false, false, false],
      streak: index === 0 ? 12 : 0,
    }));
    const rendered = await renderChannelCard({ puzzleNumber: 42, players });
    const png = decode(rendered.png);
    const { layout } = rendered;
    assert.equal(layout.columns, 4);
    assert.equal(layout.rows, 2);
    assert.equal(layout.width, channelImageLayout(4, 0).width);
    assert.equal(png.width, layout.width * CHANNEL_IMAGE_SCALE);
    assert.equal(png.height, layout.height * CHANNEL_IMAGE_SCALE);
    const fills = ["green", "yellow", "orange", "red", "gray"] as const;
    const first = layout.panels[0];
    assert.ok(first);
    fills.forEach((name, index) => {
      const box = first.boxes[index];
      assert.ok(box);
      assert.ok(near(pixel(png, box.fillX, box.fillY), CHANNEL_PALETTE[name]), name);
    });
    const marked = first.boxes[4];
    const plain = first.boxes[0];
    assert.ok(marked && plain);
    assert.ok(near(pixel(png, marked.marker.cx, marked.marker.cy), CHANNEL_PALETTE.marker));
    assert.equal(near(pixel(png, plain.marker.cx, plain.marker.cy), CHANNEL_PALETTE.marker), false);
    layout.panels.forEach((panel, index) => {
      const rgb = colors[index];
      assert.ok(rgb);
      assert.ok(near(pixel(png, panel.avatar.cx, panel.avatar.cy), rgb));
      const outside = pixel(png, panel.avatar.cx - panel.avatar.r + 2, panel.avatar.cy - panel.avatar.r + 2);
      assert.equal(near(outside, rgb), false);
    });
    const badge = first.badge;
    assert.ok(badge);
    assert.equal(badge.text.value, "12");
    // The badge sits over the avatar's lower right and covers the picture there.
    assert.ok(Math.hypot(badge.fillX - first.avatar.cx, badge.fillY - first.avatar.cy) < first.avatar.r);
    assert.ok(badge.fillX > first.avatar.cx && badge.fillY > first.avatar.cy);
    assert.ok(near(pixel(png, badge.fillX, badge.fillY), CHANNEL_PALETTE.badge));
    assert.ok(near(pixel(png, badge.flame.x + badge.flame.w / 2, badge.flame.y + badge.flame.h * 0.45), CHANNEL_PALETTE.flame, 40));
    const second = layout.panels[1];
    assert.ok(second);
    assert.equal(second.badge, null);
    assert.ok(near(pixel(png, second.avatar.cx + 13, second.avatar.cy + 31), colors[1]));
    const bytes = Buffer.from(rendered.png);
    assert.equal(bytes.includes(Buffer.from("Zebraquill Sentinel Answer")), false);
    assert.equal(bytes.includes(Buffer.from("points")), false);
    assert.equal(bytes.includes(Buffer.from(ANSWER_NAME)), false);
  });

  it("uses Discord's default avatar when the custom one cannot be fetched, and does not follow a redirect off Discord", async () => {
    const requested: Array<{ url: string; redirect: RequestRedirect | undefined }> = [];
    const fallback = solidPng(20, 160, 90);
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      requested.push({ url, redirect: init?.redirect });
      if (url.includes("/embed/avatars/")) return new Response(Buffer.from(fallback));
      if (url.includes("/avatars/")) {
        return new Response(null, { status: 302, headers: { location: "http://127.0.0.1/secret" } });
      }
      return new Response("no", { status: 404 });
    }) as typeof fetch;
    setAvatarLoader(null);
    const rendered = await renderChannelCard({
      puzzleNumber: 7,
      players: [
        {
          discordUserId: "42",
          avatarUrl: "https://cdn.discordapp.com/avatars/42/abc.png",
          boxes: ["green", "gray", "gray", "gray", "gray"],
          inProgress: [false, false, false, false, false],
          streak: 1,
        },
      ],
    });
    assert.equal(requested.some((hit) => hit.url.startsWith("http://127.0.0.1")), false);
    assert.equal(requested.some((hit) => hit.url.includes("/embed/avatars/0.png")), true);
    assert.ok(requested.every((hit) => hit.redirect === "manual"));
    const png = decode(rendered.png);
    const avatar = rendered.layout.panels[0]?.avatar;
    assert.ok(avatar);
    assert.ok(near(pixel(png, avatar.cx, avatar.cy), [20, 160, 90]));
    setAvatarLoader(async () => null);
    const missing = await renderChannelCard({
      puzzleNumber: 7,
      players: [
        {
          discordUserId: "42",
          avatarUrl: null,
          boxes: ["gray", "gray", "gray", "gray", "gray"],
          inProgress: [false, false, false, false, false],
          streak: 0,
        },
      ],
    });
    const spot = missing.layout.panels[0]?.avatar;
    assert.ok(spot);
    assert.ok(near(pixel(decode(missing.png), spot.cx, spot.cy), placeholderColor("42")));
    assert.equal(near(pixel(decode(missing.png), spot.cx, spot.cy), CHANNEL_PALETTE.background), false);
  });

  it("posts a multipart message, edits it with a new attachment, and keeps mentions silent", async () => {
    await loadCorpus();
    const mock = await startMock();
    rememberEnv("DISCORD_API_BASE", mock.url);
    rememberEnv("DISCORD_BOT_TOKEN", "test-bot-token");
    setAvatarLoader(async () => solidPng(30, 140, 200));
    try {
      await noteLaunch("111", "222");
      const now = new Date();
      await refreshLiveEmbed("111", "222", { now });
      assert.equal(posts(mock.hits, "222").length, 1);
      assert.equal(edits(mock.hits, "222").length, 0);
      const created = payloadOf(posts(mock.hits, "222")[0]?.body ?? Buffer.alloc(0));
      assert.equal(created.content, "No finished games yet.");
      assert.deepEqual(created.allowed_mentions, { parse: [] });
      assert.equal(button(created).label, "Play now!");
      assert.equal(button(created).custom_id, "bibdle_play");
      const createdFile = attachment(created);
      assert.equal(createdFile.id, 0);
      assert.equal(createdFile.filename, "bibdle.png");
      assert.equal(String(createdFile.description).startsWith("Bibdle No."), true);
      const firstPng = pngOf(posts(mock.hits, "222")[0]?.body ?? Buffer.alloc(0));
      assert.equal(firstPng[0], 0x89);

      const ada = await signIn("user-ada", "Ada");
      const bo = await signIn("user-bo", "Bo");
      const cy = await signIn("user-cy", "Cy @everyone <@&123>");
      const today = laDateString(now);
      await finish(ada.player.id, today, "green", 6);
      await finish(bo.player.id, today, "yellow", 4);
      await finish(cy.player.id, today, "orange", 2);
      setLiveEmbedDebounce(20);
      await Promise.all([
        refreshLiveEmbed("111", "222", { now, playerId: ada.player.id }),
        refreshLiveEmbed("111", "222", { now, playerId: bo.player.id }),
        refreshLiveEmbed("111", "222", { now, playerId: cy.player.id }),
      ]);
      assert.equal(posts(mock.hits, "222").length, 1);
      assert.equal(edits(mock.hits, "222").length, 1);
      const edited = payloadOf(edits(mock.hits, "222")[0]?.body ?? Buffer.alloc(0));
      assert.equal(edited.content, "Ada, Bo and Cy @everyone <@&123> are playing");
      assert.deepEqual(edited.allowed_mentions, { parse: [] });
      assert.equal(Object.keys(edited.allowed_mentions as object).join(","), "parse");
      assert.equal(button(edited).label, "Play now!");
      assert.equal(button(edited).custom_id, "bibdle_play");
      const replaced = attachment(edited);
      assert.equal(replaced.id, 0);
      assert.equal(replaced.filename, "bibdle.png");
      assert.deepEqual(
        (edited.attachments as unknown[]).map((item) => (item as { id: number }).id),
        [0],
      );
      const secondPng = pngOf(edits(mock.hits, "222")[0]?.body ?? Buffer.alloc(0));
      assert.equal(secondPng[0], 0x89);
      assert.equal(Buffer.compare(firstPng, secondPng) === 0, false);
      const row = await sql().one<{ message_id: string }>(
        `SELECT message_id FROM live_embeds WHERE guild_id = '111' AND channel_id = '222'`,
      );
      assert.equal(row?.message_id, "msg-1");
      assert.equal(edits(mock.hits, "222")[0]?.path.endsWith("/msg-1"), true);
    } finally {
      await mock.close();
    }
  });

  it("keeps the previous image and does not post again when render or edit fails", async () => {
    await loadCorpus();
    setChannelImageRenderer(async () => {
      throw new Error("render down");
    });
    const blocked = await startMock();
    rememberEnv("DISCORD_API_BASE", blocked.url);
    rememberEnv("DISCORD_BOT_TOKEN", "test-bot-token");
    try {
      await noteLaunch("111", "222");
      await refreshLiveEmbed("111", "222", { now: new Date() });
      assert.equal(posts(blocked.hits, "222").length, 0);
      assert.equal(edits(blocked.hits, "222").length, 0);
    } finally {
      await blocked.close();
    }
    let renders = 0;
    setChannelImageRenderer(async (card) => {
      renders += 1;
      if (renders > 1) throw new Error("render down");
      return (await renderChannelCard(card)).png;
    });
    const mock = await startMock();
    rememberEnv("DISCORD_API_BASE", mock.url);
    rememberEnv("DISCORD_BOT_TOKEN", "test-bot-token");
    try {
      await noteLaunch("111", "222");
      const now = new Date();
      await refreshLiveEmbed("111", "222", { now });
      await refreshLiveEmbed("111", "222", { now });
      assert.equal(posts(mock.hits, "222").length, 1);
      assert.equal(edits(mock.hits, "222").length, 0);
      const row = await sql().one<{ message_id: string }>(
        `SELECT message_id FROM live_embeds WHERE guild_id = '111' AND channel_id = '222'`,
      );
      assert.equal(row?.message_id, "msg-1");
    } finally {
      await mock.close();
    }

    setChannelImageRenderer(null);
    const failingEdit = await startMock((hit) => {
      if (hit.method === "PATCH") return { status: 500, json: { message: "edit failed" } };
      return { status: 200, json: { id: "msg-kept" } };
    });
    rememberEnv("DISCORD_API_BASE", failingEdit.url);
    try {
      await noteLaunch("111", "333");
      const now = new Date();
      await refreshLiveEmbed("111", "333", { now });
      await refreshLiveEmbed("111", "333", { now });
      assert.equal(posts(failingEdit.hits, "333").length, 1);
      assert.equal(edits(failingEdit.hits, "333").length, 1);
      assert.equal(posts(failingEdit.hits, "222").length, 0);
      const kept = await sql().one<{ message_id: string }>(
        `SELECT message_id FROM live_embeds WHERE guild_id = '111' AND channel_id = '333'`,
      );
      assert.equal(kept?.message_id, "msg-kept");
    } finally {
      await failingEdit.close();
    }
  });

  it("still posts when the custom avatar fails and the default avatar is used", async () => {
    await loadCorpus();
    const requested: string[] = [];
    const fallback = solidPng(12, 180, 96);
    setAvatarLoader(async (url) => {
      requested.push(url);
      if (url.includes("/avatars/user-ada/")) return null;
      if (url.includes("127.0.0.1")) return solidPng(1, 2, 3);
      if (url.includes("/embed/avatars/")) return fallback;
      return null;
    });
    const mock = await startMock();
    rememberEnv("DISCORD_API_BASE", mock.url);
    rememberEnv("DISCORD_BOT_TOKEN", "test-bot-token");
    try {
      const ada = await signIn("user-ada", "Ada Fallback");
      await upsertPlayer("user-ada", "Ada Fallback", "http://127.0.0.1/secret.png");
      await noteLaunch("111", "222");
      const now = new Date();
      await finish(ada.player.id, laDateString(now), "green", 6);
      await refreshLiveEmbed("111", "222", { now, playerId: ada.player.id });
      assert.equal(posts(mock.hits, "222").length, 1);
      assert.equal(requested.some((url) => url.includes("127.0.0.1")), false);
      assert.equal(requested.some((url) => url.includes("/embed/avatars/")), true);
      const body = payloadOf(posts(mock.hits, "222")[0]?.body ?? Buffer.alloc(0));
      assert.equal(body.content, "Ada Fallback is playing");
      const png = decode(pngOf(posts(mock.hits, "222")[0]?.body ?? Buffer.alloc(0)));
      const described = String(attachment(body).description);
      const puzzleNumber = described === "Bibdle No. ?" ? null : Number(described.slice("Bibdle No. ".length));
      const direct = await renderChannelCard({
        puzzleNumber,
        players: [
          {
            discordUserId: "user-ada",
            avatarUrl: null,
            boxes: ["green", "gray", "gray", "gray", "gray"],
            inProgress: [false, false, false, false, false],
            streak: 1,
          },
        ],
      });
      const avatar = direct.layout.panels[0]?.avatar;
      assert.ok(avatar);
      assert.ok(near(pixel(png, avatar.cx, avatar.cy), [12, 180, 96]));
    } finally {
      await mock.close();
    }
  });

  it("orders the summary image like yesterday's rank and leaves answers out of the png", async () => {
    await loadCorpus();
    const colors: Record<string, [number, number, number]> = {
      eve: [224, 32, 32],
      bo: [32, 192, 48],
      cy: [32, 64, 224],
      dee: [224, 192, 32],
      ada: [192, 32, 192],
    };
    setAvatarLoader(async (url) => {
      for (const [id, rgb] of Object.entries(colors)) {
        if (url.includes(`/avatars/${id}/`)) return solidPng(rgb[0], rgb[1], rgb[2]);
      }
      return solidPng(80, 80, 80);
    });
    const mock = await startMock();
    rememberEnv("DISCORD_API_BASE", mock.url);
    rememberEnv("DISCORD_BOT_TOKEN", "test-bot-token");
    try {
      const today = laDateString(new Date());
      const players = [
        { id: "eve", name: "Eve Rank", box: "green", points: 6 },
        { id: "bo", name: "Bo Rank", box: "yellow", points: 5 },
        { id: "cy", name: "Cy Rank", box: "orange", points: 4 },
        { id: "dee", name: "Dee Rank", box: "red", points: 3 },
        { id: "ada", name: "Ada Rank", box: "yellow", points: 2 },
      ];
      for (const player of players) {
        const signed = await signIn(player.id, player.name);
        await upsertPlayer(player.id, player.name, `https://cdn.discordapp.com/avatars/${player.id}/hash.png`);
        await finish(signed.player.id, today, player.box, player.points);
      }
      await noteLaunch("111", "sum-1");
      const midnight = new Date(laMidnightUtc(addDays(today, 1)).getTime() + 60_000);
      assert.equal(laHour(midnight), 0);
      const result = await runScheduledCloseOut(midnight);
      assert.equal(result.acted, true);
      assert.equal(posts(mock.hits, "sum-1").length, 1);
      const raw = posts(mock.hits, "sum-1")[0]?.body ?? Buffer.alloc(0);
      const payload = payloadOf(raw);
      const content = String(payload.content);
      const names = ["Eve Rank", "Bo Rank", "Cy Rank", "Dee Rank", "Ada Rank"];
      let cursor = -1;
      for (const name of names) {
        const at = content.indexOf(name);
        assert.ok(at > cursor, name);
        cursor = at;
      }
      assert.match(content, /Server streak/);
      assert.match(content, /Yesterday's answers/);
      assert.equal(content.includes(ANSWER_NAME), true);
      assert.equal(/\bpoints\b/i.test(content), false);
      assert.equal(button(payload).label, "Play now!");
      assert.equal(button(payload).custom_id, "bibdle_play");
      assert.deepEqual(payload.allowed_mentions, { parse: [] });
      const pngBytes = pngOf(raw);
      assert.equal(pngBytes.includes(Buffer.from(ANSWER_NAME)), false);
      assert.equal(pngBytes.includes(Buffer.from("Yesterday's answers")), false);
      assert.equal(pngBytes.includes(Buffer.from("points")), false);
      const png = decode(pngBytes);
      const direct = await renderChannelCard({
        puzzleNumber: 1,
        players: players.map((player) => ({
          discordUserId: player.id,
          avatarUrl: `https://cdn.discordapp.com/avatars/${player.id}/hash.png`,
          boxes: [player.box, "gray", "gray", "gray", "gray"],
          inProgress: [false, false, false, false, false],
          streak: 1,
        })),
      });
      assert.equal(direct.layout.columns, 4);
      assert.equal(direct.layout.rows, 2);
      assert.equal(png.width, direct.layout.width * CHANNEL_IMAGE_SCALE);
      direct.layout.panels.forEach((panel, index) => {
        const rgb = colors[players[index]?.id ?? ""];
        assert.ok(rgb);
        assert.ok(near(pixel(png, panel.avatar.cx, panel.avatar.cy), rgb), players[index]?.id);
      });
      assert.equal(direct.layout.panels[4]?.avatar.cx, direct.layout.panels[0]?.avatar.cx);
      assert.ok((direct.layout.panels[4]?.avatar.cy ?? 0) > (direct.layout.panels[0]?.avatar.cy ?? 0));
    } finally {
      await mock.close();
    }
  });
});

async function finish(playerId: string, day: string, box: string, points: number): Promise<void> {
  const puzzle = await sql().one<{ id: string; puzzle_number: number | null }>(
    `SELECT id, puzzle_number FROM puzzles WHERE mode = 'classic' AND day = $1`,
    [day],
  );
  await sql().all(
    `INSERT INTO games (player_id, guild_id, mode, day, puzzle_id, puzzle_number, status, box, points, snapshot, finished_at)
     VALUES ($1, '111', 'classic', $2, $3, $4, 'solved', $5, $6, '{"kind":"classic"}'::jsonb, now())`,
    [playerId, day, puzzle?.id, puzzle?.puzzle_number, box, points],
  );
}

function solidPng(red: number, green: number, blue: number): Uint8Array {
  const image = new PNG({ width: 8, height: 8 });
  for (let index = 0; index < image.data.length; index += 4) {
    image.data[index] = red;
    image.data[index + 1] = green;
    image.data[index + 2] = blue;
    image.data[index + 3] = 255;
  }
  return new Uint8Array(PNG.sync.write(image));
}

function decode(bytes: Uint8Array): PNG {
  return PNG.sync.read(Buffer.from(bytes));
}

function pixel(png: PNG, x: number, y: number): number[] {
  const sx = Math.min(png.width - 1, Math.max(0, Math.round(x * CHANNEL_IMAGE_SCALE)));
  const sy = Math.min(png.height - 1, Math.max(0, Math.round(y * CHANNEL_IMAGE_SCALE)));
  const index = (png.width * sy + sx) * 4;
  return [png.data[index] ?? 0, png.data[index + 1] ?? 0, png.data[index + 2] ?? 0, png.data[index + 3] ?? 0];
}

function near(actual: number[], expected: string | readonly number[], tolerance = 16): boolean {
  const rgb = typeof expected === "string" ? hex(expected) : expected;
  return Math.abs(actual[0] - rgb[0]) <= tolerance && Math.abs(actual[1] - rgb[1]) <= tolerance && Math.abs(actual[2] - rgb[2]) <= tolerance;
}

function hex(value: string): [number, number, number] {
  return [Number.parseInt(value.slice(1, 3), 16), Number.parseInt(value.slice(3, 5), 16), Number.parseInt(value.slice(5, 7), 16)];
}

function countNear(png: PNG, color: string): number {
  let count = 0;
  for (let y = 0; y < png.height; y += 2) {
    for (let x = 0; x < png.width; x += 2) {
      const index = (png.width * y + x) * 4;
      if (near([png.data[index] ?? 0, png.data[index + 1] ?? 0, png.data[index + 2] ?? 0], color, 12)) count += 1;
    }
  }
  return count;
}

function startMock(
  handle?: (hit: Hit) => { status: number; json: unknown },
): Promise<{ url: string; hits: Hit[]; close: () => Promise<void> }> {
  const hits: Hit[] = [];
  let seq = 0;
  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    const hit: Hit = { method: req.method ?? "GET", path: url.pathname, body: await readBody(req) };
    hits.push(hit);
    const reply = handle
      ? handle(hit)
      : hit.method === "POST" && /\/channels\/[^/]+\/messages$/.test(hit.path)
        ? { status: 200, json: { id: `msg-${(seq += 1)}` } }
        : hit.method === "PATCH"
          ? { status: 200, json: { id: hit.path.split("/").pop() } }
          : { status: 200, json: { id: "follow-up" } };
    const payload = JSON.stringify(reply.json);
    res.writeHead(reply.status, { "content-type": "application/json" });
    res.end(payload);
  });
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = typeof address === "object" && address ? address.port : 0;
      resolve({
        url: `http://127.0.0.1:${port}/api/v10`,
        hits,
        close: () => new Promise((done, fail) => server.close((error) => (error ? fail(error) : done()))),
      });
    });
  });
}

function readBody(req: IncomingMessage): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

function posts(hits: Hit[], channelId: string): Hit[] {
  return hits.filter((hit) => hit.method === "POST" && hit.path === `/api/v10/channels/${channelId}/messages`);
}

function edits(hits: Hit[], channelId: string): Hit[] {
  return hits.filter((hit) => hit.method === "PATCH" && hit.path.startsWith(`/api/v10/channels/${channelId}/messages/`));
}

function payloadOf(body: Buffer): Record<string, unknown> {
  const raw = body.toString("latin1");
  const marker = 'name="payload_json"';
  const at = raw.indexOf(marker);
  if (at < 0) throw new Error("payload_json missing");
  const start = raw.indexOf("{", at);
  const crlf = raw.indexOf("\r\n--", start);
  const lf = raw.indexOf("\n--", start);
  const ends = [crlf, lf].filter((index) => index >= 0);
  const end = ends.length > 0 ? Math.min(...ends) : raw.length;
  return JSON.parse(raw.slice(start, end).trim()) as Record<string, unknown>;
}

function pngOf(body: Buffer): Buffer {
  const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const start = body.indexOf(signature);
  if (start < 0) throw new Error("png missing");
  let offset = start + 8;
  while (offset + 12 <= body.length) {
    const length = body.readUInt32BE(offset);
    const type = body.subarray(offset + 4, offset + 8).toString("ascii");
    offset += 12 + length;
    if (type === "IEND") return body.subarray(start, offset);
  }
  throw new Error("png truncated");
}

function button(payload: Record<string, unknown>): { label?: string; custom_id?: string } {
  const rows = payload.components as Array<{ components?: Array<{ label?: string; custom_id?: string }> }> | undefined;
  return rows?.[0]?.components?.[0] ?? {};
}

function attachment(payload: Record<string, unknown>): { id?: number; filename?: string; description?: string } {
  const files = payload.attachments as Array<{ id?: number; filename?: string; description?: string }> | undefined;
  return files?.[0] ?? {};
}
