// Integration test: drives real Telegram updates through the grammY bot with all
// outgoing API calls intercepted (no network). Proves the wiring end to end.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createBot } from "./bot.js";

const BOT_INFO = {
  id: 1, is_bot: true, first_name: "t", username: "terabytelinkbot",
  can_join_groups: true, can_read_all_group_messages: false, supports_inline_queries: false,
};

function cfg(over = {}) {
  return {
    botToken: "123:ABC", apiUrl: "http://x", apiBotToken: "t",
    resultMode: "callback", pollIntervalMs: 1, pollTimeoutMs: 20, forceSubChannel: "",
    ...over,
  };
}

// Build a bot with a fake ByteBox client and capture every outgoing API call.
function harness(client, over = {}) {
  const bot = createBot(cfg(over), { client, botInfo: BOT_INFO });
  const calls = [];
  bot.api.config.use((_prev, method, payload) => {
    calls.push({ method, payload });
    if (method === "sendMessage") {
      return { ok: true, result: { message_id: 111, date: 0, chat: { id: payload.chat_id, type: "private" }, text: payload.text } };
    }
    return { ok: true, result: true };
  });
  return { bot, calls };
}

const textUpdate = (text) => ({
  update_id: 1,
  message: { message_id: 5, date: 0, chat: { id: 99, type: "private" }, from: { id: 7, is_bot: false, first_name: "u" }, text },
});

test("a plain link comes back as the same message with our link swapped in", async () => {
  const { bot, calls } = harness({
    ingestTerabox: async () => ({ status: "ready", share_url: "https://bytebox.app/s/tok" }),
  });
  await bot.handleUpdate(textUpdate("watch this https://terasharelink.com/s/17wBMhju5L-QOWro3SCCAeg now"));

  assert.equal(calls[0].method, "sendMessage");
  assert.match(calls[0].payload.text, /Converting/);
  // The surrounding wording survives verbatim; only the URL changes.
  const mirror = calls.filter((c) => c.method === "sendMessage").at(-1);
  assert.equal(mirror.payload.text, "watch this https://bytebox.app/s/tok now");
  assert.ok(!mirror.payload.text.includes("terasharelink"), "TeraBox link must be gone");
});

test("polling path: queued -> ready", async () => {
  let n = 0;
  const client = {
    ingestTerabox: async () => ({ job_id: "j", status: "queued" }),
    getJob: async () => (++n >= 2 ? { status: "ready", share_url: "https://bytebox.app/s/z" } : { status: "downloading" }),
  };
  const { bot, calls } = harness(client, { resultMode: "poll", pollIntervalMs: 1, pollTimeoutMs: 2000 });
  await bot.handleUpdate(textUpdate("https://terabox.com/s/1abc"));

  // Progress is shown while waiting, then the mirrored post replaces it.
  const edits = calls.filter((c) => c.method === "editMessageText");
  assert.ok(edits.some((e) => /Downloading/.test(e.payload.text)), "should show progress");
  const mirror = calls.filter((c) => c.method === "sendMessage").at(-1);
  assert.equal(mirror.payload.text, "https://bytebox.app/s/z");
  assert.ok(calls.some((c) => c.method === "deleteMessage"), "status message is cleaned up");
});

test("failed job -> friendly reason", async () => {
  const client = {
    ingestTerabox: async () => ({ job_id: "j", status: "queued" }),
    getJob: async () => ({ status: "failed", error_code: "region_locked" }),
  };
  const { bot, calls } = harness(client, { resultMode: "poll", pollIntervalMs: 1, pollTimeoutMs: 2000 });
  await bot.handleUpdate(textUpdate("https://terabox.com/s/1abc"));

  const edits = calls.filter((c) => c.method === "editMessageText");
  assert.match(edits.at(-1).payload.text, /region/i);
});

test("non-link message in DM -> gentle nudge, no ingest", async () => {
  let ingestCalled = false;
  const client = { ingestTerabox: async () => { ingestCalled = true; return {}; }, getJob: async () => ({}) };
  const { bot, calls } = harness(client);
  await bot.handleUpdate(textUpdate("hello there"));

  assert.equal(ingestCalled, false);
  assert.equal(calls[0].method, "sendMessage");
  assert.match(calls[0].payload.text, /TeraBox link/);
});

// A forwarded channel post puts its link in `caption`, with a video as the
// payload. The bot listened only for `message:text`, so these were dropped
// silently — no reply, no log, no job. This is the regression guard.
const captionUpdate = (caption, extra = {}) => ({
  update_id: 2,
  message: {
    message_id: 6, date: 0, chat: { id: 99, type: "private" },
    from: { id: 7, is_bot: false, first_name: "u" },
    video: { file_id: "v1", file_unique_id: "u1", width: 720, height: 1280, duration: 30 },
    caption,
    ...extra,
  },
});

test("a forwarded post with the link in its caption is converted", async () => {
  const seen = [];
  const { bot, calls } = harness({
    ingestTerabox: async ({ url }) => { seen.push(url); return { job_id: "j", status: "queued" }; },
  });
  await bot.handleUpdate(captionUpdate("check this https://terabox.com/s/1cap", {
    forward_origin: { type: "channel", chat: { id: -100, type: "channel", title: "c" }, message_id: 3, date: 0 },
  }));
  assert.deepEqual(seen, ["https://terabox.com/s/1cap"]);
  assert.equal(calls.filter((c) => c.method === "sendMessage").length, 1);
});

