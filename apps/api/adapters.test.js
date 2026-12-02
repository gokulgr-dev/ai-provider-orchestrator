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
