import test from "node:test";
import assert from "node:assert/strict";
import { parseLimits, resetAt } from "./limits.js";

test("durations and timestamps", () => {
  assert.equal(resetAt("6m0s", 0), 360000);
  assert.equal(resetAt("20ms", 0), 20);
  assert.equal(resetAt("1.5s", 0), 1500);
  assert.equal(resetAt("2026-01-01T00:00:00Z", 0), Date.parse("2026-01-01T00:00:00Z"));
  assert.equal(resetAt(undefined, 0), null);
});
test("groq: requests per day, tokens per minute", () => {
  const l = parseLimits({ "x-ratelimit-limit-requests": "14400", "x-ratelimit-remaining-requests": "14399", "x-ratelimit-reset-requests": "6s",
    "x-ratelimit-limit-tokens": "6000", "x-ratelimit-remaining-tokens": "5990", "x-ratelimit-reset-tokens": "100ms" }, 0, "groq");
  assert.deepEqual(l.map(x => [x.kind, x.limit, x.remaining, x.window]), [["requests", 14400, 14399, "day"], ["tokens", 6000, 5990, "minute"]]);
});
test("anthropic headers", () => {
  const l = parseLimits({ "anthropic-ratelimit-requests-limit": "50", "anthropic-ratelimit-requests-remaining": "49", "anthropic-ratelimit-requests-reset": "2026-01-01T00:00:00Z",
    "anthropic-ratelimit-input-tokens-limit": "1000", "anthropic-ratelimit-input-tokens-remaining": "900" }, 0, "anthropic");
  assert.deepEqual(l.map(x => x.kind), ["requests", "input-tokens"]);
});
test("no headers -> nothing", () => assert.deepEqual(parseLimits({}, 0, "x"), []));
