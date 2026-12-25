// Thin client for the ByteBox /bot ingest surface. Auth is the shared
// X-Bot-Token secret; the bot never touches user JWTs or files.

export class ByteBoxClient {
  constructor(apiUrl, botToken, fetchImpl = fetch) {
    this.apiUrl = apiUrl;
    this.botToken = botToken;
    this.fetch = fetchImpl;
  }

  async #req(method, path, body) {
    const res = await this.fetch(this.apiUrl + path, {
      method,
      headers: {
        "X-Bot-Token": this.botToken,
        ...(body ? { "Content-Type": "application/json" } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    let data = {};
    try { data = text ? JSON.parse(text) : {}; } catch { /* non-JSON error body */ }
    if (!res.ok && !data.status) {
      const msg = data?.error?.message || data?.error || `HTTP ${res.status}`;
      throw new Error(`ByteBox ${method} ${path}: ${msg}`);
    }
    return data;
  }

  // Kick off (or reuse) a conversion. Returns { job_id, status, share_url? }.
  ingestTerabox({ url, chatId, msgId }) {
    return this.#req("POST", "/bot/ingest/terabox", {
      url,
      tg_chat_id: chatId ?? 0,
      tg_msg_id: msgId ?? 0,
    });
  }

  // Poll a job. Returns { status, share_url?, error_code? }.
  getJob(jobId) {
    return this.#req("GET", `/bot/ingest/jobs/${jobId}`);
  }
}
