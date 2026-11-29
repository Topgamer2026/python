// .fit workout encoder — Garmin FIT workout files for swim sessions.
//
// Uses the official Garmin FIT JavaScript SDK (@garmin/fitsdk) so the bytes
// stay spec-valid without us hand-rolling the FIT protocol (header, CRC,
// definition messages, scaled fields).
//
// What this IS for:
// - Garmin watches / Garmin Connect / Intervals.icu / Final Surge / TrainingPeaks
//   structured-workout import (sport=swimming, subSport=lapSwimming).
// - Apple Watch ONLY indirectly: import the .fit into a third-party iPhone app
//   that syncs to Apple Watch (e.g. WorkOutDoors, HealthFit, Watchletic) or
//   into TrainingPeaks / Final Surge / Intervals.icu which can push structured
//   swims to the Apple Workout app. There is NO direct .fit import into Apple's
//   built-in Workout app — Apple only accepts .workout files (see workoutFile.js,
//   experimental) or native WorkoutKit (see watchos/ForgeWatch).
//
// Message sequence (Garmin spec): file_id (type=workout) -> workout
// (numValidSteps) -> workout_step[0..n-1] in execution order.
// Repeat blocks use durationType=repeatUntilStepsCmplt pointing at the first
// step index, with targetValue=repetitions (targetType=open).

import { Encoder, Profile } from "@garmin/fitsdk";
import { parseIntervalReps, parseSeconds, parseMeters, resolveVariables } from "./workoutFile.js";

// FIT timestamps are seconds since 1989-12-31 UTC; the SDK accepts JS Dates.
const MANUFACTURER = "development"; // 255 — no Garmin partnership needed
const PRODUCT = 0;

function restSecondsOf(block, vars) {
  const raw = typeof block.restSec === "string" ? resolveVariables(block.restSec, vars) : block.restSec;
  const n = Number(raw);
  if (typeof block.restSec === "string" && (raw === "" || Number.isNaN(n))) {
    throw new Error(`Rest value "${block.restSec}" is not a number of seconds.`);
  }
  return n > 0 ? Math.round(n) : 0;
}

function swimStrokeFor(name = "") {
  const t = String(name).toLowerCase();
  if (t.includes("back")) return 1; // backstroke
  if (t.includes("breast")) return 2; // breaststroke
  if (t.includes("butter") || t.includes(" fly")) return 3; // butterfly
  if (t.includes("drill") || t.includes("kick") || t.includes("technique")) return 4; // drill
  if (t.includes("medley") || t.includes(" im")) return 6; // im
  if (t.includes("mixed")) return 5; // mixed
  return 0; // freestyle
}

function equipmentFor(name = "") {
  const t = String(name).toLowerCase();
  if (t.includes("kickboard") || (t.includes("kick") && t.includes("board"))) return "swimKickboard";
  if (t.includes("pull buoy") || t.includes("pullbuoy") || (t.includes("pull") && t.includes("buoy"))) return "swimPullBuoy";
  if (t.includes("paddle")) return "swimPaddles";
  if (t.includes("fin")) return "swimFins";
  if (t.includes("snorkel")) return "swimSnorkel";
  return undefined;
}

function openStep(messageIndex, name, intensity) {
  return {
    messageIndex,
    wktStepName: String(name || "Swim").slice(0, 32),
    intensity,
    durationType: "open",
    durationValue: 0,
    targetType: "open",
    targetValue: 0,
  };
}

function timeStep(messageIndex, name, intensity, seconds, targetType = "open") {
  return {
    messageIndex,
    wktStepName: String(name || "Swim").slice(0, 32),
    intensity,
    durationType: "time",
    // NOTE: durationValue is pre-scaled (seconds * 1000). The SDK stores the
    // main durationValue field raw (scale 1) while the decoder applies the
    // durationTime subfield scale (1000) on read — verified by round-trip test.
    durationValue: Math.max(1, Math.round(seconds * 1000)),
    targetType,
    targetValue: 0,
  };
}

