import test from "node:test";
import assert from "node:assert/strict";
import { route, modesFor } from "./adapters.js";

test("routing and support", () => {
  assert.equal(route("openai", "openai", "chat").path, "/chat/completions");
  assert.equal(route("openai", "openai", "search").path, "/responses");
  assert.equal(route("anthropic", "anthropic", "search").path, "/messages");
  assert.equal(route("mistral", "openai", "search"), null);
  assert.deepEqual(modesFor("mistral"), ["chat"]);
});
test("request bodies", () => {
  const a = { model: "m", messages: [] };
  assert.deepEqual(route("openrouter", "openai", "search").build({ ...a, mode: "search", provider: "openrouter" }).plugins, [{ id: "web" }]);
  assert.equal(route("openrouter", "openai", "chat").build({ ...a, mode: "chat", provider: "openrouter" }).plugins, undefined);
  const an = route("anthropic", "anthropic", "reasoning").build({ ...a, mode: "reasoning" });
  assert.ok(an.thinking.budget_tokens < an.max_tokens);
  assert.equal(route("anthropic", "anthropic", "search").build({ ...a, mode: "search" }).tools[0].name, "web_search");
});
test("parse anthropic search + thinking", () => {
  const r = route("anthropic", "anthropic", "search").parse({ content: [
    { type: "thinking", thinking: "hmm" },
    { type: "web_search_tool_result", content: [{ url: "https://a", title: "A" }] },
    { type: "text", text: "answer", citations: [{ url: "https://a", title: "A" }, { url: "https://b" }] }] });
  assert.equal(r.text, "answer"); assert.equal(r.reasoning, "hmm"); assert.deepEqual(r.sources.map((s) => s.url), ["https://a", "https://b"]);
});
test("parse responses + chat shapes", () => {
  const r = route("openai", "openai", "search").parse({ output: [
    { type: "reasoning", summary: [{ text: "plan" }] },
    { type: "message", content: [{ text: "hi", annotations: [{ type: "url_citation", url: "https://x", title: "X" }] }] }] });
  assert.deepEqual([r.text, r.reasoning, r.sources.length], ["hi", "plan", 1]);
  const c = route("groq", "openai", "chat").parse({ choices: [{ message: { content: "yo", reasoning: "r", executed_tools: [{ search_results: { results: [{ url: "https://g", title: "G" }] } }] } }] });
  assert.deepEqual([c.text, c.reasoning, c.sources[0].url], ["yo", "r", "https://g"]);
  assert.equal(route("groq", "openai", "chat").parse({ error: "x" }).text, null);
});
test("cursor runs the CLI with the key in env, not argv", async () => {
  const fs = await import("node:fs"), os = await import("node:os"), path = await import("node:path");
  const bin = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "fakecursor-")), "cursor-agent");
  // Fake CLI: fails like an auth error without a key, else echoes the prompt back as Cursor's JSON shape.
  fs.writeFileSync(bin, `#!/bin/sh\n[ "$CURSOR_API_KEY" = good ] || { echo "Authentication required" >&2; exit 1; }\nfor a; do last="$a"; done\nprintf '{"type":"result","is_error":false,"result":"echo: %s"}' "$last"\n`, { mode: 0o755 });
  process.env.CURSOR_BIN = bin;
  const c = route("cursor", "cursor", "chat");
  assert.equal(route("cursor", "cursor", "search"), null);
  const body = c.build({ model: "auto", messages: [{ role: "user", content: "hi" }] });
  assert.ok(!body.args.includes("good"));
  const ok = await c.exec({ apiKey: "good", body });
  assert.equal(ok.status, 200);
  assert.equal(c.parse(await ok.json()).text, "echo: hi");
  const bad = await c.exec({ apiKey: "nope", body });
  assert.equal(bad.status, 401);
  process.env.CURSOR_BIN = "/nonexistent/cursor-agent";
  await assert.rejects(c.exec({ apiKey: "good", body }), /not installed/);
});
test("cursor workdir: runs there, keeps it, rejects missing", async () => {
  const fs = await import("node:fs"), os = await import("node:os"), path = await import("node:path");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "fakecursor-"));
  const bin = path.join(dir, "cursor-agent"), work = path.join(dir, "work");
  fs.mkdirSync(work);
  fs.writeFileSync(bin, `#!/bin/sh\nprintf '{"is_error":false,"result":"%s"}' "$PWD"\n`, { mode: 0o755 });
  process.env.CURSOR_BIN = bin;
  const c = route("cursor", "cursor", "chat"), msgs = [{ role: "user", content: "x" }];
  const body = c.build({ model: "auto", messages: msgs, workdir: work });
  assert.ok(body.args.includes("--force"));
  assert.equal(c.parse(await (await c.exec({ apiKey: "k", body })).json()).text, work);
  assert.ok(fs.existsSync(work), "user folder must never be deleted");
  await assert.rejects(c.exec({ apiKey: "k", body: c.build({ model: "auto", messages: msgs, workdir: work + "/nope" }) }), /not found/);
  assert.equal(c.build({ model: "auto", messages: msgs, workdir: "~/x" }).cwd, path.join(os.homedir(), "x"));
});
