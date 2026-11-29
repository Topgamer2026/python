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

// Browser shim: Web Crypto provides UUIDs.
const randomUUID = () => crypto.randomUUID();
import { getSport } from "./sports.js";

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
// Count prefix of an "N x goal" expression. Numeric text that is not a
// positive integer is an error: a bad {{var}} must not silently collapse the
// block to a single step or truncate 2.5 to 2. Non-numeric text is simply not
// an interval expression (the original parseInt behavior is preserved).
function parseIterations(text) {
  const countText = String(text).trim();
  const numeric = countText === "" ? NaN : Number(countText);
  if (Number.isFinite(numeric) && (!Number.isInteger(numeric) || numeric <= 0)) {
    throw new Error("Interval count must be a positive integer.");
  }
  if (Number.isFinite(numeric)) return numeric;
  const parsed = parseInt(countText, 10);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : null;
}

// "8 × 50m" -> { iterations: 8, meters: 50 }  (× or x, decimals ok)
// Yards pools: "8 x 50yd" / "8 × 50 yards" -> meters (1 yd = 0.9144 m).
export function parseIntervalReps(reps = "") {
  const cleaned = String(reps).replaceAll("×", "x");
  const parts = cleaned.split("x");
  if (parts.length !== 2) return null;
  const iterations = parseIterations(parts[0]);
  const m = parts[1].trim().toLowerCase().match(/^(\d+(?:\.\d+)?)\s*(yd|yds|yard|yards|m)$/);
  if (iterations == null || !m) return null;
  const value = parseFloat(m[1]);
  if (!(value > 0)) return null;
  const unit = m[2];
  const meters = unit === "m" ? value : value * 0.9144;
  return { iterations, meters };
}

// Unified interval parser: "8 × 50m" / "8 × 50yd" / "4 × 4min" / "8 × 30s"
// -> { iterations, kind: 'distance'|'time', value, unit }. Distance values are
// meters, time values are seconds (via parseSeconds()). parseIntervalReps()
// above stays separate — the golden fixtures depend on its exact encoding.
export function parseIntervalGoal(reps = "") {
  const cleaned = String(reps).replaceAll("×", "x");
  const parts = cleaned.split("x");
  if (parts.length !== 2) return null;
  const iterations = parseIterations(parts[0]);
  if (iterations == null) return null;
  const goal = parts[1].trim().toLowerCase();
  if (!goal) return null;

  // Distance first (m/yd/km/mi), then time (s/min/h). The trailing \b keeps
  // "m" from swallowing "min".
  const distance = goal.match(/^(\d+(?:\.\d+)?)\s*(kilometers?|km|miles?|mi|yards?|yds?|meters?|m)\b/);
  if (distance) {
    const u = distance[2];
    const unit = u.startsWith("kil") || u === "km" ? "km"
      : u.startsWith("mi") ? "mi"
      : u.startsWith("yd") || u.startsWith("yard") ? "yd" : "m";
    // Normalize words ("50 yards" -> "50yd") before parseMeters().
    const value = parseMeters(`${distance[1]}${unit}`);
    if (value == null || !(value > 0)) return null;
    return { iterations, kind: "distance", value, unit };
  }
  const time = goal.match(/^(\d+(?:\.\d+)?)\s*(hours?|hrs?|h|minutes?|mins?|s|secs?|seconds?)\b/);
  if (!time) {
    // Bare numeric reps ("3 × 10") are N sets of an un-timed, un-measured
    // exercise (strength, step-ups, pilates footwork). Encode them as an open
    // work step repeated N times rather than as a bogus 10-second goal.
    return /^\d+(?:\.\d+)?$/.test(goal) && Number(goal) > 0
      ? { iterations, kind: "count" }
      : null;
  }
  const value = parseSeconds(goal);
  if (value == null || !(value > 0)) return null;
  const u = time[2];
  const unit = u === "h" || u.startsWith("hour") || u.startsWith("hr") ? "h"
    : u.startsWith("min") ? "min" : "s";
  return { iterations, kind: "time", value, unit };
}