function distanceStep(messageIndex, name, intensity, meters, stroke, equipment) {
  const step = {
    messageIndex,
    wktStepName: String(name || "Swim").slice(0, 32),
    intensity,
    durationType: "distance",
    // Pre-scaled (meters * 100) for the same reason as timeStep above.
    durationValue: Math.max(1, Math.round(meters * 100)),
    targetType: "swimStroke",
    targetValue: strokeToValue(stroke),
  };
  if (equipment) step.equipment = equipment;
  return step;
}

function strokeToValue(stroke) {
  // targetValue is a plain uint32 on the wire; the decoder expands it to
  // targetStrokeType (swimStroke enum) when targetType=swimStroke (11).
  // Keep numeric here — the Encoder cannot map swim-stroke names for this field.
  return Number.isInteger(stroke) ? stroke : 0;
}

// Build the ordered workout_step list (without messageIndex) then assign indices.
export function sessionToFitSteps(session = {}, opts = {}) {
  const vars = opts.vars || {};
  const out = [];
  const push = (s) => out.push(s);

  const warmText = resolveVariables(session.warmup ?? "", vars);
  const coolText = resolveVariables(session.cooldown ?? "", vars);

  // Warm-up first (intensity=warmup). Distance > time > open.
  const warmM = parseMeters(warmText);
  const warmS = warmM == null ? parseSeconds(warmText) : null;
  if (warmM != null) push({ kind: "distance", name: "Warm-up", intensity: "warmup", meters: warmM });
  else if (warmS != null) push({ kind: "time", name: "Warm-up", intensity: "warmup", seconds: warmS });
  else if (String(warmText).trim()) push({ kind: "open", name: "Warm-up", intensity: "warmup", note: warmText });
  else push({ kind: "open", name: "Warm-up", intensity: "warmup" });

  for (const b of session.blocks || []) {
    const reps = resolveVariables(b.reps ?? "", vars);
    const restSec = restSecondsOf({ ...b }, vars);
    const name = b.name || "Swim";
    const stroke = swimStrokeFor(`${name} ${reps}`);
    const equipment = equipmentFor(name);
    const parsed = parseIntervalReps(reps);
    if (parsed) {
      if (parsed.iterations > 1) {
        // Work + optional rest, then a repeat step back to the work index.
        push({ kind: "distance", name, intensity: "active", meters: parsed.meters, stroke, equipment });
        if (restSec > 0) push({ kind: "time", name: "Rest", intensity: "rest", seconds: restSec });
        push({ kind: "repeat", fromOffset: restSec > 0 ? 2 : 1, repetitions: parsed.iterations });
      } else {
        push({ kind: "distance", name, intensity: "active", meters: parsed.meters, stroke, equipment });
        if (restSec > 0) push({ kind: "time", name: "Rest", intensity: "rest", seconds: restSec });
      }
      continue;
    }
    const secs = parseSeconds(reps);
    const meters = secs == null ? parseMeters(reps) : null;
    if (secs != null) push({ kind: "time", name, intensity: "active", seconds: secs });
    else if (meters != null) push({ kind: "distance", name, intensity: "active", meters, stroke, equipment });
    else push({ kind: "open", name, intensity: "active", note: reps || name });
    if (restSec > 0) push({ kind: "time", name: "Rest", intensity: "rest", seconds: restSec });
  }

  // Cool-down last (intensity=cooldown).
  const coolM = parseMeters(coolText);
  const coolS = coolM == null ? parseSeconds(coolText) : null;
  if (coolM != null) push({ kind: "distance", name: "Cool-down", intensity: "cooldown", meters: coolM });
  else if (coolS != null) push({ kind: "time", name: "Cool-down", intensity: "cooldown", seconds: coolS });
  else if (String(coolText).trim()) push({ kind: "open", name: "Cool-down", intensity: "cooldown", note: coolText });
  else push({ kind: "open", name: "Cool-down", intensity: "cooldown" });

  // Assign messageIndex; resolve repeat fromOffset -> absolute index.
  const steps = [];
  out.forEach((s, i) => {
    if (s.kind === "repeat") {
      const from = i - s.fromOffset;
      steps.push({
        messageIndex: i,
        durationType: "repeatUntilStepsCmplt",
        durationValue: Math.max(0, from),
        targetType: "open",
        targetValue: Math.max(1, s.repetitions | 0 || 1),
      });
    } else if (s.kind === "distance") {
      steps.push(distanceStep(i, s.note ? `${s.name} — ${s.note}` : s.name, s.intensity, s.meters, s.stroke, s.equipment));
    } else if (s.kind === "time") {
      steps.push(timeStep(i, s.name, s.intensity, s.seconds));
    } else {
      const st = openStep(i, s.name, s.intensity);
      if (s.note) st.notes = String(s.note).slice(0, 64);
      steps.push(st);
    }
  });
  return steps;
}

