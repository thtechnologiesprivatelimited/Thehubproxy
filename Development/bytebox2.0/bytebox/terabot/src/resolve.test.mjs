// Unit tests for the pure resolver logic — the jsToken scrape especially, since
// it's the single most fragile point and the live page proved the primary marker
// on 2026-07-09. These lock the regexes so a refactor can't silently break them.
import { test } from "node:test";
import assert from "node:assert/strict";
import { extractSurl, hostAllowed, scrapeJsToken } from "./resolve.mjs";

test("extractSurl handles /s/ and ?surl and the leading-1 rule", () => {
  assert.deepEqual(extractSurl("https://terasharelink.com/s/17wBMhju5L-QOWro3SCCAeg"),
    { token: "17wBMhju5L-QOWro3SCCAeg", surl: "7wBMhju5L-QOWro3SCCAeg", shorturl: "17wBMhju5L-QOWro3SCCAeg" });
  assert.equal(extractSurl("https://www.terabox.app/sharing/link?surl=7wBMhju5L-QOWro3SCCAeg").surl,
    "7wBMhju5L-QOWro3SCCAeg");
  // token without a leading 1: surl unchanged, shorturl gains the 1
  const r = extractSurl("https://terabox.com/s/abcDEF");
  assert.equal(r.surl, "abcDEF");
  assert.equal(r.shorturl, "1abcDEF");
});

test("extractSurl throws on a link with no token", () => {
  assert.throws(() => extractSurl("https://terabox.com/"));
});

test("hostAllowed accepts mirrors and rejects lookalikes", () => {
  for (const u of ["https://terasharelink.com/s/1x", "https://dm.1024tera.com/s/1x", "https://www.terabox.app/s/1x"])
    assert.equal(hostAllowed(u), true, u);
  for (const u of ["https://evil.com/s/1x", "https://terabox.com.attacker.net/s/1x"])
    assert.equal(hostAllowed(u), false, u);
});

test("scrapeJsToken: primary marker fn%28%22..%22%29 (the live-verified form)", () => {
  const html = `<script>try{eval(...)};fn%28%22F6E95C3A702E11%22%29;</script>`;
  const { token, marker } = scrapeJsToken(html);
  assert.equal(token, "F6E95C3A702E11");
  assert.equal(marker, "fn%28%22");
});

test('scrapeJsToken: decoded fn("<hex>") form', () => {
  const html = `<script>window.fn=function(a){};fn("0123456789ABCDEF0123456789ABCDEF")</script>`;
  assert.equal(scrapeJsToken(html).token, "0123456789ABCDEF0123456789ABCDEF");
});

test("scrapeJsToken: newer eval(decodeURIComponent(`..`)) wrapper", () => {
  const inner = encodeURIComponent(`;window.jsToken = "ABCDEF1234567890ABCD";`);
  const html = "<script>eval(decodeURIComponent(`" + inner + "`))</script>";
  const { token, marker } = scrapeJsToken(html);
  assert.equal(token, "ABCDEF1234567890ABCD");
  assert.equal(marker, "eval(decodeURIComponent)");
});

test("scrapeJsToken: window.jsToken = '<hex>' account form", () => {
  const html = `<script>var x=1;window.jsToken = "ABCDEF1234567890ABCD";</script>`;
  assert.equal(scrapeJsToken(html).token, "ABCDEF1234567890ABCD");
});

test("scrapeJsToken: returns null when nothing matches", () => {
  assert.equal(scrapeJsToken("<html>no token here</html>").token, null);
});
