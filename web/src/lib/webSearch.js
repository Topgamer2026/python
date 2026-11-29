// Keyless web search with automatic provider fallback.
//
// Providers (all work without an account or API key):
//   1. Tavily    — REST /search with the X-Tavily-Access-Mode: keyless header
//   2. Firecrawl — REST /v2/search with no Authorization header
//   3. Parallel  — hosted MCP https://mcp.parallel.ai/mcp (tool web_search)
//   4. Exa       — hosted MCP https://mcp.exa.ai/mcp (tool web_search_exa)
//   5. DuckDuckGo — lite/html result pages, scraped without a key
//
// Keyless tiers are rate limited, often per shared IP. Every failure is
// recorded and the next provider is tried; rate limits get one short retry.
// Browser build: every provider uses its keyless tier (no API keys in a static build).

export const DEFAULT_PROVIDERS = ["tavily", "firecrawl", "parallel", "exa", "duckduckgo"];

const TAVILY_URL = "https://api.tavily.com/search";
const FIRECRAWL_URL = "https://api.firecrawl.dev/v2/search";
const PARALLEL_MCP_URL = "https://mcp.parallel.ai/mcp";
const EXA_MCP_URL = "https://mcp.exa.ai/mcp";
const DDG_LITE_URL = "https://lite.duckduckgo.com/lite/";
const DDG_HTML_URL = "https://html.duckduckgo.com/html/";
const TIMEOUT_MS = 15000;

// AbortSignal.timeout / AbortSignal.any exist in modern browsers; these small
// helpers fall back to a local AbortController where they are unavailable.
function timeoutSignal(ms) {
  if (typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function") {
    return AbortSignal.timeout(ms);
  }
  const controller = new AbortController();
  setTimeout(() => controller.abort(), ms);
  return controller.signal;
}

function anySignal(signals) {
  if (typeof AbortSignal !== "undefined" && typeof AbortSignal.any === "function") {
    return AbortSignal.any(signals);
  }
  const controller = new AbortController();
  for (const s of signals) {
    if (!s) continue;
    if (s.aborted) {
      controller.abort(s.reason);
      break;
    }
    s.addEventListener("abort", () => controller.abort(s.reason), { once: true });
  }
  return controller.signal;
}

export class WebSearchError extends Error {
  constructor(message, { rateLimited = false, retryAfter = 0, provider = "" } = {}) {
    super(message);
    this.name = "WebSearchError";
    this.rateLimited = rateLimited;
    this.retryAfter = retryAfter;
    this.provider = provider;
  }
}

// ---------- text / result helpers ----------

export function cleanText(value, limit = 1200) {
  if (value === null || value === undefined) return "";
  if (Array.isArray(value)) return value.map((v) => cleanText(v, limit)).filter(Boolean).join(" ").slice(0, limit);
  if (typeof value === "object") return Object.values(value).map((v) => cleanText(v, limit)).filter(Boolean).join(" ").slice(0, limit);
  return decodeEntities(String(value)).replace(/\s+/g, " ").trim().slice(0, limit);
}

function decodeEntities(text) {
  return String(text)
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#(?:0?39|x27);/gi, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)));
}

function stripTags(html = "", limit = 1200) {
  return cleanText(String(html).replace(/<[^>]*>/g, " "), limit);
}

const SNIPPET_KEYS = ["snippet", "content", "description", "text", "excerpt", "excerpts", "raw_content", "highlights"];
const TITLE_KEYS = ["title", "name", "heading"];
const SCORE_KEYS = ["score", "relevance_score"];

// Walk arbitrary nested provider JSON and pull out anything that looks like a hit.
export function extractResults(payload, source, limit) {
  const found = [];
  const seen = new Set();
  function walk(node, depth = 0) {
    if (depth > 12 || found.length >= limit || !node || typeof node !== "object") return;
    if (Array.isArray(node)) {
      node.forEach((item) => walk(item, depth + 1));
      return;
    }
    const url = node.url || node.link;
    if (typeof url === "string" && /^https?:\/\//i.test(url)) {
      const title = TITLE_KEYS.map((k) => cleanText(node[k], 300)).find(Boolean) || "";
      const snippet = SNIPPET_KEYS.map((k) => cleanText(node[k])).find(Boolean) || "";
      const score = SCORE_KEYS.map((k) => Number(node[k])).find((n) => Number.isFinite(n));
      const key = url.replace(/\/+$/, "");
      if (!seen.has(key)) {
        seen.add(key);
        found.push({ title: title || url, url: key, snippet, source, score });
      }
    }
    Object.values(node).forEach((value) => {
      if (value && typeof value === "object") walk(value, depth + 1);
    });
  }
  walk(payload);
  return found.slice(0, limit);
}

