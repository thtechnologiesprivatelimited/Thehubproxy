import { loadConfig } from "./config.js";
import { createBot } from "./bot.js";

const cfg = loadConfig();
const bot = createBot(cfg);

bot.catch((err) => console.error("bot error:", err.error?.message || err.message || err));

console.log("terabytelinkbot starting (long polling)…", {
  api: cfg.apiUrl,
  pollIntervalMs: cfg.pollIntervalMs,
});

// Graceful shutdown so long-polling exits cleanly on redeploy.
const stop = () => bot.stop();
process.once("SIGINT", stop);
process.once("SIGTERM", stop);

bot.start();
