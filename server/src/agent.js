// Forge WorkoutAgent — fully local, own agent. No external LLM key required.
// Pipeline: parse prompt -> infer profile -> select split -> pick exercises ->
// dose sets/reps -> estimate duration/kcal -> package for Watch (HealthKit + CloudKit).
import { EXERCISES, EQUIPMENT_ALIASES } from "./exerciseDb.js";

function norm(s = "") {
  return s.toLowerCase();
}

export function parsePrompt(prompt = "", overrides = {}) {
  const t = norm(prompt + " " + JSON.stringify(overrides));
  const has = (...words) => words.some((w) => t.includes(w));

  // Forge is intentionally swimming-only. Other goals in a prompt can shape
  // the emphasis, but never change the workout modality.
  const goal = "swimming";

  // Level
  let level = overrides.level || "beginner";
  if (has("advanced", "experienced", "years", "athlete")) level = "advanced";
  else if (has("intermediate", "some experience", "6 month", "1 year")) level = "intermediate";
  else if (has("beginner", "new", "just started", "sedentary")) level = "beginner";

  // Days
  let daysPerWeek = overrides.daysPerWeek || 3;
  const dayMatch = t.match(/(\d)\s*x\s*(?:per\s*)?week|(\d)\s*days?/);
  if (dayMatch) daysPerWeek = parseInt(dayMatch[1] || dayMatch[2], 10);
  daysPerWeek = Math.min(6, Math.max(1, daysPerWeek));

  // Minutes
  let minutes = overrides.minutesPerSession || 30;
  const minMatch = t.match(/(\d{2,3})\s*min/);
  if (minMatch) minutes = parseInt(minMatch[1], 10);
  minutes = Math.min(90, Math.max(10, minutes));

  // Every generated plan requires pool access, regardless of land-equipment text.
  const equipment = ["pool"];

  // Injuries / avoid
  const avoid = [];
  if (has("knee")) avoid.push("quads-heavy");
  if (has("back")) avoid.push("spine-load");
  if (has("shoulder")) avoid.push("overhead");

  return { goal, level, daysPerWeek, minutes, equipment, avoid, raw: prompt };
}

function scoreExercise(ex, profile) {
  let s = 0;
  if (profile.goal === "swimming" && ex.type !== "swimming") return -1000;
  // equipment match
  const eqOk = ex.equipment.some((e) => profile.equipment.includes(e) || e === "bodyweight" || e === "none");
  if (!eqOk) return -1000;
  if (!ex.level.includes(profile.level)) s -= 2;
  else s += 2;
  // goal bias
  if (profile.goal === "muscle" && ex.type === "strength") s += 3;
  if (profile.goal === "strength" && ex.type === "strength") s += 3;
  if (profile.goal === "fat-loss" && (ex.type === "hiit" || ex.type === "cardio" || ex.type === "strength")) s += 2;
  if (profile.goal === "endurance" && ex.type === "cardio") s += 4;
  if (profile.goal === "hiit" && ex.type === "hiit") s += 4;
  if (profile.goal === "mobility" && ex.type === "mobility") s += 5;
  if (profile.goal === "core" && ex.muscles.includes("core")) s += 4;
  if (profile.goal === "swimming" && ex.type === "swimming") s += 8;
  if (profile.goal === "general-fitness") s += ex.type === "strength" ? 2 : 1;
  return s;
}

function pickExercises(profile, count) {
  const ranked = EXERCISES.map((e) => ({ e, s: scoreExercise(e, profile) }))
    .filter((x) => x.s > -1000)
    .sort((a, b) => b.s - a.s);
  // diversify muscles: greedy
  const picked = [];
  const usedMuscles = new Set();
  for (const { e } of ranked) {
    if (picked.length >= count) break;
    const overlap = e.muscles.filter((m) => usedMuscles.has(m)).length;
    if (picked.length < 3 || overlap <= 1) {
      picked.push(e);
      e.muscles.forEach((m) => usedMuscles.add(m));
    }
  }
  for (const { e } of ranked) {
    if (picked.length >= count) break;
    if (!picked.includes(e)) picked.push(e);
  }
  return picked;
}

function dose(ex, profile, index) {
  // Returns sets/reps/rest tailored to goal+level
  const lvl = profile.level;
  const base = { beginner: { sets: 2 }, intermediate: { sets: 3 }, advanced: { sets: 4 } }[lvl];
  if (ex.type === "strength") {
    if (profile.goal === "strength") return { sets: lvl === "beginner" ? 3 : 5, reps: "5", restSec: 150, tempo: "controlled", note: "Heavy, full rest" };
    if (profile.goal === "muscle") return { sets: base.sets + 1, reps: "8-12", restSec: 90, tempo: "2-1-2", note: "1-2 reps shy of failure" };
    return { sets: base.sets, reps: ex.id.includes("lunge") || ex.id.includes("squat") ? "10-15" : "10-12", restSec: 60, tempo: "steady" };
  }
  if (ex.type === "hiit") return { sets: 3, reps: "40s on / 20s off", restSec: 60, note: "Tabata-style" };
  if (ex.type === "cardio") {
    if (ex.id === "run-interval") return { sets: 6, reps: "400m", restSec: 90, note: "Fast but repeatable" };
    return { sets: 1, reps: profile.minutes >= 30 ? "20-30 min" : "10-15 min", restSec: 0, note: "Zone 2, nose-breathing" };
  }
  if (ex.type === "core") return { sets: 3, reps: ex.id === "plank" ? "45s" : "12/side", restSec: 45 };
  if (ex.type === "mobility") return { sets: 2, reps: "60s/side", restSec: 15, note: "Easy, breathe" };
  if (ex.type === "swimming") {
    const distances = {
      beginner: ["4 × 50m", "6 × 50m", "4 × 75m"],
      intermediate: ["8 × 50m", "6 × 100m", "4 × 200m"],
      advanced: ["10 × 100m", "8 × 200m", "5 × 300m"],
    };
    return {
      sets: 1,
      reps: distances[lvl][index % distances[lvl].length],
      restSec: profile.level === "beginner" ? 30 : 20,
      note: "Leave the wall smoothly; keep technique consistent",
    };
  }
  return { sets: base.sets, reps: "10", restSec: 60 };
}

