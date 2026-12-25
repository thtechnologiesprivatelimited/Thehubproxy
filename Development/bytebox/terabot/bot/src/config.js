// Environment config for the bot. Fails fast on the two required secrets.

export function loadConfig(env = process.env) {
  const cfg = {
    botToken: env.TELEGRAM_BOT_TOKEN || "",       // BotFather token
    apiUrl: (env.BYTEBOX_API_URL || "").replace(/\/$/, ""), // ByteBox API base, e.g. https://api.bytebox.app
    apiBotToken: env.BYTEBOX_BOT_TOKEN || "",      // shared secret -> X-Bot-Token
    // The bot always polls for results now: it has to hold the original message
    // to hand it back with the links rewritten, so it — not the worker — owns
    // every reply. (A former RESULT_MODE=callback let the worker edit the status
    // message; that would now race with the mirrored post.)
    pollIntervalMs: Number(env.POLL_INTERVAL_MS || 1500),
    pollTimeoutMs: Number(env.POLL_TIMEOUT_MS || 15 * 60 * 1000),
    forceSubChannel: env.FORCE_SUB_CHANNEL || "",  // optional @channel to require joining
    // PUBLIC api base (must be reachable by Telegram's servers, unlike apiUrl
    // which is usually the loopback address of the box). Used to hand Telegram
    // the short preview clip instead of the full video.
    publicApiUrl: (env.BYTEBOX_PUBLIC_API_URL || "https://api.byteboxapp.com/v1").replace(/\/$/, ""),
    // A mirrored video posts as the server's preview clip, not the whole file, so
    // the full video stays behind the ByteBox link. Set PREVIEW_CLIP=false to go
    // back to echoing the original video.
    previewClip: (env.PREVIEW_CLIP || "true") !== "false",
    // How long to wait for the transcode worker to cut that clip before giving up
    // and posting the link on its own.
    previewWaitMs: Number(env.PREVIEW_WAIT_MS || 60 * 1000),
  };
  const missing = [];
  if (!cfg.botToken) missing.push("TELEGRAM_BOT_TOKEN");
  if (!cfg.apiUrl) missing.push("BYTEBOX_API_URL");
  if (!cfg.apiBotToken) missing.push("BYTEBOX_BOT_TOKEN");
  if (missing.length) {
    throw new Error(`Missing required env: ${missing.join(", ")}`);
  }
  return cfg;
}
