// Regression: the UI's sample prompts put a sport word between the leading
// number and "days" ("5 swim days"). Both agent.js copies must read that
// number and clamp it to the supported 1..6 range.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { SPORTS as serverSports } from "../src/sports.js";
import { parsePrompt as serverParse } from "../src/agent.js";
import { SPORTS as webSports } from "../../web/src/lib/sports.js";
import { parsePrompt as webParse } from "../../web/src/lib/agent.js";

const samples = serverSports.flatMap((s) =>
  (s.samplePrompts || []).map((prompt) => ({ sport: s.id, prompt })));

describe("parsePrompt day count", () => {
  it("reads the leading number in all 33 sample prompts in both copies", () => {
    assert.equal(samples.length, 33);
    assert.equal(webSports.length, serverSports.length);
    for (const { sport, prompt } of samples) {
      const leading = Number(prompt.match(/^(\d{1,3})\b/)[1]);
      const expected = Math.min(6, Math.max(1, leading));
      assert.equal(serverParse(prompt, { sport }).daysPerWeek, expected, `server: ${prompt}`);
      assert.equal(webParse(prompt, { sport }).daysPerWeek, expected, `web: ${prompt}`);
    }
  });

  it("keeps the x-per-week form and clamps to 1..6", () => {
    const cases = [
      ["3x per week", 3], ["2 x per week", 2], ["5 swim days", 5],
      ["9 kayak days", 6], ["0 swim days", 1], ["2 technique swim days", 2],
    ];
    for (const [prompt, expected] of cases) {
      assert.equal(serverParse(prompt).daysPerWeek, expected, `server: ${prompt}`);
      assert.equal(webParse(prompt).daysPerWeek, expected, `web: ${prompt}`);
    }
  });
});
