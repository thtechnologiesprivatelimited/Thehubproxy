import { Bot } from "grammy";
import { extractTeraboxUrls, rewriteLinks, shareToken } from "./links.js";
import { ByteBoxClient } from "./bytebox.js";

// Maps a backend/resolver error code to a friendly line. Mirrors the Go
// userReason() so the user sees the same explanation on either notify path.
const REASONS = {
  region_locked: "That file isn't available in the server's region.",
  wrong_password: "Password-protected shares aren't supported yet.",
  no_files: "That share has no downloadable file.",
  empty_share: "That share has no downloadable file.",
  too_large: "That file is over the size limit.",
  verify_required: "TeraBox is rate-limiting right now. Please try again in a bit.",
  bad_host: "That doesn't look like a TeraBox link.",
  bad_link: "Couldn't read that share link.",
  unreachable: "Couldn't reach the converter. Please try again shortly.",
  timeout: "That one is taking unusually long. It's still processing — resend the link in a few minutes.",
};
const reason = (c) => REASONS[c] || "Couldn't convert that link. Please try again later.";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function createBot(cfg, deps = {}) {
  // deps.botInfo lets tests skip the getMe() network call.
  const bot = new Bot(cfg.botToken, deps.botInfo ? { botInfo: deps.botInfo } : undefined);
  const api = deps.client || new ByteBoxClient(cfg.apiUrl, cfg.apiBotToken);

  bot.command("start", (ctx) =>
    ctx.reply("Send me a TeraBox link and I'll give you a ByteBox link to watch it.\n\nJust paste the link.")
  );
  bot.command("help", (ctx) =>
    ctx.reply("Paste any TeraBox share link (terabox.com, terasharelink.com, 1024terabox.com, …). I'll convert it and reply with a ByteBox watch link.")
  );

  // Listen to whole messages, not just `message:text`. A forwarded channel post
  // carries its link in `caption` with the video as the payload, so a text-only
  // filter dropped those silently — no reply, no log, nothing to debug.
  bot.on("message", async (ctx) => {
    const text = ctx.message.text ?? ctx.message.caption ?? "";
    if (text.startsWith("/")) return; // an unrecognized command, not a link

    const urls = extractTeraboxUrls(text);
    console.log("message", {
      chat: ctx.chat.id,
      type: ctx.chat.type,
      kind: ctx.message.text ? "text" : ctx.message.caption ? "caption" : "media",
      forwarded: Boolean(ctx.message.forward_origin),
      links: urls.length,
    });

    if (!urls.length) {
      // Only nudge when someone actually wrote something in a private chat;
      // staying quiet on bare media avoids spamming forwarded albums.
      if (ctx.chat.type === "private" && text) {
        await ctx.reply("Send me a TeraBox link to convert. /help for details.");
      }
      return;
    }

    if (cfg.forceSubChannel && !(await isMember(ctx, cfg.forceSubChannel))) {
      await ctx.reply(`Please join ${cfg.forceSubChannel} first, then resend the link.`);
      return;
    }

    const status = await ctx.reply(
      urls.length > 1 ? `⏳ Converting ${urls.length} links…` : "⏳ Converting…"
    );

    // Convert sequentially so a pasted batch doesn't open N downloads at once.
    const mapping = new Map();
    const failures = [];
    for (const url of urls) {
      const res = await convertOne(ctx, api, cfg, url, status.message_id);
      if (res.url) mapping.set(url, res.url);
      else failures.push({ url, error: res.error });
    }

    // Nothing converted: report why, using the first real error rather than a
    // generic line, and leave the status message in place as the answer.
    if (!mapping.size) {
      await edit(ctx, status.message_id, "❌ " + reason(failures[0]?.error));
      return;
    }

    // Hand the post back the way it arrived — same caption, only the links
    // swapped — so it can be reposted as-is. A video comes back as the short
    // preview clip rather than the whole file: watching it in full is what the
    // ByteBox link is for.
    await sendMirror(ctx, rewriteLinks(text, mapping), failures, {
      cfg,
      token: shareToken([...mapping.values()][0]),
    });
    await remove(ctx, status.message_id);
  });

  return bot;
}

// convertOne runs one link to completion, returning {url} or {error: code}.
// Reporting is left to the caller so one failure among several links doesn't
// clobber the others' outcome. It deliberately does NOT hand the worker a
// chat/message id: the bot owns every reply here, and a worker editing the same
// message would race with the mirrored post the bot is assembling.
async function convertOne(ctx, api, cfg, url, statusMsgId) {
  let res;
  try {
    res = await api.ingestTerabox({ url });
  } catch (err) {
    console.error("ingest request failed:", url, err.message);
    return { error: "unreachable" };
  }
  console.log("ingest queued", { url, job: res.job_id, status: res.status });

  if (res.status === "ready" && res.share_url) return { url: res.share_url };
  return await waitForShareUrl(ctx, api, res.job_id, statusMsgId, cfg);
}

// PROGRESS_LABELS turn the job's DB status into something a human wants to read.
const PROGRESS_LABELS = {
  queued: "⏳ Queued…",
  resolving: "⏳ Resolving the TeraBox link…",
  downloading: "⏬ Downloading…",
  processing: "⚙️ Processing…",
};