function retryAfterFrom(text = "", header = "") {
  const match = String(text).match(/retry[_-]?after(?:_seconds)?["':\s]*(\d+(?:\.\d+)?)/i);
  if (match) return Number(match[1]);
  const plain = String(header).trim();
  return /^\d+(?:\.\d+)?$/.test(plain) ? Number(plain) : 0;
}

function isRateLimit(message = "") {
  return /rate limit|too many requests|429/i.test(String(message));
}

async function request(url, { provider, signal, ...options }) {
  const timeout = timeoutSignal(TIMEOUT_MS);
  const combined = signal ? anySignal([timeout, signal]) : timeout;
  let res;
  try {
    res = await fetch(url, { ...options, signal: combined });
  } catch (err) {
    throw new WebSearchError(`${provider} request failed: ${err.message}`, { provider });
  }
  if (res.status === 429) {
    const text = await res.text().catch(() => "");
    throw new WebSearchError(`${provider} keyless rate limit (HTTP 429)`, {
      provider, rateLimited: true, retryAfter: retryAfterFrom(text, res.headers.get("retry-after")),
    });
  }
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new WebSearchError(`${provider} returned HTTP ${res.status}: ${cleanText(text, 200)}`, { provider });
  }
  return res;
}

function delay(ms, signal) {
  if (!(ms > 0)) return Promise.resolve();
  return new Promise((resolve) => {
    const timer = setTimeout(done, ms);
    function done() { clearTimeout(timer); signal?.removeEventListener?.("abort", done); resolve(); }
    signal?.addEventListener?.("abort", done, { once: true });
  });
}

// ---------- minimal MCP client (streamable HTTP) ----------

class McpClient {
  constructor(url, { headers = {}, signal } = {}) {
    this.url = url;
    this.headers = { "Content-Type": "application/json", Accept: "application/json, text/event-stream", ...headers };
    this.signal = signal;
    this.id = 0;
    this.sessionId = null;
    this.ready = false;
  }

  async _post(payload) {
    const headers = { ...this.headers };
    if (this.sessionId) headers["Mcp-Session-Id"] = this.sessionId;
    const res = await request(this.url, {
      provider: "mcp", signal: this.signal, method: "POST", headers, body: JSON.stringify(payload),
    });
    const session = res.headers.get("mcp-session-id");
    if (session) this.sessionId = session;
    const type = res.headers.get("content-type") || "";
    let messages;
    if (type.includes("text/event-stream")) {
      const text = await res.text();
      messages = text.split(/\r?\n\r?\n/).flatMap((block) =>
        block.split(/\r?\n/).filter((line) => line.startsWith("data:")).map((line) => {
          try { return JSON.parse(line.slice(5).trim()); } catch { return null; }
        })
      ).filter(Boolean);
    } else {
      const data = await res.json();
      messages = Array.isArray(data) ? data : [data];
    }
    return messages;
  }

  async _call(method, params) {
    this.id += 1;
    const id = this.id;
    const messages = await this._post({ jsonrpc: "2.0", id, method, params });
    const message = messages.find((m) => m && m.id === id);
    if (!message) throw new WebSearchError(`No MCP response for ${method}`);
    if (message.error) {
      const text = JSON.stringify(message.error);
      throw new WebSearchError(text, {
        rateLimited: isRateLimit(text), retryAfter: retryAfterFrom(text),
      });
    }
    return message.result || {};
  }

  async init() {
    if (this.ready) return;
    await this._call("initialize", {
      protocolVersion: "2025-03-26",
      capabilities: {},
      clientInfo: { name: "swimplan-websearch", version: "1.0" },
    });
    await this._post({ jsonrpc: "2.0", method: "notifications/initialized" }).catch(() => {});
    this.ready = true;
  }

  async callTool(name, args) {
    await this.init();
    const result = await this._call("tools/call", { name, arguments: args });
    if (result.isError) {
      const text = (result.content || []).map((c) => c?.text || "").join(" ");
      throw new WebSearchError(text || `MCP tool ${name} failed`, {
        rateLimited: isRateLimit(text), retryAfter: retryAfterFrom(text),
      });
    }
    if (result.structuredContent) return result.structuredContent;
    const parts = (result.content || []).map((item) => {
      if (item?.type === "text" || item?.type === "resource") {
        const text = item.text || item.resource?.text || "";
        const trimmed = String(text).trim();
        if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
          try { return JSON.parse(trimmed); } catch { return text; }
        }
        return text;
      }
      return item;
    });
    return parts.length === 1 ? parts[0] : parts;
  }
}

