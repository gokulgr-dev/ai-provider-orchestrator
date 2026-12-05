"use client";
import { useEffect, useState } from "react";

const API = "http://localhost:4000";
const j = (p, o) => fetch(API + p, o).then(r => r.json());
const tone = s => (s === 200 ? "ok" : s === 429 ? "warn" : "bad");
const fmt = n => (n || 0).toLocaleString();

// Pull the reply text / error message out of either provider format.
const replyText = r => r.reply?.text ?? null;
const errorText = r => {
  const e = r.response?.error ?? r.response?.message ?? r.error ?? (typeof r.response === "string" ? r.response : null);
  return (typeof e === "string" ? e : e?.message) || (r.status !== 200 ? JSON.stringify(r.response) : null);
};
const explain = r => {
  const s = r.status, ra = r.rateLimit?.["retry-after"];
  if (s === 0) return `Could not reach ${r.url}. Check the base URL and your network. (${r.error})`;
  if (s === 200) return replyText(r) != null
    ? `The provider accepted the request and replied in ${r.ms}ms, using ${fmt(r.inputTokens)} input + ${fmt(r.outputTokens)} output tokens.`
    : "The provider returned 200 but no reply text was found. Check the JSON view for the raw response.";
  if (s === 401) return "The provider rejected the API key (401). Edit the key and try again.";
  if (s === 403) return "The key is valid but not allowed to do this (403): wrong plan, region, or no access to this model.";
  if (s === 404) return "The model or URL was not found (404). Check the model id and the base URL.";
  if (s === 400 || s === 422) return `The provider rejected the request itself (${s}). Usually a bad model id or parameter. Read the error above.`;
  if (s === 429) return `Rate limited (429). Too many requests or tokens for this key${ra ? `. Retry after ${ra}s` : ""}. See the rate-limit headers in the JSON view.`;
  if (s >= 500) return `The provider had a server-side problem (${s}). Not your request; retry later.`;
  return `Unexpected status ${s}. See the JSON view.`;
};

const dur = ms => { const s = Math.max(0, Math.round(ms / 1000)); return s >= 3600 ? `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m` : s >= 60 ? `${Math.floor(s / 60)}m ${s % 60}s` : `${s}s`; };

// One bar per limit the provider reported (requests / tokens, per minute or per day).
function Limits({ limits, now }) {
  if (!limits?.length) return <div className="hint">No rate-limit headers from this provider.</div>;
  return limits.map(l => {
    const used = l.limit - l.remaining, pct = Math.min(100, (used / l.limit) * 100);
    const left = l.resetAt && now ? Date.parse(l.resetAt) - now : null;
    return <div key={l.kind} className="lim">
      <div className="row" style={{ justifyContent: "space-between" }}>
        <b>{l.kind}{l.window ? ` / ${l.window}` : ""}</b>
        <span>{fmt(l.remaining)} left of {fmt(l.limit)} · {pct.toFixed(1)}% used</span>
      </div>
      <div className={`bar ${pct >= 90 ? "bad" : pct >= 70 ? "warn" : ""}`}><i style={{ width: `${pct}%` }} /></div>
      <div className="hint" style={{ marginTop: -8 }}>{left == null ? "reset time not reported" : left > 0 ? `resets in ${dur(left)}` : "reset time passed, send again to refresh"}</div>
    </div>;
  });
}

