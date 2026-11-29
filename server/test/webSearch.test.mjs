// Tests for the keyless web search module. All HTTP is served locally, so no
// API keys, network access or rate limits are involved.
import { after, describe, it } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";

async function listen(handler) {
  const server = createServer(handler);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return {
    url: `http://127.0.0.1:${server.address().port}`,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

async function readBody(req) {
  let body = "";
  for await (const chunk of req) body += chunk;
  return body;
}

let tavilyCalls = 0;
const tavily = await listen(async (req, res) => {
  await readBody(req);
  tavilyCalls += 1;
  res.setHeader("Content-Type", "application/json");
  if (process.env.TAVILY_MODE === "ratelimit" && tavilyCalls === 1) {
    res.statusCode = 429;
    res.end(JSON.stringify({ error: { retry_after_seconds: 0.01 } }));
    return;
  }
  if (process.env.TAVILY_MODE === "fail") {
    res.statusCode = 500;
    res.end("{}");
    return;
  }
  res.end(JSON.stringify({ results: [{ title: "Tavily hit", url: "https://tavily.test/page", content: "tavily body" }] }));
});

const firecrawl = await listen(async (req, res) => {
  await readBody(req);
  res.setHeader("Content-Type", "application/json");
  res.end(JSON.stringify({ success: true, data: { web: [{ url: "https://firecrawl.test/page", title: "Firecrawl hit", description: "fc body" }] } }));
});

async function mcpHandler(req, res) {
  const message = JSON.parse(await readBody(req));
  res.setHeader("Content-Type", "application/json");
  if (message.method === "initialize") {
    res.setHeader("Mcp-Session-Id", "test-session");
    res.end(JSON.stringify({ jsonrpc: "2.0", id: message.id, result: { protocolVersion: "2025-03-26" } }));
  } else if (message.method === "notifications/initialized") {
    res.end("");
  } else if (message.method === "tools/call") {
    if (message.params.name === "web_search") {
      const payload = { results: [{ url: "https://parallel.test/page", title: "Parallel hit", excerpts: ["p body"] }] };
      res.end(JSON.stringify({ jsonrpc: "2.0", id: message.id, result: { content: [{ type: "text", text: JSON.stringify(payload) }] } }));
    } else {
      res.end(JSON.stringify({
        jsonrpc: "2.0", id: message.id,
        result: { content: [{ type: "text", text: "Title: Exa hit\nURL: https://exa.test/page\nPublished: N/A\nAuthor: N/A\nHighlights:\nexa body\n\n---\n\nTitle: Second\nURL: https://exa.test/two\nHighlights:\nmore" }] },
      }));
    }
  } else {
    res.end("{}");
  }
}
const parallel = await listen(mcpHandler);
const exa = await listen(mcpHandler);

process.env.TAVILY_URL = tavily.url;
process.env.FIRECRAWL_URL = firecrawl.url;
process.env.PARALLEL_MCP_URL = parallel.url;
process.env.EXA_MCP_URL = exa.url;
delete process.env.TAVILY_API_KEY;
delete process.env.FIRECRAWL_API_KEY;
delete process.env.PARALLEL_API_KEY;
delete process.env.EXA_API_KEY;

const {
  webSearch, extractResults, parseExaText, parseDdg, formatWebContext,
} = await import("../src/webSearch.js");

after(async () => {
  await Promise.all([tavily.close(), firecrawl.close(), parallel.close(), exa.close()]);
});

describe("result normalization", () => {
  it("walks nested provider JSON and dedupes URLs", () => {
    const results = extractResults({
      data: { web: [{ url: "https://a.test", title: "A", description: "desc", score: 0.8 }] },
      results: [{ url: "https://b.test/", title: "B", excerpts: ["one", "two"] }, { url: "https://b.test", title: "duplicate" }],
    }, "demo", 10);
    assert.deepEqual(results.map((r) => r.url), ["https://a.test", "https://b.test"]);
    assert.equal(results[0].score, 0.8);
    assert.match(results[1].snippet, /one two/);
  });

  it("parses Exa plain-text result blocks", () => {
    const results = parseExaText("Title: One\nURL: https://one.test\nHighlights:\nhello\n---\nTitle: Two\nURL: https://two.test\nHighlights:\nworld", 5);
    assert.deepEqual(results.map((r) => r.url), ["https://one.test", "https://two.test"]);
    assert.equal(results[0].title, "One");
    assert.match(results[0].snippet, /hello/);
  });

  it("parses DuckDuckGo links and snippets, decoding uddg redirects", () => {
    const html = `<table><tr><td><a rel="nofollow" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fexample.test%2Fpage&amp;rut=x" class="result-link">A &amp; B</a></td></tr>
      <tr><td class="result-snippet">A <b>nice</b> snippet</td></tr></table>`;
    const results = parseDdg(html, 5);
    assert.equal(results[0].url, "https://example.test/page");
    assert.equal(results[0].title, "A & B");
    assert.equal(results[0].snippet, "A nice snippet");
  });

  it("formats compact context with source URLs", () => {
    const context = formatWebContext([{ title: "T", url: "https://t.test", snippet: "s" }], "tavily");
    assert.match(context, /https:\/\/t\.test/);
    assert.match(context, /tavily/);
  });
});

describe("keyless providers and fallback", () => {
  it("uses Tavily keyless mode when no key is set", async () => {
    process.env.TAVILY_MODE = "ok";
    const result = await webSearch("swim training", { maxResults: 2 });
    assert.equal(result.provider, "tavily");
    assert.equal(result.results[0].url, "https://tavily.test/page");
  });

  it("falls back to Firecrawl when Tavily fails", async () => {
    process.env.TAVILY_MODE = "fail";
    const result = await webSearch("swim training", { maxResults: 2 });
    assert.equal(result.provider, "firecrawl");
    assert.equal(result.attempts[0].status, "error");
    assert.equal(result.results[0].source, "firecrawl");
  });

  it("retries a rate-limited provider once, then succeeds", async () => {
    process.env.TAVILY_MODE = "ratelimit";
    tavilyCalls = 0;
    const result = await webSearch("swim training", { maxResults: 2 });
    assert.equal(result.provider, "tavily");
    assert.equal(result.attempts[0].status, "rate_limited");
  });

  it("calls Parallel and Exa through their keyless MCP protocol", async () => {
    const parallelResult = await webSearch("swim training", { providerNames: ["parallel"] });
    assert.equal(parallelResult.provider, "parallel");
    assert.equal(parallelResult.results[0].url, "https://parallel.test/page");

    const exaResult = await webSearch("swim training", { providerNames: ["exa"] });
    assert.equal(exaResult.provider, "exa");
    assert.equal(exaResult.results.length, 2);
  });

  it("raises a useful error when every provider fails", async () => {
    process.env.TAVILY_MODE = "fail";
    await assert.rejects(
      () => webSearch("swim training", { providerNames: ["tavily"] }),
      /All web search providers failed/,
    );
  });
});