// ---------- providers ----------

const providers = {
  tavily: {
    name: "tavily",
    async run(query, maxResults, { signal }) {
      const headers = { "Content-Type": "application/json", "X-Tavily-Access-Mode": "keyless" };
      const res = await request(TAVILY_URL, {
        provider: "Tavily", signal, method: "POST", headers,
        body: JSON.stringify({
          query, max_results: maxResults, search_depth: "basic", include_answer: false, include_raw_content: false,
        }),
      });
      const data = await res.json();
      if (data?.error) throw new WebSearchError(`Tavily error: ${cleanText(data.error, 200)}`);
      const results = extractResults(data?.results || [], "tavily", maxResults);
      if (!results.length) throw new WebSearchError("Tavily returned no results");
      return results;
    },
  },

  firecrawl: {
    name: "firecrawl",
    async run(query, maxResults, { signal }) {
      const headers = { "Content-Type": "application/json" };
      const res = await request(FIRECRAWL_URL, {
        provider: "Firecrawl", signal, method: "POST", headers,
        body: JSON.stringify({ query, limit: maxResults }),
      });
      const data = await res.json();
      if (data?.success === false) throw new WebSearchError(`Firecrawl error: ${cleanText(data.error, 200)}`);
      const results = extractResults(data?.data || {}, "firecrawl", maxResults);
      if (!results.length) throw new WebSearchError("Firecrawl returned no results");
      return results;
    },
  },

  parallel: {
    name: "parallel",
    async run(query, maxResults, { signal }) {
      const headers = {};
      const client = new McpClient(PARALLEL_MCP_URL, { headers, signal });
      const words = query.split(/\s+/);
      const queries = [query];
      if (words.length > 5) queries.push(words.slice(0, 5).join(" "));
      const payload = await client.callTool("web_search", {
        objective: `Find current web sources that answer: ${query}`,
        search_queries: queries,
      });
      const results = extractResults(payload, "parallel", maxResults);
      if (!results.length) throw new WebSearchError("Parallel returned no results");
      return results;
    },
  },

  exa: {
    name: "exa",
    async run(query, maxResults, { signal }) {
      const headers = {};
      const client = new McpClient(EXA_MCP_URL, { headers, signal });
      const payload = await client.callTool("web_search_exa", { query, numResults: maxResults });
      // Keyless Exa MCP returns plain-text "Title / URL / Highlights" blocks.
      const results = typeof payload === "string"
        ? parseExaText(payload, maxResults)
        : extractResults(payload, "exa", maxResults);
      if (!results.length) throw new WebSearchError(`Exa returned no results: ${cleanText(payload, 200)}`);
      return results;
    },
  },

  duckduckgo: {
    name: "duckduckgo",
    async run(query, maxResults, { signal }) {
      let reason = "no results";
      for (const endpoint of [DDG_LITE_URL, DDG_HTML_URL]) {
        for (const method of ["GET", "POST"]) {
          const isGet = method === "GET";
          const url = isGet ? `${endpoint}?q=${encodeURIComponent(query)}` : endpoint;
          const options = isGet
            ? { method: "GET", headers: { "Accept-Language": "en-US,en;q=0.9" } }
            : {
                method: "POST",
                headers: { "Content-Type": "application/x-www-form-urlencoded", Referer: "https://duckduckgo.com/" },
                body: new URLSearchParams({ q: query }).toString(),
              };
          try {
            const res = await request(url, { provider: "DuckDuckGo", signal, ...options });
            const page = await res.text();
            if (page.includes("anomaly-modal")) {
              reason = "bot challenge (IP blocked)";
              continue;
            }
            const results = parseDdg(page, maxResults);
            if (results.length) return results;
          } catch (err) {
            if (signal?.aborted || err.rateLimited) throw err;
            reason = String(err.message || err);
          }
        }
      }
      throw new WebSearchError(`DuckDuckGo returned no results (${reason})`);
    },
  },
};

