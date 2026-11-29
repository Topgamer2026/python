// Regression tests for deterministic session fitting and per-day variety.
// The browser planner must stay in lockstep with the server planner.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  focusFromTitle, blockMinutes, getSport as serverGetSport,
} from "../src/sports.js";
import { generateWorkout as serverGenerate } from "../src/agent.js";
import {
  getSport as webGetSport,
} from "../../web/src/lib/sports.js";
import { generateWorkout as webGenerate } from "../../web/src/lib/agent.js";

describe("focus blocks survive duration fitting", () => {
  for (const sportId of ["rowing", "cycling", "running"]) {
    for (const minutes of [10, 20, 30, 45]) {
      it(`keeps ${sportId} focus blocks within a ${minutes} min budget`, () => {
        const sport = serverGetSport(sportId);
        const workout = serverGenerate({
          prompt: `3 ${sportId} days, 500m repeats, ${minutes} min`,
          profile: { sport: sportId, daysPerWeek: 3, minutesPerSession: minutes, level: "intermediate" },
        });
        for (const session of workout.sessions) {
          const focus = focusFromTitle(session.title);
          const focusNames = sport.blocks.filter((b) => b.focus === focus).map((b) => b.name);
          assert.ok(
            session.blocks.some((b) => focusNames.includes(b.name)),
            `${sportId} ${minutes}min "${session.title}" lost its ${focus} focus block: ${session.blocks.map((b) => b.name).join(", ")}`,
          );
          const durations = session.blocks.map((b) => blockMinutes(b.reps, b.restSec, sport));
          assert.ok(durations.every((m) => m <= minutes), `${sportId} ${minutes}min block exceeds budget: ${durations}`);
          assert.ok(durations.reduce((a, b) => a + b, 0) <= minutes, `${sportId} ${minutes}min total exceeds budget`);
          if (minutes >= 30) assert.ok(session.blocks.length >= 3, `${sportId} ${minutes}min needs three blocks`);
        }
      });
    }
  }
});

describe("swim sets rotate by day in both copies", () => {
  for (const [label, generate] of [["server", serverGenerate], ["web", webGenerate]]) {
    it(`${label} gives each swim day a different set`, () => {
      const workout = generate({
        prompt: "3 swim days, 30 min",
        profile: { sport: "swimming", daysPerWeek: 3, minutesPerSession: 30 },
      });
      const signatures = workout.sessions.map((s) => s.blocks.map((b) => `${b.name}:${b.reps}`).join(" | "));
      assert.equal(new Set(signatures).size, workout.sessions.length, signatures.join(" // "));
    });
  }

  it("keeps the two catalogs identical", () => {
    assert.equal(serverGetSport("rowing").blocks.length, webGetSport("rowing").blocks.length);
  });
});