test("a media message with no link stays silent", async () => {
  let called = 0;
  const { bot, calls } = harness({ ingestTerabox: async () => { called++; return {}; } });
  await bot.handleUpdate(captionUpdate(undefined));
  assert.equal(called, 0);
  assert.equal(calls.length, 0, "should not nag on bare media");
});

test("several links in one message each get converted", async () => {
  const seen = [];
  const { bot, calls } = harness({
    ingestTerabox: async ({ url }) => {
      seen.push(url);
      const slug = url.endsWith("1one") ? "1one" : "1two";
      return { status: "ready", share_url: `https://bytebox.app/s/${slug}` };
    },
  });
  await bot.handleUpdate(textUpdate(
    "https://terabox.com/s/1one and https://1024terabox.com/s/1two"
  ));
  assert.deepEqual(seen, ["https://terabox.com/s/1one", "https://1024terabox.com/s/1two"]);
  // One status message for the batch, then one mirrored post with BOTH links
  // swapped in place — the original wording between them is preserved.
  const mirror = calls.filter((c) => c.method === "sendMessage").at(-1);
  assert.equal(mirror.payload.text,
    "https://bytebox.app/s/1one and https://bytebox.app/s/1two");
});

test("the same link twice in one message is converted once", async () => {
  const seen = [];
  const { bot } = harness({
    ingestTerabox: async ({ url }) => { seen.push(url); return { job_id: "j", status: "queued" }; },
  });
  await bot.handleUpdate(textUpdate("https://terabox.com/s/1dup https://terabox.com/s/1dup"));
  assert.equal(seen.length, 1);
});

test("an unknown slash command is ignored, not treated as prose", async () => {
  const { bot, calls } = harness({ ingestTerabox: async () => ({}) });
  await bot.handleUpdate(textUpdate("/whatever"));
  assert.equal(calls.length, 0);
});

test("a forwarded video comes back as a video, caption intact, link swapped", async () => {
  const { bot, calls } = harness({
    ingestTerabox: async () => ({ status: "ready", share_url: "https://bytebox.app/s/tok" }),
  });
  await bot.handleUpdate(captionUpdate(
    "🔥 Hot clip\nWatch: https://terabox.com/s/1abc\nJoin @mychannel"
  ));

  const send = calls.find((c) => c.method === "sendVideo");
  assert.ok(send, "must echo the video, not just text");
  assert.equal(send.payload.video, "v1", "re-sends by file_id, no re-upload");
  assert.equal(send.payload.caption,
    "🔥 Hot clip\nWatch: https://bytebox.app/s/tok\nJoin @mychannel");
});

test("a photo post is echoed as a photo at its largest size", async () => {
  const { bot, calls } = harness({
    ingestTerabox: async () => ({ status: "ready", share_url: "https://bytebox.app/s/p" }),
  });
  await bot.handleUpdate({
    update_id: 3,
    message: {
      message_id: 8, date: 0, chat: { id: 99, type: "private" },
      from: { id: 7, is_bot: false, first_name: "u" },
      photo: [
        { file_id: "small", file_unique_id: "a", width: 90, height: 160 },
        { file_id: "large", file_unique_id: "b", width: 720, height: 1280 },
      ],
      caption: "see https://terabox.com/s/1abc",
    },
  });
  const send = calls.find((c) => c.method === "sendPhoto");
  assert.equal(send.payload.photo, "large");
  assert.equal(send.payload.caption, "see https://bytebox.app/s/p");
});

test("an over-long caption ships the media first, then the full text", async () => {
  const { bot, calls } = harness({
    ingestTerabox: async () => ({ status: "ready", share_url: "https://bytebox.app/s/tok" }),
  });
  await bot.handleUpdate(captionUpdate("x".repeat(1100) + " https://terabox.com/s/1abc"));

  const send = calls.find((c) => c.method === "sendVideo");
  assert.equal(send.payload.caption, undefined, "no truncated caption");
  const follow = calls.filter((c) => c.method === "sendMessage").at(-1);
  assert.ok(follow.payload.text.includes("https://bytebox.app/s/tok"));
});

test("a link that fails is left untouched and flagged, others still swap", async () => {
  const { bot, calls } = harness({
    ingestTerabox: async ({ url }) =>
      url.includes("1good")
        ? { status: "ready", share_url: "https://bytebox.app/s/ok" }
        : { job_id: "j", status: "queued" },
    getJob: async () => ({ status: "failed", error_code: "region_locked" }),
  }, { pollIntervalMs: 1, pollTimeoutMs: 200 });

  await bot.handleUpdate(textUpdate(
    "https://terabox.com/s/1good and https://terabox.com/s/1bad"
  ));
  const mirror = calls.filter((c) => c.method === "sendMessage").at(-1);
  assert.ok(mirror.payload.text.includes("https://bytebox.app/s/ok"), "good link swapped");
  assert.ok(mirror.payload.text.includes("https://terabox.com/s/1bad"),
    "failed link left in place, not dropped");
  assert.match(mirror.payload.text, /couldn't be converted/i);
});

test("when nothing converts, the reason is shown and no post is mirrored", async () => {
  const { bot, calls } = harness({
    ingestTerabox: async () => ({ job_id: "j", status: "queued" }),
    getJob: async () => ({ status: "failed", error_code: "region_locked" }),
  }, { pollIntervalMs: 1, pollTimeoutMs: 200 });

  await bot.handleUpdate(textUpdate("https://terabox.com/s/1bad"));
  assert.equal(calls.filter((c) => c.method === "sendVideo").length, 0);
  const edits = calls.filter((c) => c.method === "editMessageText");
  assert.match(edits.at(-1).payload.text, /region/i);
});
