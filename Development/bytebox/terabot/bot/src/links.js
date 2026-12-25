// Pure link parsing for the bot — no Telegram, no network, so it's unit-tested
// directly. Kept in sync with the resolver's allowlist and the Go endpoint's.

export const TERABOX_HOSTS = new Set([
  "terabox.com", "www.terabox.com",
  "terabox.app", "www.terabox.app", "dm.terabox.app",
  "1024terabox.com", "1024tera.com", "www.1024tera.com", "dm.1024tera.com",
  "teraboxapp.com", "www.teraboxapp.com",
  "teraboxlink.com", "teraboxshare.com", "www.teraboxshare.com",
  "terasharelink.com", "terasharefile.com", "terafileshare.com",
  "freeterabox.com", "www.freeterabox.com",
  "nephobox.com", "www.nephobox.com",
  "4funbox.com", "4funbox.co", "www.4funbox.com",
  "mirrobox.com", "www.mirrobox.com",
  "momerybox.com", "www.momerybox.com",
  "tibibox.com", "www.tibibox.com",
  "dubox.com",
]);

const URL_RE = /https?:\/\/[^\s<>()]+/gi;

// extractTeraboxUrls returns every distinct TeraBox share URL in a message, in
// the order they appear. Trailing punctuation from prose ("...link. ") is
// trimmed. People routinely paste several links in one message, and forwarded
// channel posts often carry a link plus surrounding chatter.
export function extractTeraboxUrls(text) {
  if (!text) return [];
  const out = [];
  const seen = new Set();
  for (const raw of text.match(URL_RE) || []) {
    const cleaned = raw.replace(/[.,);!]+$/, "");
    try {
      const u = new URL(cleaned);
      if (!TERABOX_HOSTS.has(u.hostname.toLowerCase())) continue;
      const s = u.toString();
      if (seen.has(s)) continue;
      seen.add(s);
      out.push(s);
    } catch {
      /* not a URL — skip */
    }
  }
  return out;
}

// extractTeraboxUrl returns just the first match, or null.
export function extractTeraboxUrl(text) {
  return extractTeraboxUrls(text)[0] ?? null;
}

// shareToken pulls the token out of a ByteBox share URL
// (https://byteboxapp.com/s/<token>), which is what addresses its preview clip
// and poster on the API. Returns null for anything else.
export function shareToken(shareUrl) {
  try {
    const m = new URL(shareUrl).pathname.match(/^\/s\/([A-Za-z0-9_-]+)$/);
    return m ? m[1] : null;
  } catch {
    return null;
  }
}

// rewriteLinks returns text with every TeraBox URL swapped for its ByteBox
// share URL, leaving everything else — wording, emoji, @mentions, line breaks —
// exactly as written. That is what lets a forwarded post come back ready to
// repost. `mapping` is keyed by the normalized URL that extractTeraboxUrls
// returns. Links with no entry (a conversion that failed) are left untouched
// rather than dropped, so nothing silently disappears from a caption.
export function rewriteLinks(text, mapping) {
  if (!text) return text;
  return text.replace(URL_RE, (match) => {
    // Preserve prose punctuation that the URL regex swept up.
    const trailing = (match.match(/[.,);!]+$/) || [""])[0];
    const cleaned = trailing ? match.slice(0, -trailing.length) : match;
    try {
      const replacement = mapping.get(new URL(cleaned).toString());
      return replacement ? replacement + trailing : match;
    } catch {
      return match;
    }
  });
}
