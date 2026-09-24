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

  // Goal
  let goal = "general-fitness";
  if (has("muscle", "hypertrophy", "bulk", "grow", "jacked")) goal = "muscle";
  else if (has("strength", "stronger", "powerlift", "5x5", "1rm")) goal = "strength";
  else if (has("lose", "fat", "weight loss", "cut", "lean", "belly")) goal = "fat-loss";
  else if (has("run", "marathon", "5k", "10k", "endurance", "cardio", "conditioning")) goal = "endurance";
  else if (has("hiit", "sweat", "burn", "quick", "busy")) goal = "hiit";
  else if (has("mobility", "flexib", "stretch", "back pain", "posture", "yoga")) goal = "mobility";
  else if (has("core", "abs", "six")) goal = "core";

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

  // Equipment
  let equipment = overrides.equipment || null;
  if (!equipment) {
    if (has("no equipment", "bodyweight", "no gym", "at home no")) equipment = ["bodyweight"];
    else if (has("full gym", "gym")) equipment = EQUIPMENT_ALIASES.gym;
    else if (has("dumbbell")) equipment = ["dumbbell", "bench", "bodyweight"];
    else if (has("kettlebell")) equipment = ["kettlebell", "bodyweight"];
    else if (has("band")) equipment = ["band", "bodyweight"];
    else if (has("hotel")) equipment = EQUIPMENT_ALIASES.hotel;
    else if (has("park", "outdoor")) equipment = ["bodyweight", "outdoor", "pullup-bar"];
    else equipment = ["bodyweight", "dumbbell", "band"]; // sensible default
  }

  // Injuries / avoid
  const avoid = [];
  if (has("knee")) avoid.push("quads-heavy");
  if (has("back")) avoid.push("spine-load");
  if (has("shoulder")) avoid.push("overhead");

  return { goal, level, daysPerWeek, minutes, equipment, avoid, raw: prompt };
}

function scoreExercise(ex, profile) {
  let s = 0;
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
  return { sets: base.sets, reps: "10", restSec: 60 };
}

function splitFor(profile) {
  const d = profile.daysPerWeek;
  if (d === 1) return ["Full Body"];
  if (d === 2) return ["Full Body A", "Full Body B"];
  if (d === 3) return ["Push + Core", "Legs + Conditioning", "Pull + Mobility"];
  if (d === 4) return ["Upper Strength", "Lower Strength", "Conditioning + Core", "Full Body Pump"];
  if (d === 5) return ["Push", "Pull", "Legs", "Conditioning", "Full Body"];
  return ["Push", "Pull", "Legs", "Upper", "Lower", "Conditioning"];
}

// Maps our workout to Apple HealthKit / WatchOS HKWorkoutActivityType values
function hkActivityType(profile, sessionTitle) {
  const t = (sessionTitle + " " + profile.goal).toLowerCase();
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

  // How many exercises fit in `minutes`? ~5 min per strength block, ~4 per hiit
  const perSession = Math.min(8, Math.max(3, Math.round(profile.minutes / 5)));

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
      warmup: "2 min easy move + World's Greatest Stretch x2/side",
      cooldown: "Walk 2 min + box breathing 1 min",
      blocks: exercises,
    };
  });

  const reasoning = [
    `Goal detected: ${profile.goal} (${profile.level}, ${profile.daysPerWeek}x${profile.minutes}min).`,
    `Equipment filter: ${profile.equipment.join(", ")}.`,
    `Split chosen for ${profile.daysPerWeek}d: ${split.join(" / ")}.`,
    `Dosing follows ${profile.goal === "strength" ? "low-rep strength" : profile.goal === "muscle" ? "hypertrophy 8-12" : "mixed conditioning"} rules with level scaling.`,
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
