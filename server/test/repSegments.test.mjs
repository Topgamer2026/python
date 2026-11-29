// Regression coverage for multi-segment (triathlon brick) reps and count-only
// sets in both file encoders. Golden swim/run byte tests live in the main test
// files and must keep passing unchanged.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { Decoder, Stream } from "@garmin/fitsdk";
import {
  parseIntervalGoal, parseRepSegments, sessionToFileInput,
} from "../src/workoutFile.js";
import { sessionToFitSteps, sessionToFitInput, encodeFitWorkout } from "../src/fitFile.js";

function fitSession(reps, restSec = 0) {
  return {
    day: 1, title: "Brick", sport: "triathlon", warmup: "", cooldown: "",
    blocks: [{ name: "Brick: Bike → Run", reps, restSec }],
  };
}

describe("parseRepSegments", () => {
  it("splits time legs joined by + or an arrow", () => {
    assert.deepEqual(parseRepSegments("25 min bike + 15 min run"), {
      iterations: 1,
      goals: [{ kind: "time", seconds: 1500 }, { kind: "time", seconds: 900 }],
    });
    assert.deepEqual(parseRepSegments("10 min swim → 20 min bike"), {
      iterations: 1,
      goals: [{ kind: "time", seconds: 600 }, { kind: "time", seconds: 1200 }],
    });
  });

  it("keeps an N x prefix as the repeat count and mixes time/distance legs", () => {
    assert.deepEqual(parseRepSegments("3 × 5min bike + 2min run"), {
      iterations: 3,
      goals: [{ kind: "time", seconds: 300 }, { kind: "time", seconds: 120 }],
    });
    assert.deepEqual(parseRepSegments("400m swim + 10 min bike + 3 min run"), {
      iterations: 1,
      goals: [
        { kind: "distance", meters: 400 },
        { kind: "time", seconds: 600 },
        { kind: "time", seconds: 180 },
      ],
    });
  });

  it("leaves single-segment reps alone", () => {
    for (const reps of ["8 × 50m", "1 x 100m", "3 × 10", "30 min easy", "40s on / 20s off"]) {
      assert.equal(parseRepSegments(reps), null, reps);
    }
  });
});

describe("count-only interval reps", () => {
  it("parses bare numeric reps as a count goal", () => {
    assert.deepEqual(parseIntervalGoal("3 × 10"), { iterations: 3, kind: "count" });
    assert.deepEqual(parseIntervalGoal("2 × 12"), { iterations: 2, kind: "count" });
  });

  it("emits a repeated open step with no time/distance goal in .workout", () => {
    const input = sessionToFileInput({ blocks: [{ name: "Goblet Squat", reps: "3 × 10", restSec: 90 }] });
    assert.equal(input.blocks[0].repeat, 3);
    assert.deepEqual(input.blocks[0].steps[0], {
      purpose: "work", goal: { kind: "open" }, displayName: "Goblet Squat",
    });
    assert.equal(input.blocks[0].steps[1].goal.seconds, 90);
  });

  it("emits a repeated open workout_step in FIT", () => {
    const steps = sessionToFitSteps({
      day: 1, title: "T", warmup: "", cooldown: "",
      blocks: [{ name: "Step-Ups", reps: "3 × 12", restSec: 60 }],
    });
    assert.equal(steps.length, 5); // warmup + open + rest + repeat + cooldown
    assert.equal(steps[1].durationType, "open");
    assert.equal(steps[2].durationType, "time");
    assert.equal(steps[3].durationType, "repeatUntilStepsCmplt");
    assert.equal(steps[3].durationValue, 1); // repeats back to the open work step
    assert.equal(steps[3].targetValue, 3);
  });
});

describe("multi-segment bricks in exported files", () => {
  it("writes every leg as a work step before rest in .workout", () => {
    const input = sessionToFileInput(fitSession("25 min bike + 15 min run", 30));
    const block = input.blocks[0];
    assert.equal(block.repeat, 1);
    assert.equal(block.steps.length, 3);
    assert.deepEqual(block.steps.map((s) => s.goal), [
      { kind: "time", seconds: 1500 },
      { kind: "time", seconds: 900 },
      { kind: "time", seconds: 30 },
    ]);
    assert.equal(block.steps[2].purpose, "recovery");
  });

  it("repeats all legs together when a count prefix is present", () => {
    const input = sessionToFileInput(fitSession("3 × 5min bike + 2min run", 120));
    assert.equal(input.blocks[0].repeat, 3);
    assert.deepEqual(input.blocks[0].steps.map((s) => s.goal), [
      { kind: "time", seconds: 300 },
      { kind: "time", seconds: 120 },
      { kind: "time", seconds: 120 },
    ]);
  });

  it("writes each leg as its own FIT workout_step and repeats back to the first", () => {
    const steps = sessionToFitSteps(fitSession("3 × 5min bike + 2min run", 120));
    assert.equal(steps.length, 6); // warmup + 2 legs + rest + repeat + cooldown
    assert.equal(steps[1].durationType, "time");
    assert.equal(steps[1].durationValue, 300000);
    assert.equal(steps[2].durationType, "time");
    assert.equal(steps[2].durationValue, 120000);
    assert.equal(steps[3].durationType, "time"); // rest
    assert.equal(steps[4].durationType, "repeatUntilStepsCmplt");
    assert.equal(steps[4].durationValue, 1); // back to the first leg
    assert.equal(steps[4].targetValue, 3);
  });

  it("encodes a mixed distance/time brick as a valid FIT file", () => {
    const input = sessionToFitInput(fitSession("400m swim + 10 min bike + 3 min run"));
    const { bytes } = encodeFitWorkout(input);
    const decoder = new Decoder(Stream.fromByteArray([...bytes]));
    assert.equal(decoder.isFIT(), true);
    assert.equal(decoder.checkIntegrity(), true);
    const { messages, errors } = decoder.read();
    assert.deepEqual(errors, []);
    assert.equal(messages.workoutMesgs[0].sport, "multisport");
    assert.equal(messages.workoutMesgs[0].numValidSteps, messages.workoutStepMesgs.length);
    const byIdx = Object.fromEntries(messages.workoutStepMesgs.map((s) => [s.messageIndex, s]));
    assert.equal(byIdx[1].durationDistance, 400);
    assert.equal(byIdx[2].durationTime, 600);
    assert.equal(byIdx[3].durationTime, 180);
  });

  it("keeps single-segment exports byte-for-byte compatible in structure", () => {
    const single = sessionToFileInput({ blocks: [{ name: "Freestyle", reps: "8 × 50m", restSec: 20 }] });
    assert.equal(single.blocks[0].repeat, 8);
    assert.equal(single.blocks[0].steps.length, 2);
    assert.deepEqual(single.blocks[0].steps[0].goal, { kind: "distance", meters: 50 });
    assert.deepEqual(single.blocks[0].steps[1].goal, { kind: "time", seconds: 20 });
    const steps = sessionToFitSteps({
      day: 1, title: "T", warmup: "", cooldown: "",
      blocks: [{ name: "Freestyle", reps: "8 × 50m", restSec: 20 }],
    });
    assert.equal(steps.length, 5); // warmup + work + rest + repeat + cooldown
    assert.equal(steps[3].durationValue, 1);
    assert.equal(steps[3].targetValue, 8);
  });
});