// Keyless Exa MCP: "Title: ...\nURL: ...\nPublished: ...\nAuthor: ...\nHighlights:\n..." separated by ---.
export function parseExaText(payload = "", limit = 10) {
  return String(payload).split(/\n\s*---+\s*\n/).flatMap((block) => {
    const title = block.match(/^Title:\s*(.+)$/im)?.[1];
    const url = block.match(/^URL:\s*(https?:\/\/\S+)/im)?.[1];
    if (!title || !url) return [];
    const highlights = block.split(/Highlights:/i)[1] || "";
    return [{
      title: cleanText(title, 250), url: url.replace(/[.,;)]+$/, ""),
      snippet: cleanText(highlights, 800), source: "exa",
    }];
  }).slice(0, limit);
}

export function parseDdg(html = "", limit = 10) {
  const items = [];
  const hrefRe = /<a\b([^>]*)>([\s\S]*?)<\/a>/gi;
  for (const match of html.matchAll(hrefRe)) {
    if (!/result-link|result__a/i.test(match[1])) continue;
    const href = match[1].match(/href\s*=\s*["']([^"']+)["']/i)?.[1] || "";
    const url = decodeDdgUrl(href);
    if (url) items.push({ title: stripTags(match[2], 250) || url, url, snippet: "", source: "duckduckgo" });
  }
  let index = 0;
  const snippetRe = /<(?:td|a)\b([^>]*)>([\s\S]*?)<\/(?:td|a)>/gi;
  for (const match of html.matchAll(snippetRe)) {
    if (!/result-snippet|result__snippet/i.test(match[1])) continue;
    if (items[index]) items[index].snippet = stripTags(match[2], 800);
    index += 1;
  }
  return items.slice(0, limit);
}

function decodeDdgUrl(href = "") {
  if (!href) return "";
  try {
    const full = href.startsWith("//") ? `https:${href}` : href;
    const url = new URL(full);
    const target = url.searchParams.get("uddg");
    if (target) return target;
    if (!/duckduckgo\.com/i.test(url.hostname)) return full;
  } catch { /* ignore malformed redirect */ }
  return "";
}

// ---------- public API ----------

export async function webSearch(query, {
  maxResults = 5,
  signal,
  onAttempt,
  providerNames = DEFAULT_PROVIDERS,
} = {}) {
  const text = String(query || "").trim();
  if (!text) throw new WebSearchError("Search query must not be empty");
  const attempts = [];

  for (const name of providerNames) {
    const provider = providers[name];
    if (!provider) throw new WebSearchError(`Unknown search provider: ${name}`);
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const results = await provider.run(text, maxResults, { signal });
        if (!results.length) throw new WebSearchError(`${name} returned no results`);
        return { results: results.slice(0, maxResults), provider: name, attempts };
      } catch (err) {
        if (signal?.aborted) throw err;
        const retryable = err.rateLimited && attempt === 0;
        attempts.push({
          provider: name, status: retryable ? "rate_limited" : "error",
          detail: String(err.message || err).slice(0, 250),
        });
        onAttempt?.({ provider: name, status: retryable ? "rate_limited" : "error", detail: String(err.message || err).slice(0, 160) });
        if (retryable) await delay(Math.min(err.retryAfter || 0.5, 3) * 1000, signal);
        else break;
      }
    }
  }
  throw new WebSearchError(`All web search providers failed: ${attempts.map((a) => `${a.provider}=${a.status}`).join(", ")}`);
}

// A compact, citation-friendly block to append to an LLM prompt.
export function formatWebContext(results = [], provider = "", limit = 1500) {
  if (!results.length) return "";
  const lines = results.map((r, i) =>
    `${i + 1}. ${r.title} (${r.url})\n   ${r.snippet || "(no snippet)"}`
  );
  return `Live web search (${provider}) — use only if relevant; cite URLs, do not copy long passages:\n${lines.join("\n")}`.slice(0, limit);
}
