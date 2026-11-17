// Golden tests for the .workout encoder.
// The swim/run fixtures are real files captured from the reference app
// (fixtures/workout-captures/CALIBRATION.md). Field 9 (random plan UUID) is
// masked out before comparing — everything else must match byte-for-byte.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  encodeWorkoutFile, sessionToFileInput,
  parseIntervalReps, parseSeconds, parseMeters, workoutFilename,
  extractVariables, resolveVariables,
} from "../src/workoutFile.js";

const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "fixtures", "workout-captures");

// Zero out field 9 (tag 0x4A + varint len + N bytes) so random UUIDs compare equal.
function maskPlanId(buf) {
  const out = Buffer.from(buf);
  if (out[0] !== 0x4a) throw new Error("expected field 9 first");
  let pos = 1, len = 0, shift = 0;
  while (true) {
    const b = out[pos++];
    len |= (b & 0x7f) << shift;
    if (!(b & 0x80)) break;
    shift += 7;
  }
  out.fill(0, 0, pos + len);
  return out;
}

describe("parsing", () => {
  it("parses N x Mm interval reps", () => {
    assert.deepEqual(parseIntervalReps("8 × 50m"), { iterations: 8, meters: 50 });
    assert.deepEqual(parseIntervalReps("4 x 100m"), { iterations: 4, meters: 100 });
    assert.deepEqual(parseIntervalReps("6 × 12.5m"), { iterations: 6, meters: 12.5 });
    assert.equal(parseIntervalReps("40s on / 20s off"), null);
    assert.equal(parseIntervalReps("freestyle"), null);
  });
  it("parses time and distance tokens", () => {
    assert.equal(parseSeconds("20s"), 20);
    assert.equal(parseSeconds("rest 90 seconds"), 90);
    assert.equal(parseSeconds("5min"), 300);
    assert.equal(parseMeters("200m easy swim"), 200);
    assert.equal(parseMeters("4 × 25m drill"), 25);
  });
});

describe("download filenames", () => {
  it("creates a random .workout filename for each exported session", () => {
    const first = workoutFilename("Technique Swim");
    const second = workoutFilename("Technique Swim");
    assert.match(first, /^swim-[A-F0-9]{10}\.workout$/);
    assert.match(second, /^swim-[A-F0-9]{10}\.workout$/);
    assert.notEqual(first, second);
  });
});

describe("golden: captured swim file", () => {
  // Exact logical content of fixtures/workout-captures/swim-8x50m.workout
  // (see .preview.txt; AI split 8×50 into blocks of 7 + 1).
  const swimInput = {
    name: "Beginner 700m Pool Swim",
    activity: "swimming",
    location: "indoor",
    warmup: { goal: { kind: "distance", meters: 200 }, displayName: "Easy Freestyle" },
    blocks: [
      {
        repeat: 7,
        steps: [
          { purpose: "work", goal: { kind: "distance", meters: 50 }, displayName: "Freestyle" },
          { purpose: "recovery", goal: { kind: "time", seconds: 20 }, displayName: "Rest" },
        ],
      },
      {
        repeat: 1,
        steps: [{ purpose: "work", goal: { kind: "distance", meters: 50 }, displayName: "Freestyle" }],
      },
    ],
    cooldown: { goal: { kind: "distance", meters: 100 }, displayName: "Easy Freestyle" },
  };

  it("regenerates byte-identical output (modulo plan UUID)", () => {
    const expected = fs.readFileSync(path.join(dir, "swim-8x50m.workout"));
    const { bytes } = encodeWorkoutFile(swimInput, "00000000-0000-0000-0000-000000000000");
    assert.deepEqual(maskPlanId(bytes), maskPlanId(expected));
  });
});

describe("golden: captured run file", () => {
  // Exact logical content of fixtures/workout-captures/run-4x400m.workout.
  const runInput = {
    name: "400m Fast Intervals",
    activity: "running",
    location: "outdoor",
    warmup: { goal: { kind: "time", seconds: 300 }, displayName: "Easy Warm Up" },
    blocks: [
      {
        repeat: 4,
        steps: [
          { purpose: "work", goal: { kind: "distance", meters: 400 }, displayName: "400m Fast" },
          { purpose: "recovery", goal: { kind: "time", seconds: 90 }, displayName: "Walk Recovery" },
        ],
      },
    ],
    cooldown: { goal: { kind: "time", seconds: 300 }, displayName: "Easy Cool Down" },
  };

  it("regenerates byte-identical output (modulo plan UUID)", () => {
    const expected = fs.readFileSync(path.join(dir, "run-4x400m.workout"));
    const { bytes } = encodeWorkoutFile(runInput, "00000000-0000-0000-0000-000000000000");
    assert.deepEqual(maskPlanId(bytes), maskPlanId(expected));
  });
});

describe("variable slots", () => {
  it("detects, resolves, and requires values", () => {
    assert.deepEqual(
      extractVariables(["{{main}} × {{dist}}m", "rest {{rest}}s", "plain"]),
      ["main", "dist", "rest"]
    );
    assert.equal(resolveVariables("{{main}} × {{dist}}m", { main: 8, dist: 50 }), "8 × 50m");
    assert.throws(() => resolveVariables("{{x}}m", {}), /{{x}} has no value/);
  });
  it("encodes a session through variables", () => {
    const session = {
      day: 1, title: "Var Swim", warmup: "100m easy", cooldown: "50m easy",
      blocks: [{ name: "Main", reps: "{{main}} × {{dist}}m", restSec: "{{rest}}" }],
    };
    const input = sessionToFileInput(session, { vars: { main: "6", dist: "25", rest: "15" } });
    assert.equal(input.blocks[0].repeat, 6);
    assert.equal(input.blocks[0].steps[0].goal.meters, 25);
    assert.equal(input.blocks[0].steps[1].goal.seconds, 15);
    assert.throws(() => sessionToFileInput(session, { vars: {} }), /has no value/);
  });
});

describe("session mapping", () => {
  it("maps a SwimPlan session to a swimmable file", () => {
    const session = {
      day: 1, title: "Technique Swim",
      warmup: "200m easy swim + 4 × 25m technique drill",
      cooldown: "100m relaxed swim + easy breathing",
      blocks: [
        { name: "Freestyle Endurance", reps: "8 × 50m", restSec: 20 },
        { name: "Kick Drill", reps: "4 × 25m", restSec: 15 },
      ],
    };
    const input = sessionToFileInput(session);
    assert.equal(input.activity, "swimming");
    assert.equal(input.location, "indoor");
    assert.equal(input.blocks.length, 2);
    assert.equal(input.blocks[0].repeat, 8);
    assert.equal(input.blocks[0].steps[0].goal.meters, 50);
    assert.equal(input.blocks[0].steps[1].goal.seconds, 20);
    assert.equal(input.warmup.goal.meters, 200);
    const { bytes } = encodeWorkoutFile(input);
    // spot-check envelope: field 9 UUID, body activity swimming(46)/indoor(2), metadata tail
    assert.equal(bytes[0], 0x4a);
    assert.ok(bytes.includes(Buffer.from("SwimPlan Day 1: Technique Swim")));
    assert.equal(bytes[bytes.length - 1], 5); // field 1002 = 5
    assert.deepEqual([...bytes.slice(-3)], [208, 62, 5]); // tag(1002,varint) + 5
  });
});
