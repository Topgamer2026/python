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
import { parseIntervalGoal, parseRepSegments, parseSeconds, parseMeters, resolveVariables, requireBlock, restSecondsOf } from "./workoutFile.js";
import { getSport } from "./sports.js";

// FIT timestamps are seconds since 1989-12-31 UTC; the SDK accepts JS Dates.
const MANUFACTURER = "development"; // 255 — no Garmin partnership needed
const PRODUCT = 0;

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

function distanceStep(messageIndex, name, intensity, meters, stroke, equipment, sport = "swimming") {
  const swim = sport === "swimming";
  const step = {
    messageIndex,
    wktStepName: String(name || "Swim").slice(0, 32),
    intensity,
    durationType: "distance",
    // Pre-scaled (meters * 100) for the same reason as timeStep above.
    durationValue: Math.max(1, Math.round(meters * 100)),
    targetType: swim ? "swimStroke" : "open",
    targetValue: swim ? strokeToValue(stroke) : 0,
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
  const sportId = getSport(session.sport).id;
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

  for (const [i, entry] of (session.blocks || []).entries()) {
    const b = requireBlock(entry, i);
    const rawReps = resolveVariables(b.reps ?? "", vars);
    const reps = !/^\s*[+-]?\d+(?:\.\d+)?\s*[x×]/i.test(rawReps) && Number(b.sets) > 1 ? `${b.sets} × ${rawReps}` : rawReps;
    const restSec = Math.round(restSecondsOf(b.restSec, vars, i));
    // Resolve {{vars}} in the name before stroke/equipment detection, e.g.
    // "{{stroke}}" -> "Backstroke" must map to the backstroke target.
    const name = resolveVariables(b.name || "Swim", vars);
    const stroke = swimStrokeFor(`${name} ${reps}`);
    const equipment = equipmentFor(name);
    // Multi-segment bricks: one workout_step per leg, then rest/repeat.
    const multi = parseRepSegments(reps);
    if (multi) {
      for (const g of multi.goals) {
        if (g.kind === "distance") push({ kind: "distance", name, intensity: "active", meters: g.meters, stroke, equipment });
        else push({ kind: "time", name, intensity: "active", seconds: g.seconds });
      }
      if (restSec > 0) push({ kind: "time", name: "Rest", intensity: "rest", seconds: restSec });
      if (multi.iterations > 1) {
        push({ kind: "repeat", fromOffset: multi.goals.length + (restSec > 0 ? 1 : 0), repetitions: multi.iterations });
      }
      continue;
    }
    const parsed = parseIntervalGoal(reps);
    if (parsed) {
      // Work + optional rest, then (for >1 rep) a repeat step back to the
      // work index. Time intervals use the same shape as distance intervals.
      if (parsed.kind === "count") {
        // "3 × 10" style sets: open work step (no time/distance goal).
        push({ kind: "open", name, intensity: "active", note: reps || name });
      } else if (parsed.kind === "distance") {
        push({ kind: "distance", name, intensity: "active", meters: parsed.value, stroke, equipment });
      } else {
        push({ kind: "time", name, intensity: "active", seconds: parsed.value });
      }
      if (restSec > 0) push({ kind: "time", name: "Rest", intensity: "rest", seconds: restSec });
      if (parsed.iterations > 1) {
        push({ kind: "repeat", fromOffset: restSec > 0 ? 2 : 1, repetitions: parsed.iterations });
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
        wktStepName: "Repeat",
        targetType: "open",
        targetValue: Math.max(1, s.repetitions | 0 || 1),
      });
    } else if (s.kind === "distance") {
      steps.push(distanceStep(i, s.note ? `${s.name} — ${s.note}` : s.name, s.intensity, s.meters, s.stroke, s.equipment, sportId));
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
  const sport = getSport(session.sport);
  // Old swim-only plans had no sport and fell back to "Pool Swim"; when a sport
  // is known, use its label so non-swimming FIT workouts aren't swim-branded.
  const defaultTitle = session.sport ? sport.label : "Workout";
  return {
    name: opts.name || `SwimPlan Day ${session.day || 1}: ${session.title || defaultTitle}`,
    poolLength,
    poolLengthUnit,
    sport: opts.sport || sport.fit.sport,
    subSport: opts.subSport || sport.fit.subSport,
    steps: sessionToFitSteps(session, opts),
  };
}

// poolLengthUnit is a FIT displayMeasure enum: only metric/statute are valid
// for length (nautical exists but is meaningless for a pool). An unrecognized
// hint used to pass through verbatim and make the SDK throw "Could not write
// Message" (e.g. ?unit=furlongs), so normalize it before touching the encoder.
function normalizePoolUnit(hint) {
  const t = String(hint ?? "").trim().toLowerCase();
  return t === "statute" || t === "yards" || t === "yd" ? "statute" : "metric";
}

// Pool length: FIT stores meters (poolLength, scale 100, units m) plus a
// display hint (poolLengthUnit: metric=meters, statute=yards).
// Accepts: 25 (meters), "25m", "50m", "25yd"/"25 yards"/"25y" (→ 22.86 m +
// statute), or an explicit { poolLength, poolLengthUnit } via opts.
export function parsePoolLength(pool = 25, unitHint) {
  const YD = 0.9144;
  const round2 = (n) => Math.round(n * 100) / 100;
  const unit = normalizePoolUnit(unitHint);
  if (typeof pool === "string") {
    const t = pool.trim().toLowerCase();
    const m = t.match(/^(\d+(?:\.\d+)?)\s*(m|meter|meters|yd|yds|y|yard|yards)?$/);
    if (m) {
      const value = parseFloat(m[1]);
      const explicit = m[2] || "";
      if (explicit.startsWith("yd") || explicit === "y" || explicit.startsWith("yard")) {
        return { poolLength: round2(value * YD), poolLengthUnit: "statute" };
      }
      // Unit-less numeric string ("25") with a yards hint means a yards pool:
      // use the same conversion as "25yd" instead of labelling meters as yards.
      // An explicit unit in the string ("25m"/"25yd") always wins over the hint.
      if (!explicit && unit === "statute") return { poolLength: round2(value * YD), poolLengthUnit: "statute" };
      return { poolLength: round2(value), poolLengthUnit: "metric" };
    }
  }
  const n = Number(pool);
  if (Number.isFinite(n) && n > 0) {
    // Bare number + yards hint: interpret the number as yards (25 -> 22.86 m)
    // so stored meters and the statute display hint describe the same pool.
    if (unit === "statute") return { poolLength: round2(n * YD), poolLengthUnit: "statute" };
    return { poolLength: round2(n), poolLengthUnit: "metric" };
  }
  return { poolLength: 25, poolLengthUnit: "metric" };
}

// Encode to .fit bytes (Uint8Array). Throws on empty steps.
export function encodeFitWorkout(input, { timeCreated = new Date(), serialNumber = null } = {}) {
  const steps = input.steps || [];
  if (!steps.length) throw new Error("No workout steps to encode.");
  for (const [i, s] of steps.entries()) {
    if (!s || typeof s !== "object") throw new Error(`Invalid step ${i + 1}: expected an object.`);
  }
  const encoder = new Encoder();
  encoder.onMesg(Profile.MesgNum.FILE_ID, {
    type: "workout",
    manufacturer: MANUFACTURER,
    product: PRODUCT,
    serialNumber: serialNumber ?? Math.floor(Date.now() / 1000),
    timeCreated,
  });
  encoder.onMesg(Profile.MesgNum.WORKOUT, {
    sport: input.sport || "swimming",
    subSport: input.subSport || "lapSwimming",
    numValidSteps: steps.length,
    wktName: String(input.name || "SwimPlan").slice(0, 32),
    poolLength: Number(input.poolLength) || 25,
    poolLengthUnit: normalizePoolUnit(input.poolLengthUnit),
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
