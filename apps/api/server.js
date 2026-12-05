import express from "express";
import cors from "cors";
import fs from "node:fs";
import { pathToFileURL } from "node:url";
import { parseLimits } from "./limits.js";
import { route, modesFor, NOTES } from "./adapters.js";

// DATA_DIR / PORT let tests run against a throwaway copy instead of the real keys and logs.
const DIR = process.env.DATA_DIR ? pathToFileURL(process.env.DATA_DIR + "/") : new URL("./data/", import.meta.url);
const DATA = new URL("logs.json", DIR);
fs.mkdirSync(DIR, { recursive: true });
const logs = fs.existsSync(DATA) ? JSON.parse(fs.readFileSync(DATA, "utf8")) : [];
const save = () => fs.writeFileSync(DATA, JSON.stringify(logs, null, 1));

// Saved keys live in plain text on disk (local app only), file is chmod 600.
const KEYS = new URL("apiKeys.json", DIR);
const keys = fs.existsSync(KEYS) ? JSON.parse(fs.readFileSync(KEYS, "utf8")) : {};
const saveKeys = () => fs.writeFileSync(KEYS, JSON.stringify(keys, null, 1), { mode: 0o600 });
const mask = (k) => (k.length > 10 ? k.slice(0, 4) + "…" + k.slice(-4) : "••••");

// models.dev lists ~300 providers; it omits base URLs for the well-known ones, so patch those.
const BASE = {
  openai: "https://api.openai.com/v1", groq: "https://api.groq.com/openai/v1",
  xai: "https://api.x.ai/v1", mistral: "https://api.mistral.ai/v1",
  togetherai: "https://api.together.xyz/v1", perplexity: "https://api.perplexity.ai",
  cerebras: "https://api.cerebras.ai/v1", google: "https://generativelanguage.googleapis.com/v1beta/openai",
  deepinfra: "https://api.deepinfra.com/v1/openai",
};
const ANTHROPIC = "https://api.anthropic.com/v1";

let cache, cacheAt = 0;
async function catalog() {
  if (!cache || Date.now() - cacheAt > 36e5) {
    cache = await (await fetch("https://models.dev/api.json")).json();
    cacheAt = Date.now();
  }
  return cache;
}
const baseOf = (id, p) => (id === "anthropic" ? ANTHROPIC : BASE[id] || p?.api);

const app = express();
app.use(cors(), express.json({ limit: "5mb" }));

app.get("/providers", async (_, res) => {
  const c = await catalog();
  // Cursor isn't on models.dev and has no base URL; it runs through the local CLI.
  const cursor = { id: "cursor", name: "Cursor (CLI)", baseUrl: "cursor-agent", protocol: "cursor", modes: ["chat"], notes: NOTES.cursor,
    models: ["auto", "sonnet-4.5", "gpt-5", "composer-1"].map((id) => ({ id })) };
  res.json([cursor, ...Object.entries(c).filter(([id, p]) => baseOf(id, p)).map(([id, p]) => ({
    id, name: p.name, baseUrl: baseOf(id, p), protocol: id === "anthropic" ? "anthropic" : "openai",
    modes: modesFor(id), notes: NOTES[id] ?? {},
    models: Object.entries(p.models).map(([m, v]) => ({ id: m, context: v.limit?.context })),
  }))]);
});