export default function Page() {
  const [providers, setProviders] = useState([]);
  const [pid, setPid] = useState("openai");
  const [custom, setCustom] = useState({ baseUrl: "", protocol: "openai" });
  const [saved, setSaved] = useState({});      // masked saved keys
  const [keyInput, setKeyInput] = useState(""); // empty = use saved key
  const [editing, setEditing] = useState(false);
  const [model, setModel] = useState("");
  const [workdir, setWorkdir] = useState(""); // cursor only; empty = fresh temp folder
  const [prompt, setPrompt] = useState("Say hi in 5 words.");
  const [last, setLast] = useState(null);
  const [logs, setLogs] = useState([]);
  const [stats, setStats] = useState({ providers: {}, models: {} });
  const [tab, setTab] = useState("models");
  const [busy, setBusy] = useState(false);
  const [thread, setThread] = useState([]); // {role: user|assistant|error, content, failed?}
  const [view, setView] = useState("chat");
  const [mode, setMode] = useState("chat");
  const [now, setNow] = useState(0);
  useEffect(() => { setNow(Date.now()); const t = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(t); }, []);

  const refresh = async () => {
    setLogs(await j("/logs")); setStats(await j("/stats")); setSaved(await j("/keys"));
  };
  useEffect(() => { j("/providers").then(setProviders); refresh(); }, []);

  const isCustom = pid === "__custom";
  const p = providers.find(x => x.id === pid);
  const baseUrl = isCustom ? custom.baseUrl : p?.baseUrl;
  const protocol = isCustom ? custom.protocol : p?.protocol;
  const keyId = isCustom ? custom.baseUrl : pid;
  const savedKey = saved[keyId];
  const modes = isCustom ? ["chat"] : p?.modes ?? ["chat"];
  const note = p?.notes?.[mode];
  const ctx = p?.models.find(x => x.id === model)?.context;
  const showKeyInput = !savedKey || editing;
  const canSend = !busy && model && baseUrl && (savedKey || keyInput);

  const saveEdit = async () => {
    await fetch(`${API}/keys/${encodeURIComponent(keyId)}`, { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ apiKey: keyInput }) });
    setKeyInput(""); setEditing(false); refresh();
  };
  const removeKey = async () => { await fetch(`${API}/keys/${encodeURIComponent(keyId)}`, { method: "DELETE" }); setEditing(false); refresh(); };
  const send = async () => {
    setBusy(true);
    const sent = prompt;
    const history = thread.filter(m => (m.role === "user" || m.role === "assistant") && !m.failed);
    setThread(t => [...t, { role: "user", content: sent }]);
    setPrompt("");
    const r = await j("/chat", { method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ providerId: keyId, baseUrl, protocol, apiKey: keyInput || undefined, model, mode, workdir: protocol === "cursor" ? workdir : undefined, messages: [...history, { role: "user", content: sent }].map(({ role, content }) => ({ role, content })) }) });
    const text = r.status === 200 ? replyText(r) : null;
    setThread(t => text != null
      ? [...t, { role: "assistant", content: text, reasoning: r.reply.reasoning, sources: r.reply.sources, mode }]
      : [...t.slice(0, -1), { role: "user", content: sent, failed: true }, { role: "error", content: errorText(r) || "No reply text in response" }]);
    setLast(r); setKeyInput(""); setEditing(false); setBusy(false); refresh();
  };

  const rows = Object.values(stats.models);
  const provRows = Object.entries(stats.providers);

  return (
    <div className="wrap">
      <header><h1>AI Provider Tester</h1><span className="sub">{providers.length} providers · keys saved locally</span></header>
      <div className="grid">
        <section>
          <div className="panel">
            <h3>Request</h3>
            <label>Provider</label>
            <select value={pid} onChange={e => { setPid(e.target.value); setModel(""); setMode("chat"); setKeyInput(""); setEditing(false); }}>
              {providers.map(x => <option key={x.id} value={x.id}>{x.name}</option>)}
              <option value="__custom">Custom endpoint…</option>
            </select>
            {isCustom && <>
              <label>Base URL</label>
              <div className="row">
                <input placeholder="https://host/v1" value={custom.baseUrl} onChange={e => setCustom({ ...custom, baseUrl: e.target.value })} />
                <select style={{ maxWidth: 120 }} value={custom.protocol} onChange={e => setCustom({ ...custom, protocol: e.target.value })}><option>openai</option><option>anthropic</option></select>
              </div>
            </>}
            <label>Model</label>
            <input list="models" placeholder="pick or type a model id" value={model} onChange={e => setModel(e.target.value)} />
            <datalist id="models">{p?.models.map(x => <option key={x.id} value={x.id} />)}</datalist>
            <label>Mode</label>
            <div className="tabs" style={{ margin: 0 }}>
              {["chat", "search", "reasoning"].map(m => <button key={m} disabled={!modes.includes(m)} className={mode === m ? "on" : ""} onClick={() => setMode(m)}>{m}</button>)}
            </div>
            {note && <div className="hint">{note}</div>}
            {!modes.includes("search") && <div className="hint">Search and reasoning aren't wired for this provider yet.</div>}
            <label>API key</label>
            {showKeyInput ? (
              <div className="row">
                <input type="password" autoComplete="off" placeholder={savedKey ? `replace ${savedKey.masked}` : "paste key — saved after first use"} value={keyInput} onChange={e => setKeyInput(e.target.value)} />
                {editing && <><button className="ghost" disabled={!keyInput} onClick={saveEdit}>Save</button><button className="ghost" onClick={() => { setEditing(false); setKeyInput(""); }}>Cancel</button></>}
              </div>
            ) : (
              <div className="row">
                <input readOnly className="mono" value={savedKey.masked} />
                <button className="ghost" onClick={() => setEditing(true)}>Edit</button>
                <button className="ghost" onClick={removeKey}>Delete</button>
              </div>
            )}
            <div className="hint mono">{baseUrl || "—"} · {protocol || "—"}{ctx ? ` · ${fmt(ctx)} ctx` : ""}</div>
            {protocol === "cursor" && <>
              <label>Working folder</label>
              <input className="mono" placeholder="/home/you/project (empty = new temp folder)" value={workdir} onChange={e => setWorkdir(e.target.value)} />
              <div className="hint">Where the agent starts. It has full access to your whole system, not just this folder.</div>
            </>}
            <label>Prompt</label>
            <textarea rows={4} value={prompt} onChange={e => setPrompt(e.target.value)} />
            <button className="wide" disabled={!canSend} onClick={send}>{busy ? "Sending…" : "Send"}</button>
          </div>

          {last && <div className="panel">
            <h3>Result</h3>
            <span className={`pill ${tone(last.status)}`}>{last.status || "network error"}</span>
            <div className="metrics">
              <div className="metric"><b>{last.ms}ms</b><span>latency</span></div>
              <div className="metric"><b>{fmt(last.inputTokens)}</b><span>in tokens</span></div>
              <div className="metric"><b>{fmt(last.outputTokens)}</b><span>out tokens</span></div>
              {last.reasoningTokens > 0 && <div className="metric"><b>{fmt(last.reasoningTokens)}</b><span>reasoning</span></div>}
              {last.searches > 0 && <div className="metric"><b>{last.searches}</b><span>searches</span></div>}
            </div>
            {ctx && <><div className="bar"><i style={{ width: `${Math.min(100, ((last.inputTokens + last.outputTokens) / ctx) * 100)}%` }} /></div>
              <div className="hint" style={{ marginTop: -8, marginBottom: 12 }}>{(((last.inputTokens + last.outputTokens) / ctx) * 100).toFixed(3)}% of context</div></>}
            <h3>Rate limits (this model)</h3><Limits limits={last.limits} now={now} />
          </div>}
        </section>

        <section>
          <div className="panel">
            <div className="row" style={{ alignItems: "center", marginBottom: 12 }}>
              <div className="tabs" style={{ margin: 0 }}>
                <button className={view === "chat" ? "on" : ""} onClick={() => setView("chat")}>Chat</button>
                <button className={view === "json" ? "on" : ""} onClick={() => setView("json")}>JSON</button>
              </div>
              <button className="ghost" style={{ marginLeft: "auto" }} onClick={() => { setThread([]); setLast(null); }}>New chat</button>
            </div>
            {last && <div className={`note ${tone(last.status)}`}><b>What happened:</b> {explain(last)}</div>}
            {view === "chat" ? (
              <div className="chat">
                {!thread.length && <div className="hint">Send a message to start. Replies appear here as a normal chat.</div>}
                {thread.map((m, i) => <div key={i} className={`msg ${m.role}${m.failed ? " failed" : ""}`}>
                  <span className="who">{m.role === "user" ? "You" : m.role === "error" ? `Error ${last?.status || ""}` : `${model}${m.mode && m.mode !== "chat" ? ` · ${m.mode}` : ""}`}</span>{m.reasoning && <details className="think"><summary>Thinking</summary>{m.reasoning}</details>}{m.content}
                  {m.sources?.length > 0 && <div className="sources">Sources: {m.sources.map((s, k) => <a key={s.url} href={s.url} target="_blank" rel="noreferrer">[{k + 1}] {s.title || new URL(s.url).hostname}</a>)}</div>}</div>)}
                {busy && <div className="msg assistant sub">Waiting for {model}…</div>}
              </div>
            ) : last ? <>
              <h3>Request · POST {last.url}</h3><pre>{JSON.stringify(last.request, null, 2)}</pre>
              <h3>Response · {last.status || "no response"}</h3><pre>{typeof last.response === "string" ? last.response : JSON.stringify(last.response ?? { error: last.error }, null, 2)}</pre>
              <h3>Rate-limit headers</h3><pre>{JSON.stringify(last.rateLimit, null, 2)}</pre>
            </> : <div className="hint">Nothing yet.</div>}
          </div>

          <div className="panel">
            <div className="row" style={{ alignItems: "center", marginBottom: 12 }}>
              <div className="tabs" style={{ margin: 0 }}>
                <button className={tab === "limits" ? "on" : ""} onClick={() => setTab("limits")}>Limits</button>
                <button className={tab === "models" ? "on" : ""} onClick={() => setTab("models")}>By model</button>
                <button className={tab === "providers" ? "on" : ""} onClick={() => setTab("providers")}>By provider</button>
              </div>
              <button className="ghost" style={{ marginLeft: "auto" }} onClick={async () => { await fetch(`${API}/logs`, { method: "DELETE" }); refresh(); }}>Clear logs</button>
            </div>
            <div className="scroll">
              {tab === "limits" ? <>
                <div className="hint" style={{ marginBottom: 10 }}>Limits come from the provider's headers on the latest call. Providers apply them per model and per key or org, so each model has its own numbers. Observed counts are what this app sent.</div>
                {rows.map(s => <div key={s.provider + s.model} className="lim-card">
                  <b>{s.provider}</b> / <span className="mono">{s.model}</span>
                  <div className="hint">observed: {s.obs.reqMin} req &amp; {fmt(s.obs.tokMin)} tok in last min · {s.obs.reqDay} req &amp; {fmt(s.obs.tokDay)} tok in last 24h</div>
                  <Limits limits={s.limits} now={now} />
                </div>)}
              </> : tab === "models" ? (
                <table><thead><tr><th>Provider</th><th>Model</th><th>Reqs</th><th>Err</th><th>429</th><th>In</th><th>Out</th><th>Avg ms</th></tr></thead>
                  <tbody>{rows.map(s => <tr key={s.provider + s.model}><td>{s.provider}</td><td className="mono">{s.model}</td><td>{s.requests}</td><td>{s.errors}</td><td>{s.rateLimited}</td><td>{fmt(s.inputTokens)}</td><td>{fmt(s.outputTokens)}</td><td>{Math.round(s.totalMs / s.requests)}</td></tr>)}</tbody></table>
              ) : (
                <table><thead><tr><th>Provider</th><th>Reqs</th><th>Err</th><th>429</th><th>In</th><th>Out</th><th>Avg ms</th><th>Last rate-limit headers</th></tr></thead>
                  <tbody>{provRows.map(([k, s]) => <tr key={k}><td>{k}</td><td>{s.requests}</td><td>{s.errors}</td><td>{s.rateLimited}</td><td>{fmt(s.inputTokens)}</td><td>{fmt(s.outputTokens)}</td><td>{Math.round(s.totalMs / s.requests)}</td><td className="mono" style={{ fontSize: 11 }}>{JSON.stringify(s.lastRateLimit)}</td></tr>)}</tbody></table>
              )}
              {!rows.length && <div className="hint">No requests yet.</div>}
            </div>
          </div>

          <div className="panel">
            <h3>History</h3>
            {logs.map(l => <details key={l.id}>
              <summary><span className={`pill ${tone(l.status)}`}>{l.status}</span><span className="grow">{l.providerId} · <span className="mono">{l.model}</span>{l.mode && l.mode !== "chat" && <span className="pill"> {l.mode}</span>}</span><span className="sub">{l.ms}ms · {l.at.slice(11, 19)}</span></summary>
              <pre>{JSON.stringify(l, null, 2)}</pre>
            </details>)}
            {!logs.length && <div className="hint">Empty.</div>}
          </div>
        </section>
      </div>
    </div>
  );
}
