// A mode is a recipe: how to build the request body and how to read the reply back.
// Every adapter returns the same shape: { text, reasoning, sources: [{url, title}] }.
const uniq = (xs) => [...new Map(xs.filter((s) => s?.url).map((s) => [s.url, { url: s.url, title: s.title }])).values()];
const bearer = (key) => ({ authorization: `Bearer ${key}` });

// Extra fields for OpenAI-style /chat/completions, keyed by provider then mode.
const EXTRA = {
  openrouter: { search: { plugins: [{ id: "web" }] }, reasoning: { reasoning: { effort: "medium" } } },
  groq: { search: { tools: [{ type: "browser_search" }] }, reasoning: { reasoning_format: "parsed" } },
};

const chat = {
  path: "/chat/completions",
  headers: bearer,
  build: ({ model, messages, mode, provider }) => ({ model, messages, ...EXTRA[provider]?.[mode] }),
  parse(j) {
    const m = j.choices?.[0]?.message ?? {};
    return {
      text: m.content ?? null,
      reasoning: m.reasoning ?? m.reasoning_content ?? null,
      sources: uniq([
        ...(m.annotations ?? []).map((a) => a.url_citation), // OpenRouter, OpenAI search models
        ...(m.executed_tools ?? []).flatMap((t) => t.search_results?.results ?? []), // Groq compound
        ...(j.citations ?? []).map((url) => ({ url })), // Perplexity
      ]),
    };
  },
};

// OpenAI's search and reasoning summaries only exist on /responses.
const responses = {
  path: "/responses",
  headers: bearer,
  build: ({ model, messages, mode }) => ({
    model, input: messages,
    ...(mode === "search" && { tools: [{ type: "web_search" }] }),
    ...(mode === "reasoning" && { reasoning: { effort: "medium", summary: "auto" } }),
  }),
  parse(j) {
    const out = j.output ?? [], parts = out.filter((o) => o.type === "message").flatMap((o) => o.content ?? []);
    return {
      text: parts.map((c) => c.text ?? "").join("") || null,
      reasoning: out.filter((o) => o.type === "reasoning").flatMap((o) => o.summary ?? []).map((s) => s.text).join("\n\n") || null,
      sources: uniq(parts.flatMap((c) => c.annotations ?? []).filter((a) => a.type === "url_citation")),
    };
  },
};

const anthropic = {
  path: "/messages",
  headers: (key) => ({ "x-api-key": key, "anthropic-version": "2023-06-01" }),
  build: ({ model, messages, mode }) => ({
    model, messages,
    max_tokens: { search: 2048, reasoning: 4096 }[mode] ?? 1024, // thinking budget must stay below max_tokens
    ...(mode === "search" && { tools: [{ type: "web_search_20250305", name: "web_search", max_uses: 3 }] }),
    ...(mode === "reasoning" && { thinking: { type: "enabled", budget_tokens: 2048 } }),
  }),
  parse(j) {
    const c = j.content ?? [];
    return {
      text: c.filter((b) => b.type === "text").map((b) => b.text).join("") || null,
      reasoning: c.filter((b) => b.type === "thinking").map((b) => b.thinking).join("\n\n") || null,
      sources: uniq([
        ...c.filter((b) => b.type === "web_search_tool_result").flatMap((b) => (Array.isArray(b.content) ? b.content : [])),
        ...c.flatMap((b) => b.citations ?? []),
      ]),
    };
  },
};

const ALL = ["chat", "search", "reasoning"];
export const SUPPORT = { openai: ALL, anthropic: ALL, openrouter: ALL, groq: ALL }; // anyone else: chat only
export const NOTES = {
  groq: { search: "Only openai/gpt-oss-* models search (browser_search); other models ignore or reject it.", reasoning: "Only some models reason (e.g. qwen3, deepseek-r1 distills)." },
  openai: { search: "Uses the /responses API.", reasoning: "Uses /responses; needs a reasoning model (o-series, gpt-5)." },
  anthropic: { search: "Web search must be enabled for your org in the Anthropic console." },
};
export const modesFor = (providerId) => SUPPORT[providerId] ?? ["chat"];

export function route(providerId, protocol, mode) {
  if (!modesFor(providerId).includes(mode)) return null;
  return protocol === "anthropic" ? anthropic : providerId === "openai" && mode !== "chat" ? responses : chat;
}
