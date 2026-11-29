// Tests for the streamed AI path: SSE decoding, live progress events and the
// local-planner fallback. The mock gateway speaks the OpenAI-compatible SSE
// dialect used by the Kilo Gateway, so no API key or network is needed.
import { after, describe, it } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";

const plan = {
  profile: { level: "intermediate", daysPerWeek: 2, minutes: 45 },
  sessions: [{
    title: "Technique Swim",
    estimatedMin: 45,
    estimatedKcal: 260,
    warmup: "200m easy swim",
    cooldown: "100m relaxed swim",
    blocks: [{ name: "8 × 50m freestyle", sets: 8, reps: "50m", restSec: 20, note: "Smooth tempo" }],
  }],
};

const server = createServer(async (req, res) => {
  let body = "";
  for await (const chunk of req) body += chunk;
  const request = JSON.parse(body);
  server.lastRequest = request;
  if (server.failCount > 0) {
    server.failCount--;
    res.writeHead(503, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ error: "gateway offline" }));
  } else if (request.stream) {
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    const text = JSON.stringify(plan);
    // Deliberately split one JSON reply into many tiny chunks.
    for (let i = 0; i < text.length; i += 7) {
      res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: text.slice(i, i + 7) } }] })}\n\n`);
    }
    res.write(": keepalive\n\n");
    res.write("data: garbage-not-json\n\n");
    res.write("data: [DONE]\n\n");
    res.end();
  } else {
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify(plan) } }] }));
  }
});
server.listen(0, "127.0.0.1");
await once(server, "listening");

process.env.KILO_GATEWAY_URL = `http://127.0.0.1:${server.address().port}/chat/completions`;
process.env.KILO_TIMEOUT_MS = "3000";
const { parseSseDeltas, extractTitles, streamWorkoutWithAI, generateWorkoutWithAI } = await import("../src/agent.js");

function sseBody(frames) {
  const chunks = frames.map((frame) => new TextEncoder().encode(frame));
  let sent = false;
  return {
    getReader() {
      let i = 0;
      return {
        async read() {
          if (sent || i >= chunks.length) return { done: true };
          const value = chunks[i++];
          if (i === chunks.length) sent = true;
          return { done: false, value };
        },
        releaseLock() {},
      };
    },
  };
}

describe("SSE decoding", () => {
  it("assembles content across chunk boundaries, frames and [DONE]", async () => {
    const frame = (content, ending = "\n\n") =>
      `data: ${JSON.stringify({ choices: [{ delta: { content } }] })}${ending}`;
    const frames = [
      frame('{"sess', "\n"),
      "\n",
      frame('ions":[', "\r\n\r\n"),
      ": ping\n\n",
      "data: not-json\n\n",
      frame("1]}"),
      "data: [DONE]\n\n",
    ];
    const seen = [];
    const text = await parseSseDeltas(sseBody(frames), (delta) => seen.push(delta));
    assert.equal(text, '{"sessions":[1]}');
    assert.deepEqual(seen, ['{"sess', 'ions":[', '1]}']);
  });

  it("surfaces gateway error payloads", async () => {
    const frames = ['data: {"error":{"message":"rate limited"}}\n\n'];
    await assert.rejects(() => parseSseDeltas(sseBody(frames)), /rate limited/);
  });

  it("extracts session titles from a partial JSON draft", () => {
    assert.deepEqual(extractTitles('{"sessions":[{"title":"Technique Swim"},{"title":"Technique Swim"}'), ["Technique Swim"]);
  });
});

describe("streaming generation", () => {
  it("streams progress and returns a normalized workout", async () => {
    const events = [];
    const { workout, source } = await streamWorkoutWithAI({
      prompt: "2 swim days, 45 minutes, intermediate",
      onProgress: (event) => events.push(event),
    });
    assert.equal(source, "kilo-free");
    assert.equal(workout.sessions[0].title, "Technique Swim");
    assert.equal(workout.sessions[0].blocks[0].name, "8 × 50m freestyle");
    assert.equal(workout.source, "kilo-free");

    assert.equal(server.lastRequest.stream, true);
    const deltas = events.filter((e) => e.type === "delta");
    assert.ok(deltas.length > 1, "expected multiple streamed deltas");
    assert.ok(deltas.every((d, i) => i === 0 || d.chars > deltas[i - 1].chars), "chars should grow");
    assert.deepEqual(events[0], { type: "status", message: "Connecting to the AI planner…" });
    assert.ok(deltas.some((d) => d.titles.includes("Technique Swim")));
  });

  it("throws after retries when the gateway is down (route falls back locally)", async () => {
    server.failCount = 2; // both attempts fail, so the caller must fall back
    const events = [];
    await assert.rejects(
      () => streamWorkoutWithAI({ prompt: "3 swim days", onProgress: (e) => events.push(e) }),
      /HTTP 503/,
    );
    const retry = events.find((e) => e.type === "status" && e.message.startsWith("Retrying"));
    assert.ok(retry, "expected a retry status event");
    assert.match(retry.message, /HTTP 503/, "retry status should report the real error");
    assert.doesNotMatch(retry.message, /invalid JSON/, "HTTP failure is not a JSON error");
  });

  it("does not retry once the client aborts", async () => {
    const controller = new AbortController();
    controller.abort();
    const before = server.lastRequest;
    await assert.rejects(() => streamWorkoutWithAI({ prompt: "3 swim days", signal: controller.signal }));
    assert.equal(server.lastRequest, before, "no gateway request after abort");
  });

  it("keeps the classic non-streaming path working", async () => {
    const workout = await generateWorkoutWithAI({ prompt: "2 swim days, 45 minutes" });
    assert.equal(server.lastRequest.stream, undefined);
    assert.equal(workout.sessions[0].title, "Technique Swim");
  });
});

after(() => {
  server.closeAllConnections?.();
  server.close();
});
