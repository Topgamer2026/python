// Regressions shared by the server and browser planner copies: calorie math,
// canonical HealthKit raw values, explicit sport labels, settings overrides and
// affirmative "not just X but also Y" contrasts.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  SPORTS as serverSports, getSport as serverGetSport,
  detectSport as serverDetect, validatePromptForSport as serverValidate,
} from "../src/sports.js";
import { parsePrompt as serverParse, generateWorkout as serverGenerate } from "../src/agent.js";
import {
  SPORTS as webSports, getSport as webGetSport,
  detectSport as webDetect, validatePromptForSport as webValidate,
} from "../../web/src/lib/sports.js";
import { parsePrompt as webParse, generateWorkout as webGenerate } from "../../web/src/lib/agent.js";

describe("energy estimate uses average MET × minutes × weight/60", () => {
  for (const [name, generate] of [["server copy", serverGenerate], ["web copy", webGenerate]]) {
    it(name, () => {
      const session = generate({
        prompt: "30 min swim at intermediate",
        profile: { level: "intermediate" },
        user: { weightKg: 75 },
      }).sessions[0];
      const averageMet = session.blocks.reduce((sum, b) => sum + b.met, 0) / session.blocks.length;
      assert.equal(session.estimatedKcal, Math.round(averageMet * session.estimatedMin * 1.25));
      assert.ok(session.estimatedKcal >= 200 && session.estimatedKcal <= 350,
        `30 min swim should be ~260 kcal, got ${session.estimatedKcal}`);
    });
  }
});

describe("canonical HealthKit raw values", () => {
  const expected = { walking: 52, yoga: 57, hiit: 63, kayaking: 31, pilates: 59, triathlon: 82 };
  it("both catalogs agree with Apple/ACTIVITY values", () => {
    for (const [id, value] of Object.entries(expected)) {
      assert.equal(serverGetSport(id).hk.hkActivityValue, value, `server ${id}`);
      assert.equal(webGetSport(id).hk.hkActivityValue, value, `web ${id}`);
    }
    assert.equal(serverSports.length, webSports.length);
  });
});

describe("an explicit sport label dominates shared keywords", () => {
  const prompt = "3 hiit days, plank core, 20 min";
  it("both copies detect and validate HIIT", () => {
    assert.equal(serverDetect(prompt), "hiit");
    assert.equal(webDetect(prompt), "hiit");
    assert.equal(serverValidate(prompt, "hiit").ok, true);
    assert.equal(webValidate(prompt, "hiit").ok, true);
  });
});

describe("explicit settings override numbers found in the prompt", () => {
  const prompt = "6 hiit days, tabata, 30 min";
  it("both copies honor daysPerWeek and minutesPerSession", () => {
    for (const parse of [serverParse, webParse]) {
      const parsed = parse(prompt, { daysPerWeek: 2, minutesPerSession: 45 });
      assert.equal(parsed.daysPerWeek, 2);
      assert.equal(parsed.minutes, 45);
      // Prompt numbers still fill in when no override is supplied.
      assert.equal(parse(prompt).daysPerWeek, 6);
      assert.equal(parse(prompt).minutes, 30);
      // Overrides are clamped to the supported range.
      const clamped = parse(prompt, { daysPerWeek: 99, minutesPerSession: 5 });
      assert.equal(clamped.daysPerWeek, 6);
      assert.equal(clamped.minutes, 10);
    }
  });
});

describe("negation spares affirmative sport contrasts", () => {
  const prompt = "not just swimming but also running";
  it("both copies keep both sports valid", () => {
    for (const validate of [serverValidate, webValidate]) {
      assert.equal(validate(prompt, "swimming").ok, true);
      assert.equal(validate(prompt, "running").ok, true);
      // A real exclusion still rules the sport out.
      assert.equal(validate("no running, just swim", "running").ok, false);
    }
  });
});