// waitForShareUrl polls until the job finishes, echoing progress into the status
// message. Returns {url} or {error: code}.
async function waitForShareUrl(ctx, api, jobId, statusMsgId, cfg) {
  const deadline = Date.now() + cfg.pollTimeoutMs;
  let shown = "";
  while (Date.now() < deadline) {
    await sleep(cfg.pollIntervalMs);
    let job;
    try {
      job = await api.getJob(jobId);
    } catch {
      continue; // transient — keep polling
    }
    if (job.status === "ready" && job.share_url) return { url: job.share_url };
    if (job.status === "failed") {
      console.warn("ingest failed", { job: jobId, code: job.error_code });
      return { error: job.error_code };
    }
    const label = PROGRESS_LABELS[job.status];
    if (label && label !== shown) {
      shown = label;
      await edit(ctx, statusMsgId, label);
    }
  }
  console.warn("ingest timed out", { job: jobId });
  return { error: "timeout" };
}

// sendMirror re-sends the incoming post with the rewritten caption. Non-video
// media is echoed by file_id — the bot already holds the file, so nothing is
// re-uploaded. A video is replaced by the server's preview clip (see
// [sendPreviewClip]); if that clip can't be had, the post goes out as text only,
// never as the full video.
async function sendMirror(ctx, text, failures = [], opts = {}) {
  const note = failures.length
    ? `\n\n⚠️ ${failures.length} link${failures.length > 1 ? "s" : ""} couldn't be converted and ${failures.length > 1 ? "were" : "was"} left unchanged.`
    : "";
  const media = mediaOf(ctx.message);
  const caption = text + note;

  const isVideo = media && (media.method === "sendVideo" || media.method === "sendAnimation");
  if (isVideo && opts.cfg?.previewClip && opts.token) {
    if (await sendPreviewClip(ctx, caption, opts.cfg, opts.token)) return;
    // No clip available: post the link on its own rather than leaking the file.
    console.warn("preview clip unavailable — posting text only", { token: opts.token });
    await ctx.reply(caption, { disable_web_page_preview: false });
    return;
  }

  if (!media) {
    await ctx.reply(caption, { disable_web_page_preview: false });
    return;
  }

  // Telegram caps captions at 1024 chars against 4096 for a plain message, so a
  // long caption ships as its own follow-up rather than being truncated.
  if (caption.length <= 1024) {
    await ctx.api[media.method](ctx.chat.id, media.fileId, { caption });
    return;
  }
  await ctx.api[media.method](ctx.chat.id, media.fileId);
  await ctx.reply(caption);
}

// sendPreviewClip posts the transcode worker's short muted teaser by handing
// Telegram its public URL (nothing is uploaded from here). The clip only exists
// once the transcode finishes, which can lag the share by a few seconds, so this
// waits for it. Returns false if it never showed up or Telegram refused it.
async function sendPreviewClip(ctx, caption, cfg, token) {
  const url = `${cfg.publicApiUrl}/shares/${token}/teaser`;
  if (!(await waitForClip(url, cfg.previewWaitMs))) return false;

  const tail = "\n\n▶️ Preview only. Tap the link above to watch the full video.";
  const withTail = caption.length + tail.length <= 1024 ? caption + tail : caption;
  try {
    if (withTail.length <= 1024) {
      await ctx.api.sendVideo(ctx.chat.id, url, { caption: withTail, supports_streaming: true });
    } else {
      await ctx.api.sendVideo(ctx.chat.id, url, { supports_streaming: true });
      await ctx.reply(caption);
    }
    return true;
  } catch (err) {
    console.error("sendVideo(preview) failed:", err.message);
    return false;
  }
}

// waitForClip polls HEAD until the teaser object exists (the transcode worker
// writes it after the download finishes) or the budget runs out.
async function waitForClip(url, budgetMs) {
  const deadline = Date.now() + Math.max(0, budgetMs);
  for (;;) {
    try {
      const r = await fetch(url, { method: "HEAD" });
      if (r.ok) return true;
    } catch {
      /* transient — retry until the deadline */
    }
    if (Date.now() >= deadline) return false;
    await sleep(2000);
  }
}

// mediaOf maps an incoming message to the send method that echoes it back.
// Order matters: Telegram sets `document` alongside `animation` for GIFs, and
// re-sending a GIF as a document loses its autoplay.
function mediaOf(msg) {
  if (msg.animation) return { method: "sendAnimation", fileId: msg.animation.file_id };
  if (msg.video) return { method: "sendVideo", fileId: msg.video.file_id };
  if (msg.photo?.length) return { method: "sendPhoto", fileId: msg.photo[msg.photo.length - 1].file_id };
  if (msg.audio) return { method: "sendAudio", fileId: msg.audio.file_id };
  if (msg.document) return { method: "sendDocument", fileId: msg.document.file_id };
  return null;
}

async function remove(ctx, msgId) {
  try {
    await ctx.api.deleteMessage(ctx.chat.id, msgId);
  } catch {
    /* already gone or too old to delete — harmless */
  }
}

async function edit(ctx, msgId, text) {
  try {
    await ctx.api.editMessageText(ctx.chat.id, msgId, text);
  } catch {
    await ctx.reply(text); // message too old / identical — fall back to a fresh reply
  }
}

async function isMember(ctx, channel) {
  try {
    const m = await ctx.api.getChatMember(channel, ctx.from.id);
    return ["creator", "administrator", "member"].includes(m.status);
  } catch {
    return true; // can't verify (bot not admin in the channel) — don't block the user
  }
}