// Multi-segment reps (triathlon bricks): "25 min bike + 15 min run",
// "10 min swim → 20 min bike", "3 × 5min bike + 2min run". Each time/distance
// token becomes its own work step; an optional "N x" prefix is the repeat
// count. Only explicit separators (+, →, ⇒, ->, "then") expand a rep — a single
// goal keeps its original encoding (the golden fixtures depend on that).
// Returns null when there is no multi-segment expression or a segment has no
// recognizable goal, so callers can fall back to the single-step path.
export function parseRepSegments(reps = "") {
  const cleaned = String(reps ?? "").trim().replaceAll("×", "x");
  let iterations = 1;
  let text = cleaned;
  const prefix = cleaned.match(/^(\d+(?:\.\d+)?)\s*x\s+(.+)$/i);
  if (prefix) {
    const n = parseIterations(prefix[1]);
    if (n == null) return null;
    iterations = n;
    text = prefix[2].trim();
  }
  const parts = text
    .split(/\s*(?:\+|→|⇒|->)\s*|\s+then\s+/i)
    .map((part) => part.trim())
    .filter(Boolean);
  if (parts.length < 2) return null;
  const goals = [];
  for (const part of parts) {
    const seconds = parseSeconds(part);
    const meters = seconds == null ? parseMeters(part) : null;
    if (seconds != null && seconds > 0) goals.push({ kind: "time", seconds });
    else if (meters != null && meters > 0) goals.push({ kind: "distance", meters });
    else return null;
  }
  return { iterations, goals };
}

