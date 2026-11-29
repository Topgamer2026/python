// .workout file encoder — Apple Watch custom workouts, no Apple hardware needed.
//
// Wire format: reverse-engineered protobuf serialization of a WorkoutKit
// WorkoutPlan. Schema documented and byte-verified by
// matjic/ios-workout-generator (Apache-2.0 — see LICENSES note in README;
// encoder logic below is our own dependency-free port of the documented
// schema, calibrated against real captured files in fixtures/workout-captures/
//-CALIBRATION.md).
//
// Workflow inspiration: the download-and-import flow (generate on computer,
// download .workout, AirDrop to iPhone, tap, Fitness → Add, appears in the
// Watch Workout app) follows Workflow, an app powered by Code Canvas Complete:
// https://code-canvas-complete-production.up.railway.app
//
// Calibrated deviations from the published RE (see CALIBRATION.md):
// - Distance goals encode as Goal{ type=3, field4=Measure{unit=1, meters} }
//   (observed for BOTH run 400 m and swim 50/100/200 m), NOT type=2/unit=5.
// - Time goals: Goal{ type=1, field2=Measure{unit, amount} }, unit 1=seconds,
//   2=minutes (both observed on the wire).
// - Open goals: Goal field absent. Display names: Step field 3.
// - Envelope: field 9 = uppercase UUID, field 11 = body, 1000=1, 1002=5.
//
// EXPERIMENTAL: the byte format is undocumented and Apple may change it in any
// OS update. Golden fixtures + byte tests guard against silent drift.

import { Buffer } from "./buffer.js";

// Browser shim: the Web Crypto API provides UUID generation.
const randomUUID = () => crypto.randomUUID();

export const ACTIVITY = {
  swimming: 46, running: 37, walking: 52, cycling: 13, hiking: 24,
  rowing: 35, elliptical: 16, stairClimbing: 44, yoga: 57, coreTraining: 59,
  highIntensityIntervalTraining: 63, functionalStrengthTraining: 20,
  crossTraining: 11,
};
export const LOCATION = { unknown: 1, indoor: 2, outdoor: 3 };
const PURPOSE = { work: 1, recovery: 2 };
const GOAL_TIME = 1, GOAL_DISTANCE = 3; // calibrated (see header)
const UNIT_SECONDS = 1, UNIT_MINUTES = 2, UNIT_METERS = 1; // calibrated

// ---------- minimal protobuf wire writer (varint / fixed64 / length-delim) ----------
function varint(n) {
  n = BigInt(n);
  const out = [];
  while (true) {
    let b = Number(n & 0x7fn);
    n >>= 7n;
    if (n) out.push(b | 0x80);
    else { out.push(b); break; }
  }
  return Buffer.from(out);
}
const tag = (field, wt) => varint((BigInt(field) << 3n) | BigInt(wt));
const vint = (field, value) => Buffer.concat([tag(field, 0), varint(value)]);
const f64 = (field, value) => {
  const b = Buffer.alloc(8);
  b.writeDoubleLE(value, 0);
  return Buffer.concat([tag(field, 1), b]);
};
const str = (field, value) => {
  const raw = Buffer.from(String(value), "utf8");
  return Buffer.concat([tag(field, 2), varint(raw.length), raw]);
};
const msg = (field, body) => Buffer.concat([tag(field, 2), varint(body.length), body]);

// ---------- goal text parsing ----------
// "8 × 50m" -> { iterations: 8, meters: 50 }  (× or x, decimals ok)
// Yards pools: "8 x 50yd" / "8 × 50 yards" -> meters (1 yd = 0.9144 m).
export function parseIntervalReps(reps = "") {
  const cleaned = String(reps).replaceAll("×", "x");
  const parts = cleaned.split("x");
  if (parts.length !== 2) return null;
  const iterations = parseInt(parts[0].trim(), 10);
  const m = parts[1].trim().toLowerCase().match(/^(\d+(?:\.\d+)?)\s*(yd|yds|yard|yards|m)$/);
  if (!Number.isInteger(iterations) || iterations <= 0 || !m) return null;
  const value = parseFloat(m[1]);
  if (!(value > 0)) return null;
  const unit = m[2];
  const meters = unit === "m" ? value : value * 0.9144;
  return { iterations, meters };
}

