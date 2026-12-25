// Tests the Worker's request-handling branches that don't hit the network.
import { test } from "node:test";
import assert from "node:assert/strict";
import worker from "./worker.mjs";

const call = (u, env = {}, headers = {}) =>
  worker.fetch(new Request(u, { headers }), env);

test("rejects a bad resolver token", async () => {
  const res = await call("https://r/?mode=resolve&url=https://terabox.com/s/1x",
    { RESOLVER_SECRET: "sekret", NDUS_POOL: "x" }, { "X-Resolver-Token": "wrong" });
  assert.equal(res.status, 401);
  assert.equal((await res.json()).error, "unauthorized");
});

test("rejects an unsupported mode", async () => {
  const res = await call("https://r/?mode=stream&url=https://terabox.com/s/1x", { NDUS_POOL: "x" });
  assert.equal(res.status, 400);
  assert.equal((await res.json()).error, "unsupported_mode");
});

test("rejects a missing url", async () => {
  const res = await call("https://r/?mode=resolve", { NDUS_POOL: "x" });
  assert.equal(res.status, 400);
  assert.equal((await res.json()).error, "bad_link");
});

test("errors clearly when no cookie is configured", async () => {
  const res = await call("https://r/?mode=resolve&url=https://terabox.com/s/1x", {});
  assert.equal(res.status, 500);
  assert.equal((await res.json()).error, "no_cookie_configured");
});
