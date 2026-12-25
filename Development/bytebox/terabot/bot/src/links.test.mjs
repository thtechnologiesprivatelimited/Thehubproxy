import { test } from "node:test";
import assert from "node:assert/strict";
import { extractTeraboxUrl, shareToken } from "./links.js";

test("finds a TeraBox link inside prose", () => {
  const t = "hey check this out https://terasharelink.com/s/17wBMhju5L-QOWro3SCCAeg thanks";
  assert.equal(extractTeraboxUrl(t), "https://terasharelink.com/s/17wBMhju5L-QOWro3SCCAeg");
});

test("trims trailing punctuation", () => {
  assert.equal(extractTeraboxUrl("link: https://1024terabox.com/s/1abc."),
    "https://1024terabox.com/s/1abc");
});

test("ignores non-TeraBox URLs", () => {
  assert.equal(extractTeraboxUrl("https://youtube.com/watch?v=x and https://google.com"), null);
});

test("picks the TeraBox URL among several", () => {
  const t = "https://google.com https://terabox.app/s/1zzz https://x.com";
  assert.equal(extractTeraboxUrl(t), "https://terabox.app/s/1zzz");
});

test("returns null for empty / no url", () => {
  assert.equal(extractTeraboxUrl(""), null);
  assert.equal(extractTeraboxUrl("just some text"), null);
});

test("shareToken reads the token out of a ByteBox share URL", () => {
  assert.equal(shareToken("https://byteboxapp.com/s/gvAB176nq6-gKguvs3tOHg"), "gvAB176nq6-gKguvs3tOHg");
});

test("shareToken rejects anything that isn't a share URL", () => {
  assert.equal(shareToken("https://byteboxapp.com/c/abc"), null);      // channel invite
  assert.equal(shareToken("https://byteboxapp.com/s/abc/extra"), null);
  assert.equal(shareToken("not a url"), null);
  assert.equal(shareToken(undefined), null);
});
