// Integration check: a gateway reply that appends visual directives after the
// strict JSON plan must still normalize, and the directives must survive as
// structured visuals for the chat UI.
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
const reply = `${JSON.stringify(plan)}\n<image-generate prompt="a swimmer at dawn">\n<svg viewBox="0 0 10 10"><circle cx="5" cy="5" r="3" fill="blue"/></svg>`;

const gateway = createServer(async (req, res) => {
  let body = "";
  for await (const chunk of req) body += chunk;
  const request = JSON.parse(body);
  if (request.stream) {
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    for (let i = 0; i < reply.length; i += 11) {
      res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: reply.slice(i, i + 11) } }] })}\n\n`);
    }
    res.write("data: [DONE]\n\n");
  } else {
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ choices: [{ message: { content: reply } }] }));
  }
  res.end();
});
gateway.listen(0, "127.0.0.1");
await once(gateway, "listening");

process.env.KILO_GATEWAY_URL = `http://127.0.0.1:${gateway.address().port}/chat/completions`;
const { streamWorkoutWithAI, generateWorkoutWithAI } = await import("../src/agent.js");

describe("visual directives from the AI gateway", () => {
  it("returns a clean plan and both visuals from a streamed reply", async () => {
    const result = await streamWorkoutWithAI({ prompt: "2 swim days, 45 minutes" });
    assert.equal(result.workout.sessions[0].title, "Technique Swim");
    assert.deepEqual(result.visuals.map(v => v.type), ["image", "svg"]);
    assert.match(result.visuals[0].url, /image\.pollinations\.ai\/prompt\/a%20swimmer%20at%20dawn/);
    assert.match(result.visuals[1].svg, /^<svg /);
  });

  it("does the same on the non-streaming path", async () => {
    const generated = await generateWorkoutWithAI({ prompt: "2 swim days" });
    assert.equal(generated.sessions[0].title, "Technique Swim");
    assert.equal(generated.visuals.length, 2);
  });
});

after(() => {
  gateway.closeAllConnections?.();
  gateway.close();
});