function splitFor(profile) {
  const d = profile.daysPerWeek;
  if (d === 1) return ["Technique + Endurance Swim"];
  if (d === 2) return ["Technique Swim", "Endurance Swim"];
  if (d === 3) return ["Technique Swim", "Aerobic Swim", "Interval Swim"];
  if (d === 4) return ["Technique Swim", "Kick + Pull Swim", "Aerobic Swim", "Interval Swim"];
  if (d === 5) return ["Technique Swim", "Endurance Swim", "Kick Swim", "Pull Swim", "Interval Swim"];
  return ["Technique Swim", "Aerobic Swim", "Kick Swim", "Pull Swim", "Tempo Swim", "Interval Swim"];
}

// Maps our workout to Apple HealthKit / WatchOS HKWorkoutActivityType values
function hkActivityType(profile, sessionTitle) {
  const t = (sessionTitle + " " + profile.goal).toLowerCase();
  if (t.includes("swim")) return { hkType: "swimming", hkValue: 82, watchIcon: "figure.pool.swim" };
  if (t.includes("run")) return { hkType: "running", hkValue: 60, watchIcon: "figure.run" };
  if (t.includes("bike") || t.includes("cycle")) return { hkType: "cycling", hkValue: 13, watchIcon: "figure.outdoor.cycle" };
  if (t.includes("row")) return { hkType: "rowing", hkValue: 63, watchIcon: "figure.rower" };
  if (t.includes("condition") || t.includes("hiit") || t.includes("pump")) return { hkType: "highIntensityIntervalTraining", hkValue: 74, watchIcon: "flame" };
  if (t.includes("mobil") || t.includes("stretch") || t.includes("yoga")) return { hkType: "flexibility", hkValue: 67, watchIcon: "figure.flexibility" };
  if (t.includes("core")) return { hkType: "coreTraining", hkValue: 75, watchIcon: "abs" };
  return { hkType: "traditionalStrengthTraining", hkValue: 50, watchIcon: "dumbbell" };
}

export function generateWorkout({ prompt = "", profile: overrides = {}, user = {} } = {}) {
  const profile = parsePrompt(prompt, overrides);
  const split = splitFor(profile);

  // How many swim blocks fit in `minutes`?
  const perSession = Math.min(6, Math.max(3, Math.round(profile.minutes / 10)));

  const sessions = split.map((title, i) => {
    // rotate goal emphasis slightly per day so full week is balanced
    const dayProfile = { ...profile };
    const exercises = pickExercises(dayProfile, perSession).map((ex, idx) => ({
      ...dose(ex, dayProfile, idx),
      id: ex.id,
      name: ex.name,
      muscles: ex.muscles,
      equipment: ex.equipment,
      met: ex.met,
    }));
    const hk = hkActivityType(profile, title);
    const kcal = Math.round(exercises.reduce((a, e) => a + (e.met || 5), 0) * (profile.minutes / 60) * ((user.weightKg || 75) / 60));
    return {
      day: i + 1,
      title,
      estimatedMin: profile.minutes,
      estimatedKcal: kcal,
      hkActivityType: hk.hkType,
      hkActivityValue: hk.hkValue,
      watchIcon: hk.watchIcon,
       warmup: "200m easy swim + 4 × 25m technique drill",
       cooldown: "100m relaxed swim + easy breathing",
      blocks: exercises,
    };
  });

  const reasoning = [
    `Goal detected: ${profile.goal} (${profile.level}, ${profile.daysPerWeek}x${profile.minutes}min).`,
    "Swimming-only mode: every session uses pool-based swim drills or intervals.",
    `Pool requirement: ${profile.equipment.join(", ")}.`,
    `Swim split chosen for ${profile.daysPerWeek}d: ${split.join(" / ")}.`,
    `Distance and rest scale for ${profile.level} swimmers and ${profile.minutes} minutes.`,
    profile.avoid.length ? `Avoid flags noted: ${profile.avoid.join(", ")} — swap any painful move.` : "No injury flags found.",
  ];

  return {
    id: "w_" + Date.now().toString(36),
    createdAt: new Date().toISOString(),
    profile,
    split,
    sessions,
    agentReasoning: reasoning,
    // CloudKit record shape (see cloudkit.js + watchOS app)
    cloudKitRecordType: "ForgeWorkout",
    version: 1,
  };
}
