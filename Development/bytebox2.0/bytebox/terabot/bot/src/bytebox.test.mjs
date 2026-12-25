import { test } from "node:test";
import assert from "node:assert/strict";
import { ByteBoxClient } from "./bytebox.js";

// A fake fetch that records the last call and returns a canned response.
function fakeFetch(response, status = 200) {
  const calls = [];
  const fn = async (url, opts) => {
    calls.push({ url, opts });
    return {
      ok: status < 400,
      status,
      text: async () => JSON.stringify(response),
    };
  };
  fn.calls = calls;
  return fn;
}

test("ingestTerabox posts the link with the bot token header", async () => {
  const f = fakeFetch({ job_id: "job-1", status: "queued" }, 202);
  const client = new ByteBoxClient("https://api.bytebox.app", "secret-token", f);

  const out = await client.ingestTerabox({ url: "https://terabox.com/s/1x", chatId: 42, msgId: 7 });

  assert.deepEqual(out, { job_id: "job-1", status: "queued" });
  const call = f.calls[0];
  assert.equal(call.url, "https://api.bytebox.app/bot/ingest/terabox");
  assert.equal(call.opts.method, "POST");
  assert.equal(call.opts.headers["X-Bot-Token"], "secret-token");
  assert.deepEqual(JSON.parse(call.opts.body), { url: "https://terabox.com/s/1x", tg_chat_id: 42, tg_msg_id: 7 });
});

test("returns a cached share url immediately", async () => {
  const f = fakeFetch({ job_id: "j", status: "ready", share_url: "https://bytebox.app/s/tok" }, 200);
  const client = new ByteBoxClient("https://api.bytebox.app", "t", f);
  const out = await client.ingestTerabox({ url: "https://terabox.com/s/1x" });
  assert.equal(out.status, "ready");
  assert.equal(out.share_url, "https://bytebox.app/s/tok");
});

test("getJob hits the right path", async () => {
  const f = fakeFetch({ job_id: "j", status: "downloading" });
  const client = new ByteBoxClient("https://api.bytebox.app", "t", f);
  const out = await client.getJob("j");
  assert.equal(f.calls[0].url, "https://api.bytebox.app/bot/ingest/jobs/j");
  assert.equal(f.calls[0].opts.method, "GET");
  assert.equal(out.status, "downloading");
});

test("throws on a hard error response", async () => {
  const f = fakeFetch({ error: { code: "unauthorized", message: "invalid bot token" } }, 401);
  const client = new ByteBoxClient("https://api.bytebox.app", "bad", f);
  await assert.rejects(() => client.getJob("j"), /invalid bot token/);
});