export function sessionToFitInput(session = {}, opts = {}) {
  const { poolLength, poolLengthUnit } = parsePoolLength(opts.poolLength ?? 25, opts.poolLengthUnit);
  return {
    name: opts.name || `SwimPlan Day ${session.day || 1}: ${session.title || "Pool Swim"}`,
    poolLength,
    poolLengthUnit,
    steps: sessionToFitSteps(session, opts),
  };
}

// Pool length: FIT stores meters (poolLength, scale 100, units m) plus a
// display hint (poolLengthUnit: metric=meters, statute=yards).
// Accepts: 25 (meters), "25m", "50m", "25yd"/"25 yards"/"25y" (→ 22.86 m +
// statute), or an explicit { poolLength, poolLengthUnit } via opts.
export function parsePoolLength(pool = 25, unitHint) {
  const YD = 0.9144;
  const round2 = (n) => Math.round(n * 100) / 100;
  if (typeof pool === "string") {
    const t = pool.trim().toLowerCase();
    const m = t.match(/^(\d+(?:\.\d+)?)\s*(m|meter|meters|yd|yds|y|yard|yards)?$/);
    if (m) {
      const value = parseFloat(m[1]);
      const unit = m[2] || "";
      if (unit.startsWith("yd") || unit === "y" || unit.startsWith("yard")) {
        return { poolLength: round2(value * YD), poolLengthUnit: "statute" };
      }
      return { poolLength: round2(value), poolLengthUnit: unitHint || "metric" };
    }
  }
  const n = Number(pool);
  if (n > 0) {
    // Heuristic for bare numbers: common yards-pool marker 22.86 (≈25yd) or
    // explicit statute hint means yards display; otherwise meters.
    if (unitHint === "statute" || unitHint === "yards" || unitHint === "yd") {
      return { poolLength: round2(n), poolLengthUnit: "statute" };
    }
    return { poolLength: round2(n), poolLengthUnit: "metric" };
  }
  return { poolLength: 25, poolLengthUnit: "metric" };
}

// Encode to .fit bytes (Uint8Array). Throws on empty steps.
export function encodeFitWorkout(input, { timeCreated = new Date(), serialNumber = null } = {}) {
  const steps = input.steps || [];
  if (!steps.length) throw new Error("No workout steps to encode.");
  const encoder = new Encoder();
  encoder.onMesg(Profile.MesgNum.FILE_ID, {
    type: "workout",
    manufacturer: MANUFACTURER,
    product: PRODUCT,
    serialNumber: serialNumber ?? Math.floor(Date.now() / 1000),
    timeCreated,
  });
  encoder.onMesg(Profile.MesgNum.WORKOUT, {
    sport: "swimming",
    subSport: "lapSwimming",
    numValidSteps: steps.length,
    wktName: String(input.name || "SwimPlan").slice(0, 32),
    poolLength: Number(input.poolLength) || 25,
    poolLengthUnit: input.poolLengthUnit || "metric",
  });
  for (const s of steps) encoder.onMesg(Profile.MesgNum.WORKOUT_STEP, s);
  const closed = encoder.close();
  const bytes = closed instanceof Uint8Array ? closed : new Uint8Array(closed);
  return { bytes, numSteps: steps.length };
}

export function fitFilename(name) {
  const safe = String(name || "swimplan").replace(/[^a-z0-9-_]+/gi, "_").replace(/^_+|_+$/g, "").slice(0, 80) || "swimplan";
  return `${safe}.fit`;
}
