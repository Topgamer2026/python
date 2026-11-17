// Tests for the .fit exporter (Garmin FIT swim workouts via official SDK).
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { Decoder, Stream } from "@garmin/fitsdk";
import { sessionToFitInput, sessionToFitSteps, encodeFitWorkout, fitFilename, parsePoolLength } from "../src/fitFile.js";

function decode(bytes) {
  const decoder = new Decoder(Stream.fromByteArray([...bytes]));
  assert.equal(decoder.isFIT(), true);
  assert.equal(decoder.checkIntegrity(), true);
  const { messages, errors } = decoder.read();
  assert.deepEqual(errors, []);
  return messages;
}

describe("fitFilename", () => {
  it("sanitizes to .fit", () => {
    assert.equal(fitFilename("SwimPlan Day 1: Pool Swim"), "SwimPlan_Day_1_Pool_Swim.fit");
    assert.equal(fitFilename(""), "swimplan.fit");
  });
});

describe("sessionToFitSteps", () => {
  it("expands N x Mm blocks into work + rest + repeat", () => {
    const steps = sessionToFitSteps({
      day: 1, title: "T", warmup: "100m easy", cooldown: "50m easy",
      blocks: [{ name: "Freestyle", reps: "8 × 50m", restSec: 20 }],
    });
    // warmup + work + rest + repeat + cooldown = 5
    assert.equal(steps.length, 5);
    assert.equal(steps[1].durationType, "distance");
    assert.equal(steps[1].durationValue, 5000); // 50m * 100
    assert.equal(steps[2].durationType, "time");
    assert.equal(steps[2].durationValue, 20000); // 20s * 1000
    assert.equal(steps[3].durationType, "repeatUntilStepsCmplt");
    assert.equal(steps[3].durationValue, 1);
    assert.equal(steps[3].targetValue, 8);
  });

  it("handles single-rep blocks without a repeat step", () => {
    const steps = sessionToFitSteps({
      day: 1, title: "T", warmup: "", cooldown: "",
      blocks: [{ name: "Swim", reps: "1 x 100m", restSec: 0 }],
    });
    // warmup(open) + work + cooldown(open) = 3, no repeat
    assert.equal(steps.length, 3);
    assert.ok(!steps.some((s) => s.durationType === "repeatUntilStepsCmplt"));
  });

  it("supports {{vars}} like the .workout path", () => {
    const session = {
      day: 1, title: "V", warmup: "100m easy", cooldown: "50m easy",
      blocks: [{ name: "Main", reps: "{{main}} × {{dist}}m", restSec: "{{rest}}" }],
    };
    const steps = sessionToFitSteps(session, { vars: { main: "6", dist: "25", rest: "15" } });
    assert.equal(steps[3].targetValue, 6);
    assert.equal(steps[1].durationValue, 2500);
    assert.equal(steps[2].durationValue, 15000);
    assert.throws(() => sessionToFitSteps(session, { vars: {} }), /has no value/);
  });
});

describe("encodeFitWorkout", () => {
  it("produces a valid FIT file with swimming/lapSwimming", () => {
    const session = {
      day: 1, title: "Technique Swim",
      warmup: "200m easy swim + 4 × 25m technique drill",
      cooldown: "100m relaxed swim",
      blocks: [
        { name: "Freestyle Endurance", reps: "8 × 50m", restSec: 20 },
        { name: "Kick Drill", reps: "4 × 25m", restSec: 15 },
      ],
    };
    const input = sessionToFitInput(session, {});
    const { bytes } = encodeFitWorkout(input, { timeCreated: new Date("2024-01-02T00:00:00Z"), serialNumber: 42 });
    // FIT header magic
    assert.equal(bytes[8], 0x2e); // '.'
    assert.equal(bytes[9], 0x46); // 'F'
    assert.equal(bytes[10], 0x49); // 'I'
    assert.equal(bytes[11], 0x54); // 'T'
    const messages = decode(bytes);
    assert.equal(messages.workoutMesgs[0].sport, "swimming");
    assert.equal(messages.workoutMesgs[0].subSport, "lapSwimming");
    assert.equal(messages.workoutMesgs[0].poolLength, 25);
    assert.equal(messages.workoutMesgs[0].numValidSteps, messages.workoutStepMesgs.length);
    // Spot-check first work step decodes to 50m freestyle + 20s rest + repeat x8
    const byIdx = Object.fromEntries(messages.workoutStepMesgs.map((s) => [s.messageIndex, s]));
    assert.equal(byIdx[1].durationDistance, 50);
    assert.equal(byIdx[1].targetStrokeType, "freestyle");
    assert.equal(byIdx[2].durationTime, 20);
    assert.equal(byIdx[3].repeatSteps, 8);
    // Kick drill maps to drill stroke
    assert.equal(byIdx[4].targetStrokeType, "drill");
  });

  it("respects poolLength option", () => {
    const input = sessionToFitInput(
      { day: 2, title: "Long", warmup: "100m", cooldown: "100m", blocks: [{ name: "S", reps: "4 × 50m", restSec: 10 }] },
      { poolLength: 50 }
    );
    const { bytes } = encodeFitWorkout(input);
    const messages = decode(bytes);
    assert.equal(messages.workoutMesgs[0].poolLength, 50);
    assert.match(messages.workoutMesgs[0].wktName, /Day 2/);
  });

  it("rejects empty sessions", () => {
    assert.throws(() => encodeFitWorkout({ name: "x", steps: [] }), /No workout steps/);
  });
});

describe("yards pools", () => {
  it("parses 25yd pool to 22.86m + statute", () => {
    assert.deepEqual(parsePoolLength("25yd"), { poolLength: 22.86, poolLengthUnit: "statute" });
    assert.deepEqual(parsePoolLength("25 yards"), { poolLength: 22.86, poolLengthUnit: "statute" });
    assert.deepEqual(parsePoolLength("25m"), { poolLength: 25, poolLengthUnit: "metric" });
    assert.deepEqual(parsePoolLength(50), { poolLength: 50, poolLengthUnit: "metric" });
  });

  it("encodes yards intervals as meters and keeps yards pool", () => {
    const input = sessionToFitInput(
      { day: 1, title: "Yards", warmup: "100yd easy", cooldown: "50yd easy", blocks: [{ name: "Freestyle", reps: "8 × 50yd", restSec: 20 }] },
      { poolLength: "25yd" }
    );
    const { bytes } = encodeFitWorkout(input);
    const messages = decode(bytes);
    assert.equal(messages.workoutMesgs[0].poolLength, 22.86);
    assert.equal(messages.workoutMesgs[0].poolLengthUnit, "statute");
    const byIdx = Object.fromEntries(messages.workoutStepMesgs.map((s) => [s.messageIndex, s]));
    assert.equal(byIdx[1].durationDistance, 45.72); // 50yd in meters
    assert.equal(byIdx[0].durationDistance, 91.44); // 100yd warm-up
  });
});
