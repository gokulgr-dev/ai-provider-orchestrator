const UNITS = { ms: 0.001, s: 1, m: 60, h: 3600, d: 86400 };

// Reset values come as "6m0s" / "20ms" (OpenAI, Groq), RFC3339 (Anthropic), or seconds / epoch seconds.
export function resetAt(v, now) {
  if (!v) return null;
  if (/^\d+(\.\d+)?$/.test(v)) return +v > 1e9 ? +v * 1000 : now + +v * 1000;
  if (/^[\d.]+(ms|s|m|h|d)/.test(v)) {
    let s = 0;
    for (const [, n, u] of v.matchAll(/([\d.]+)(ms|s|m|h|d)/g)) s += n * UNITS[u];
    return now + s * 1000;
  }
  const t = Date.parse(v);
  return Number.isNaN(t) ? null : t;
}

// Headers don't say what the window is. Only the cases known for sure are labelled.
const windowOf = (provider, kind) =>
  provider === "groq" && kind === "requests" ? "day"
  : ["openai", "anthropic", "groq", "xai"].includes(provider) ? "minute" : null;

export function parseLimits(h, now = Date.now(), provider) {
  const out = [];
  const kinds = [["requests", "x-ratelimit-%-requests", "anthropic-ratelimit-requests-%"],
    ["tokens", "x-ratelimit-%-tokens", "anthropic-ratelimit-tokens-%"],
    ["input-tokens", null, "anthropic-ratelimit-input-tokens-%"],
    ["output-tokens", null, "anthropic-ratelimit-output-tokens-%"]];
  for (const [kind, oa, an] of kinds) {
    const get = f => h[oa?.replace("%", f)] ?? h[an.replace("%", f)];
    const limit = parseFloat(get("limit")), remaining = parseFloat(get("remaining"));
    if (Number.isNaN(limit) || Number.isNaN(remaining)) continue;
    const t = resetAt(get("reset"), now);
    out.push({ kind, limit, remaining, resetAt: t && new Date(t).toISOString(), window: windowOf(provider, kind) });
  }
  const limit = parseFloat(h["x-ratelimit-limit"]), remaining = parseFloat(h["x-ratelimit-remaining"]);
  if (!out.length && !Number.isNaN(limit) && !Number.isNaN(remaining)) {
    const t = resetAt(h["x-ratelimit-reset"], now);
    out.push({ kind: "requests", limit, remaining, resetAt: t && new Date(t).toISOString(), window: null });
  }
  return out;
}