// Backwards-compatible helper for callers that expect { iterations, seconds }.
export function parseIntervalTime(reps = "") {
  const goal = parseIntervalGoal(reps);
  return goal?.kind === "time" ? { iterations: goal.iterations, seconds: goal.value } : null;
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
  for (const [i, st] of block.steps.entries()) {
    if (!st || typeof st !== "object") {
      throw new Error(`Invalid step ${i + 1}: expected an object with a goal.`);
    }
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

// ---------- session input validation ----------
// Both file encoders surface these errors as a 400 JSON response via their
// API handlers. Validate early so malformed client input never becomes a raw
// TypeError (e.g. blocks:[null]) or a silently zeroed value.
export function requireBlock(block, index = 0) {
  if (!block || typeof block !== "object" || Array.isArray(block)) {
    const got = block === null ? "null" : block === undefined ? "undefined" : typeof block;
    throw new Error(`Invalid block ${index + 1}: expected an object with a reps field, got ${got}.`);
  }
  return block;
}

// Rest seconds. Absent/null means "no rest"; strings may contain {{vars}}.
// Objects/arrays/booleans are rejected: Number([]) is 0 and Number({}) is NaN,
// which previously turned a malformed restSec into a silent 0s rest step.
export function restSecondsOf(restSec, vars = {}, index = 0) {
  if (restSec == null) return 0;
  if (typeof restSec !== "string" && typeof restSec !== "number") {
    const kind = Array.isArray(restSec) ? "array" : typeof restSec;
    throw new Error(`Rest value (restSec) in block ${index + 1} must be a number of seconds, got ${kind}.`);
  }
  const raw = typeof restSec === "string" ? resolveVariables(restSec, vars) : restSec;
  const n = Number(raw);
  if (typeof restSec === "string" && (raw.trim() === "" || !Number.isFinite(n))) {
    throw new Error(`Rest value "${restSec}" is not a number of seconds.`);
  }
  if (!Number.isFinite(n)) {
    throw new Error(`Rest value (restSec) in block ${index + 1} must be a number of seconds.`);
  }
  return n > 0 ? n : 0;
}

// ---------- SwimPlan session -> file input ----------
// session: { title, day, warmup, cooldown, blocks: [{ name, reps, restSec, note }] }
export function sessionToFileInput(session = {}, opts = {}) {
  const vars = opts.vars || {};
  const blocks = (session.blocks || []).map((entry, i) => {
    const b = requireBlock(entry, i);
    const rawReps = resolveVariables(b.reps, vars);
    const reps = !/^\s*[+-]?\d+(?:\.\d+)?\s*[x×]/i.test(rawReps) && Number(b.sets) > 1 ? `${b.sets} × ${rawReps}` : rawReps;
    const restSec = restSecondsOf(b.restSec, vars, i);
    // Resolve the name too: a {{var}} in a block name must be filled in before
    // it is used as a display name (and on the FIT path, before stroke detection).
    const displayName = resolveVariables(b.name || getSport(session.sport).label, vars);
    const addRest = (steps) => {
      if (restSec > 0) {
        steps.push({
          purpose: "recovery",
          goal: { kind: "time", seconds: restSec },
          displayName: "Rest",
        });
      }
      return steps;
    };
    // Multi-segment bricks first: each leg gets its own work step in the same
    // block, then an optional rest step; the whole block repeats N times.
    const multi = parseRepSegments(reps);
    if (multi) {
      const steps = multi.goals.map((g) => ({
        purpose: "work",
        goal: g.kind === "distance"
          ? { kind: "distance", meters: g.meters }
          : { kind: "time", seconds: g.seconds },
        displayName,
      }));
      return { repeat: multi.iterations, steps: addRest(steps) };
    }
    const parsed = parseIntervalGoal(reps);
    if (parsed) {
      const goal = parsed.kind === "distance"
        ? { kind: "distance", meters: parsed.value }
        : parsed.kind === "time"
          ? { kind: "time", seconds: parsed.value }
          : { kind: "open" }; // count-only reps: open step, no time/distance goal
      return { repeat: parsed.iterations, steps: addRest([{ purpose: "work", goal, displayName }]) };
    }
    // Non "N x Mm" reps: best-effort single work step (time > distance > open).
    const secs = parseSeconds(reps);
    const meters = secs == null ? parseMeters(reps) : null;
    const goal = secs != null
      ? { kind: "time", seconds: secs }
      : meters != null ? { kind: "distance", meters } : { kind: "open" };
    return { repeat: 1, steps: [{ purpose: "work", goal, displayName }] };
  });

  const warmText = resolveVariables(session.warmup, vars);
  const coolText = resolveVariables(session.cooldown, vars);
  // Generated sessions carry their sport; older saved plans default to swimming.
  const sport = getSport(session.sport);
  const goalFor = (text) => {
    const meters = parseMeters(text);
    if (meters != null) return { kind: "distance", meters };
    const seconds = parseSeconds(text);
    if (seconds != null) return { kind: "time", seconds };
    return { kind: "open" };
  };
  return {
    name: opts.name || `SwimPlan Day ${session.day || 1}: ${session.title || sport.label}`,
    activity: opts.activity || sport.activity,
    location: opts.location || sport.location,
    warmup: { goal: goalFor(warmText), displayName: "Warm-up" },
    blocks,
    cooldown: { goal: goalFor(coolText), displayName: "Cool-down" },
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
  for (const [i, b] of (input.blocks || []).entries()) {
    if (!b || typeof b !== "object" || !Array.isArray(b.steps)) {
      throw new Error(`Invalid block ${i + 1}: expected an object with steps.`);
    }
    body = Buffer.concat([body, msg(5, encodeBlock(b))]);
  }
  if (input.cooldown) body = Buffer.concat([body, msg(6, encodeStep(input.cooldown.goal, input.cooldown.displayName))]);
  return {
    bytes: Buffer.concat([str(9, id), msg(11, body), vint(1000, 1), vint(1002, 5)]),
    planId: id,
  };
}

// Short filename slugs keyed by both sport id and .workout activity name.
// Swimming (and anything unknown) keeps the exact swim-XXXXXXXXXX.workout shape.
const FILE_PREFIX = {
  swimming: "swim", swim: "swim",
  running: "run", run: "run", jogging: "run",
  cycling: "bike", bike: "bike", ride: "bike", bicycling: "bike",
  rowing: "row", walking: "walk", hiking: "hike",
  yoga: "yoga", pilates: "pilates",
  strength: "strength", functionalStrengthTraining: "strength",
  coreTraining: "core", hiit: "hiit", highIntensityIntervalTraining: "hiit",
  triathlon: "tri", kayaking: "paddle", crossTraining: "cross",
  elliptical: "elliptical", stairClimbing: "stair",
};

export function workoutFilename(name, sport = "swimming") {
  const key = String(sport || "swimming").toLowerCase().trim();
  const prefix = FILE_PREFIX[key] || "swim";
  return `${prefix}-${randomUUID().replaceAll("-", "").slice(0, 10).toUpperCase()}.workout`;
}