// First time token in free text: "40s", "90 seconds", "5min", "1min30s" -> seconds
export function parseSeconds(text = "") {
  const t = String(text).toLowerCase();
  const compound = t.match(/(\d+(?:\.\d+)?)\s*h.*?(\d+(?:\.\d+)?)\s*min.*?(\d+(?:\.\d+)?)\s*s\b/);
  if (compound) return (+compound[1]) * 3600 + (+compound[2]) * 60 + (+compound[3]);
  const minSec = t.match(/(\d+(?:\.\d+)?)\s*min.*?(\d+(?:\.\d+)?)\s*s\b/);
  if (minSec) return (+minSec[1]) * 60 + (+minSec[2]);
  const m = t.match(/(\d+(?:\.\d+)?)\s*(h|hr|hrs|hour|hours|min|mins|minute|minutes|s|sec|secs|second|seconds)\b/);
  if (!m) return null;
  const v = parseFloat(m[1]), u = m[2];
  if (u.startsWith("h")) return v * 3600;
  if (u.startsWith("min")) return v * 60;
  return v;
}

// First distance token in free text: "200m", "1.5km", "100 yd" -> meters
export function parseMeters(text = "") {
  const m = String(text).toLowerCase().match(/(\d+(?:\.\d+)?)\s*(km|mi|yd|m)\b/);
  if (!m) return null;
  const v = parseFloat(m[1]);
  if (m[2] === "km") return v * 1000;
  if (m[2] === "mi") return v * 1609.344;
  if (m[2] === "yd") return v * 0.9144;
  return v;
}

// ---------- goal encoding (calibrated wire shapes) ----------
function encodeTimeGoal(seconds) {
  // Prefer whole minutes when exact (observed: 5min -> unit 2 amount 5).
  let unit = UNIT_SECONDS, amount = seconds;
  if (seconds >= 60 && Number.isInteger(seconds / 60)) {
    unit = UNIT_MINUTES;
    amount = seconds / 60;
  }
  return msg(1, Buffer.concat([vint(1, GOAL_TIME), msg(2, Buffer.concat([vint(1, unit), f64(2, amount)]))]));
}

function encodeDistanceGoal(meters) {
  return msg(1, Buffer.concat([vint(1, GOAL_DISTANCE), msg(4, Buffer.concat([vint(1, UNIT_METERS), f64(2, meters)]))]));
}

// A Step message body. Returns empty buffer for open goals.
function encodeStep(goal, displayName) {
  let body = Buffer.alloc(0);
  if (goal?.kind === "time" && goal.seconds > 0) body = encodeTimeGoal(goal.seconds);
  else if (goal?.kind === "distance" && goal.meters > 0) body = encodeDistanceGoal(goal.meters);
  if (displayName) body = Buffer.concat([body, str(3, displayName)]);
  return body;
}

function encodeBlock(block) {
  // block: { repeat, steps: [{ purpose: 'work'|'recovery', goal, displayName }] }
  let body = Buffer.alloc(0);
  for (const st of block.steps) {
    const istep = Buffer.concat([
      vint(1, PURPOSE[st.purpose] || PURPOSE.work),
      msg(2, encodeStep(st.goal, st.displayName)),
    ]);
    body = Buffer.concat([body, msg(1, istep)]);
  }
  return Buffer.concat([body, vint(2, Math.max(1, block.repeat | 0 || 1))]);
}

// ---------- variable slots: {{name}} in any text field ----------
// Reference-app parity: templates declare variables, values fill them at
// download time (e.g. reps "{{main}} × {{dist}}m").
export function extractVariables(texts = []) {
  const found = [];
  for (const t of texts) {
    for (const m of String(t || "").matchAll(/\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g)) {
      if (!found.includes(m[1])) found.push(m[1]);
    }
  }
  return found;
}