app.post("/chat", async (req, res) => {
  const { providerId, baseUrl, model, messages, protocol = "openai", mode = "chat" } = req.body;
  const apiKey = req.body.apiKey || keys[providerId]?.apiKey;
  if (!baseUrl || !apiKey || !model || !Array.isArray(messages))
    return res.status(400).json({ error: "baseUrl, apiKey, model, messages required" });
  const adapter = route(providerId, protocol, mode);
  if (!adapter) return res.status(400).json({ error: `mode "${mode}" is not supported for ${providerId}` });

  const url = baseUrl.replace(/\/$/, "") + adapter.path;
  const body = adapter.build({ model, messages, mode, provider: providerId, workdir: req.body.workdir });

  const t0 = Date.now();
  const entry = { id: crypto.randomUUID(), at: new Date().toISOString(), providerId: providerId || baseUrl, model, mode, url, request: body };
  try {
    const r = adapter.exec ? await adapter.exec({ apiKey, body })
      : await fetch(url, { method: "POST", headers: { ...adapter.headers(apiKey), "content-type": "application/json" }, body: JSON.stringify(body) });
    const text = await r.text();
    let json; try { json = JSON.parse(text); } catch { json = text; }
    const u = json?.usage || {};
    const rateLimit = Object.fromEntries([...r.headers].filter(([k]) => /ratelimit|retry-after/i.test(k)));
    Object.assign(entry, {
      status: r.status, ms: Date.now() - t0, response: json,
      rateLimit, limits: parseLimits(rateLimit, Date.now(), entry.providerId),
      reply: r.ok && typeof json === "object" ? (() => { try { return adapter.parse(json); } catch { return null; } })() : null,
      reasoningTokens: u.completion_tokens_details?.reasoning_tokens ?? u.output_tokens_details?.reasoning_tokens ?? 0,
      searches: u.server_tool_use?.web_search_requests ?? 0,
      inputTokens: u.prompt_tokens ?? u.input_tokens ?? 0,
      outputTokens: u.completion_tokens ?? u.output_tokens ?? 0,
    });
  } catch (e) {
    Object.assign(entry, { status: 0, ms: Date.now() - t0, error: String(e) });
  }
  logs.push(entry); save(); // apiKey is never put in the log
  // Remember a key once it was actually used, unless the provider rejected it.
  if (providerId && ![401, 403].includes(entry.status) && keys[providerId]?.apiKey !== apiKey) {
    keys[providerId] = { apiKey, updatedAt: entry.at }; saveKeys();
  }
  res.json(entry);
});

app.get("/keys", (_, res) =>
  res.json(Object.fromEntries(Object.entries(keys).map(([id, k]) => [id, { masked: mask(k.apiKey), updatedAt: k.updatedAt }]))));
app.put("/keys/:id", (req, res) => {
  if (!req.body.apiKey) return res.status(400).json({ error: "apiKey required" });
  keys[req.params.id] = { apiKey: req.body.apiKey, updatedAt: new Date().toISOString() }; saveKeys(); res.end();
});
app.delete("/keys/:id", (req, res) => { delete keys[req.params.id]; saveKeys(); res.end(); });

app.get("/logs", (_, res) => res.json(logs.slice().reverse()));
app.delete("/logs", (_, res) => { logs.length = 0; save(); res.end(); });

app.get("/stats", (_, res) => {
  const s = {}, byModel = {};
  for (const l of logs) {
    const mk = `${l.providerId}/${l.model}`;
    const mm = (byModel[mk] ??= { provider: l.providerId, model: l.model, requests: 0, errors: 0, rateLimited: 0, inputTokens: 0, outputTokens: 0, totalMs: 0, last: null });
    const age = Date.now() - Date.parse(l.at), toks = (l.inputTokens || 0) + (l.outputTokens || 0);
    mm.obs ??= { reqMin: 0, tokMin: 0, reqDay: 0, tokDay: 0 };
    if (age < 6e4) { mm.obs.reqMin++; mm.obs.tokMin += toks; }
    if (age < 864e5) { mm.obs.reqDay++; mm.obs.tokDay += toks; }
    if (l.limits?.length) mm.limits = l.limits;
    mm.requests++; mm.totalMs += l.ms; mm.inputTokens += l.inputTokens || 0; mm.outputTokens += l.outputTokens || 0; mm.last = l.at;
    if (l.status !== 200) mm.errors++;
    if (l.status === 429) mm.rateLimited++;
    const p = (s[l.providerId] ??= { requests: 0, errors: 0, rateLimited: 0, inputTokens: 0, outputTokens: 0, totalMs: 0, lastRateLimit: {} });
    p.requests++; p.totalMs += l.ms; p.inputTokens += l.inputTokens || 0; p.outputTokens += l.outputTokens || 0;
    if (l.status !== 200) p.errors++;
    if (l.status === 429) p.rateLimited++;
    if (Object.keys(l.rateLimit || {}).length) p.lastRateLimit = l.rateLimit;
  }
  res.json({ providers: s, models: byModel });
});

const PORT = process.env.PORT || 4000;
app.listen(PORT, () => console.log(`api on :${PORT}`));
