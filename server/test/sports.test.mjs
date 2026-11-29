// Tests for multi-sport selection, prompt/sport validation and the
// sport-specific deterministic planner. No network or API keys needed.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  SPORTS, detectSport, validatePromptForSport, suggestedPrompts,
} from "../src/sports.js";
import { generateWorkout } from "../src/agent.js";
import { sessionToFileInput } from "../src/workoutFile.js";
import { sessionToFitInput } from "../src/fitFile.js";

describe("sports catalog", () => {
  it("ships every sport with a complete definition", () => {
    const ids = SPORTS.map((s) => s.id);
    assert.deepEqual(ids, [
      "swimming", "running", "cycling", "rowing", "strength",
      "walking", "yoga", "hiit", "pilates", "triathlon", "kayaking",
    ]);
    for (const sport of SPORTS) {
      assert.ok(sport.icon && sport.label && sport.tagline);
      assert.ok(sport.hk?.hkActivityType && Number.isInteger(sport.hk?.hkActivityValue));
      assert.ok(sport.fit?.sport && sport.fit?.subSport, `${sport.id} needs FIT sport mapping`);
      assert.ok(sport.activity, `${sport.id} needs Apple workout activity`);
      assert.ok(sport.keywords.length >= 8, `${sport.id} needs keywords`);
      for (let d = 1; d <= 6; d++) {
        assert.ok(sport.splits[d]?.length >= 1, `${sport.id} missing ${d}-day split`);
        assert.ok(sport.splits[d].length <= d, `${sport.id} ${d}-day split is too long`);
      }
      assert.ok(sport.warmup && sport.cooldown);
      // Swimming uses the calibrated swim exercise DB instead of its own list.
      if (sport.id !== "swimming") assert.ok(sport.blocks.length >= 6, `${sport.id} needs an interval library`);
      for (const block of sport.blocks) {
        assert.ok(block.reps.beginner && block.reps.intermediate && block.reps.advanced);
        assert.ok(block.name && block.focus && typeof block.met === "number");
      }
    }
  });

  it("detects the sport named in a prompt", () => {
    assert.equal(detectSport("3 swim days, freestyle endurance"), "swimming");
    assert.equal(detectSport("2 run days, 400m repeats"), "running");
    assert.equal(detectSport("cycling zone 2 ride"), "cycling");
    assert.equal(detectSport("row 500m repeats on the erg"), "rowing");
    assert.equal(detectSport("gym dumbbell strength split"), "strength");
    assert.equal(detectSport("brisk walking and day hikes"), "walking");
    assert.equal(detectSport("yoga mobility and breathwork"), "yoga");
    assert.equal(detectSport("hiit tabata conditioning"), "hiit");
    assert.equal(detectSport("3 pilates days, matwork core control"), "pilates");
    assert.equal(detectSport("triathlon brick workout, swim bike run"), "triathlon");
    assert.equal(detectSport("kayaking whitewater paddle intervals"), "kayaking");
    assert.equal(detectSport("30 minutes, three times a week"), null);
  });
});

describe("prompt ↔ sport validation", () => {
  it("accepts a prompt that matches the selected sport", () => {
    const result = validatePromptForSport("3 run days, endurance, 45 min", "running");
    assert.equal(result.ok, true);
  });

  it("accepts a generic prompt for any sport", () => {
    for (const sport of SPORTS) {
      assert.equal(validatePromptForSport("3 days, 30 minutes, beginner", sport.id).ok, true);
    }
  });

  it("accepts a multi-sport prompt when the selected sport is one of them", () => {
    assert.equal(validatePromptForSport("swim and run training", "running").ok, true);
  });

  it("rejects a mismatched prompt with a switch plus rewritten choices", () => {
    const result = validatePromptForSport("3 swim days, freestyle endurance, 30 min", "running");
    assert.equal(result.ok, false);
    assert.equal(result.detectedSport, "swimming");
    assert.match(result.reason, /swimming/);
    assert.match(result.reason, /Running/);
    assert.equal(result.choices.length, 3);
    assert.deepEqual(result.choices[0], {
      type: "switch", sportId: "swimming",
      label: "Switch to Swimming and build it",
      prompt: "3 swim days, freestyle endurance, 30 min",
    });
    for (const choice of result.choices.slice(1)) {
      assert.equal(choice.type, "prompt");
      assert.match(choice.prompt, /running/i);
      assert.equal(validatePromptForSport(choice.prompt, "running").ok, true);
    }
  });

  it("does not mistake an interval count for days per week", () => {
    assert.deepEqual(suggestedPrompts("running", "8 x 50m freestyle"), [
      "3 running days, endurance focus, 30 min",
      "3 running days, interval focus, 30 min",
    ]);
  });
});

describe("sport-specific plan generation", () => {
  for (const sport of SPORTS) {
    it(`builds a real ${sport.id} plan`, () => {
      const workout = generateWorkout({
        prompt: `3 ${sport.label.toLowerCase()} days, endurance, 30 min`,
        profile: { sport: sport.id, daysPerWeek: 3, minutesPerSession: 30, level: "intermediate" },
      });
      assert.equal(workout.sport, sport.id);
      assert.equal(workout.sessions.length, 3);
      for (const session of workout.sessions) {
        assert.equal(session.sport, sport.id);
        assert.equal(session.hkActivityType, sport.hk.hkActivityType);
        assert.equal(session.hkActivityValue, sport.hk.hkActivityValue);
        assert.equal(session.watchIcon, sport.hk.watchIcon);
        assert.equal(session.warmup, sport.warmup);
        assert.equal(session.cooldown, sport.cooldown);
        assert.ok(session.blocks.length >= 3);
        for (const block of session.blocks) {
          assert.ok(block.name && block.reps);
          assert.ok(block.sets >= 1);
          assert.ok(block.restSec >= 0);
        }
      }
    });
  }

  it("uses different session titles and intervals for each sport", () => {
    const titles = SPORTS.map((s) => generateWorkout({
      prompt: `3 ${s.id} days`, profile: { sport: s.id, daysPerWeek: 3 },
    }).sessions[0].title);
    assert.equal(new Set(titles).size, SPORTS.length);
  });

  it("exports the right Apple workout activity and Garmin FIT sport", () => {
    for (const sport of SPORTS) {
      const session = generateWorkout({
        prompt: `2 ${sport.id} days`, profile: { sport: sport.id, daysPerWeek: 2 },
      }).sessions[0];
      assert.equal(sessionToFileInput(session).activity, sport.activity);
      const fit = sessionToFitInput(session);
      assert.equal(fit.sport, sport.fit.sport);
      assert.equal(fit.subSport, sport.fit.subSport);
    }
  });

  it("keeps legacy swimming plans on the swimming export path", () => {
    const session = generateWorkout({ prompt: "2 swim days", profile: { daysPerWeek: 2 } }).sessions[0];
    assert.equal(session.sport, "swimming");
    assert.equal(sessionToFileInput(session).activity, "swimming");
    assert.equal(sessionToFitInput(session).subSport, "lapSwimming");
  });
});