export function resolveVariables(text, vars = {}) {
  return String(text ?? "").replace(/\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g, (match, name) => {
    if (vars[name] == null || String(vars[name]) === "") {
      throw new Error(`Variable {{${name}}} has no value.`);
    }
    return String(vars[name]);
  });
}

// ---------- SwimPlan session -> file input ----------
// session: { title, day, warmup, cooldown, blocks: [{ name, reps, restSec, note }] }
export function sessionToFileInput(session = {}, opts = {}) {
  const vars = opts.vars || {};
  const restOf = (b) => {
    const raw = typeof b.restSec === "string" ? resolveVariables(b.restSec, vars) : b.restSec;
    const n = Number(raw);
    if (typeof b.restSec === "string" && (raw === "" || Number.isNaN(n))) {
      throw new Error(`Rest value "${b.restSec}" is not a number of seconds.`);
    }
    return n > 0 ? n : 0;
  };
  const blocks = (session.blocks || []).map((b) => {
    const reps = resolveVariables(b.reps, vars);
    const restSec = restOf({ ...b, reps });
    const parsed = parseIntervalReps(reps);
    if (parsed) {
      const steps = [{
        purpose: "work",
        goal: { kind: "distance", meters: parsed.meters },
        displayName: b.name || "Swim",
      }];
      if (restSec > 0) {
        steps.push({
          purpose: "recovery",
          goal: { kind: "time", seconds: restSec },
          displayName: "Rest",
        });
      }
      return { repeat: parsed.iterations, steps };
    }
    // Non "N x Mm" reps: best-effort single work step (time > distance > open).
    const secs = parseSeconds(reps);
    const meters = secs == null ? parseMeters(reps) : null;
    const goal = secs != null
      ? { kind: "time", seconds: secs }
      : meters != null ? { kind: "distance", meters } : { kind: "open" };
    return { repeat: 1, steps: [{ purpose: "work", goal, displayName: b.name || "Swim" }] };
  });

  const warmupMeters = parseMeters(resolveVariables(session.warmup, vars));
  const cooldownMeters = parseMeters(resolveVariables(session.cooldown, vars));
  return {
    name: opts.name || `SwimPlan Day ${session.day || 1}: ${session.title || "Pool Swim"}`,
    activity: "swimming",
    location: "indoor",
    warmup: {
      goal: warmupMeters != null ? { kind: "distance", meters: warmupMeters } : { kind: "open" },
      displayName: "Warm-up",
    },
    blocks,
    cooldown: {
      goal: cooldownMeters != null ? { kind: "distance", meters: cooldownMeters } : { kind: "open" },
      displayName: "Cool-down",
    },
  };
}

// fileInput: { name, activity, location, warmup:{goal,displayName},
//              blocks:[{repeat,steps:[{purpose,goal,displayName}]}], cooldown:{...} }
export function encodeWorkoutFile(input, planId = null) {
  const id = (planId || randomUUID()).toUpperCase();
  let body = Buffer.alloc(0);
  body = Buffer.concat([body, vint(1, ACTIVITY[input.activity] ?? ACTIVITY.swimming)]);
  body = Buffer.concat([body, vint(2, LOCATION[input.location] ?? LOCATION.indoor)]);
  body = Buffer.concat([body, str(3, input.name)]);
  if (input.warmup) body = Buffer.concat([body, msg(4, encodeStep(input.warmup.goal, input.warmup.displayName))]);
  for (const b of input.blocks || []) body = Buffer.concat([body, msg(5, encodeBlock(b))]);
  if (input.cooldown) body = Buffer.concat([body, msg(6, encodeStep(input.cooldown.goal, input.cooldown.displayName))]);
  return {
    bytes: Buffer.concat([str(9, id), msg(11, body), vint(1000, 1), vint(1002, 5)]),
    planId: id,
  };
}

export function workoutFilename(name) {
  return `swim-${randomUUID().replaceAll("-", "").slice(0, 10).toUpperCase()}.workout`;
}
