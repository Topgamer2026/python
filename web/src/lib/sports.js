// Sports catalog — shared by the deterministic planner, prompt validation and
// the web UI. Every sport is fully supported: it has its own session split,
// warm-up/cool-down, interval library, HealthKit/FIT/Apple-workout mapping and
// keyword set used to check that a prompt matches the selected sport.
//
// The browser build imports an identical copy from web/src/lib/sports.js.
import { EQUIPMENT_ALIASES } from "./exerciseDb.js";
// Extra sports live in their own modules so they can be added independently.
import walking from "./sports/walking.js";
import yoga from "./sports/yoga.js";
import hiit from "./sports/hiit.js";
import pilates from "./sports/pilates.js";
import triathlon from "./sports/triathlon.js";
import kayaking from "./sports/kayaking.js";

const byLevel = (beginner, intermediate, advanced) => ({ beginner, intermediate, advanced });

export const SPORTS = [
  {
    id: "swimming",
    label: "Swimming",
    icon: "🏊",
    tagline: "Stroke technique, endurance & interval sets",
    hk: { hkActivityType: "swimming", hkActivityValue: 82, watchIcon: "figure.pool.swim" },
    activity: "swimming",
    location: "indoor",
    fit: { sport: "swimming", subSport: "lapSwimming" },
    equipment: ["pool"],
    keywords: [
      "swim", "swims", "swimmer", "swimming", "pool", "freestyle", "front crawl",
      "backstroke", "breaststroke", "butterfly", "lap", "laps", "kickboard",
      "pull buoy", "goggles", "yards", "yard", "yd",
    ],
    samplePrompts: [
      "3 swim days, freestyle endurance, 30 min",
      "2 swim days, technique drills, 45 min",
      "4 swim days, interval sets, 60 min",
    ],
    splits: {
      1: ["Technique + Endurance Swim"],
      2: ["Technique Swim", "Endurance Swim"],
      3: ["Technique Swim", "Aerobic Swim", "Interval Swim"],
      4: ["Technique Swim", "Kick + Pull Swim", "Aerobic Swim", "Interval Swim"],
      5: ["Technique Swim", "Endurance Swim", "Kick Swim", "Pull Swim", "Interval Swim"],
      6: ["Technique Swim", "Aerobic Swim", "Kick Swim", "Pull Swim", "Tempo Swim", "Interval Swim"],
    },
    warmup: "200m easy swim + 4 × 25m technique drill",
    cooldown: "100m relaxed swim + easy breathing",
    blocks: [], // swimming uses the calibrated swim exercise database in agent.js
  },
  {
    id: "running",
    label: "Running",
    icon: "🏃",
    tagline: "Easy miles, tempo runs & speed work",
    hk: { hkActivityType: "running", hkActivityValue: 60, watchIcon: "figure.run" },
    activity: "running",
    location: "outdoor",
    fit: { sport: "running", subSport: "street" },
    equipment: ["none", "outdoor"],
    keywords: [
      "run", "runs", "runner", "running", "jog", "jogging", "mile", "miles",
      "5k", "10k", "half marathon", "marathon", "tempo run", "treadmill",
      "trail", "pace", "strides", "fartlek",
    ],
    samplePrompts: [
      "3 run days, aerobic endurance, 30 min",
      "2 run days, 400m intervals, 45 min",
      "4 run days, tempo and hill repeats, 60 min",
    ],
    splits: {
      1: ["Easy Run + Strides"],
      2: ["Easy Aerobic Run", "Interval Run"],
      3: ["Easy Run", "Tempo Run", "Long Run"],
      4: ["Easy Run", "Hill Repeats", "Tempo Run", "Long Run"],
      5: ["Recovery Run", "Easy Run", "Hill Repeats", "Tempo Run", "Long Run"],
      6: ["Recovery Run", "Easy Run", "Hill Repeats", "Tempo Run", "Fartlek", "Long Run"],
    },
    warmup: "5 min easy jog + dynamic stretches",
    cooldown: "5 min easy walk + static stretches",
    blocks: [
      { name: "Easy Aerobic Run", focus: "endurance", reps: byLevel("20 min easy", "30 min easy", "45 min easy"), restSec: 0, met: 8, note: "Nose-breathing, conversational pace" },
      { name: "Long Run", focus: "endurance", reps: byLevel("30 min steady", "60 min steady", "90 min steady"), restSec: 0, met: 8, note: "Build volume gradually" },
      { name: "400m Repeats", focus: "interval", reps: byLevel("4 × 400m", "6 × 400m", "8 × 400m"), restSec: 90, met: 10, note: "Fast but repeatable" },
      { name: "Hill Repeats", focus: "interval", reps: byLevel("4 × 60s hill", "6 × 90s hill", "8 × 2min hill"), restSec: 90, met: 11, note: "Drive with the arms, jog down" },
      { name: "Tempo Run", focus: "tempo", reps: byLevel("10 min tempo", "20 min tempo", "2 × 15 min tempo"), restSec: 180, met: 10, note: "Comfortably hard" },
      { name: "Strides", focus: "speed", reps: byLevel("4 × 20s", "6 × 20s", "8 × 30s"), restSec: 30, met: 11, note: "Relaxed, full speed" },
      { name: "Recovery Jog", focus: "recovery", reps: byLevel("10 min jog", "15 min jog", "20 min jog"), restSec: 0, met: 6, note: "Very easy, aid recovery" },
      { name: "Fartlek", focus: "mixed", reps: byLevel("6 × 1min fast", "8 × 1min fast", "10 × 2min fast"), restSec: 60, met: 10, note: "Alternate fast and easy" },
    ],
  },
  {
    id: "cycling",
    label: "Cycling",
    icon: "🚴",
    tagline: "Zone 2 rides, tempo & sprint intervals",
    hk: { hkActivityType: "cycling", hkActivityValue: 13, watchIcon: "figure.outdoor.cycle" },
    activity: "cycling",
    location: "outdoor",
    fit: { sport: "cycling", subSport: "road" },
    equipment: ["bike"],
    keywords: [
      "bike", "bikes", "biking", "bicycle", "cycle", "cycling", "cyclist",
      "ride", "riding", "spin", "spinning", "peloton", "cadence",
      "climb", "climbs", "tour",
    ],
    samplePrompts: [
      "3 cycling days, zone 2 endurance, 45 min",
      "2 cycling days, 4 min intervals, 60 min",
      "4 cycling days, tempo and sprints, 40 min",
    ],
    splits: {
      1: ["Endurance Ride"],
      2: ["Easy Spin", "Interval Ride"],
      3: ["Endurance Ride", "Tempo Ride", "Interval Ride"],
      4: ["Recovery Spin", "Endurance Ride", "Tempo Ride", "Interval Ride"],
      5: ["Recovery Spin", "Endurance Ride", "Climb Ride", "Tempo Ride", "Interval Ride"],
      6: ["Recovery Spin", "Endurance Ride", "Climb Ride", "Tempo Ride", "Sprint Ride", "Long Ride"],
    },
    warmup: "10 min easy spin",
    cooldown: "10 min easy spin + light stretch",
    blocks: [
      { name: "Zone 2 Endurance", focus: "endurance", reps: byLevel("40 min steady", "60 min steady", "90 min steady"), restSec: 0, met: 7.5, note: "Keep the effort conversational" },
      { name: "Long Ride", focus: "endurance", reps: byLevel("60 min steady", "90 min steady", "120 min steady"), restSec: 0, met: 7, note: "Pace yourself for the full duration" },
      { name: "4 min Intervals", focus: "interval", reps: byLevel("3 × 4min", "4 × 4min", "5 × 4min"), restSec: 180, met: 11, note: "Hard but controlled" },
      { name: "Sprint Intervals", focus: "speed", reps: byLevel("6 × 30s", "8 × 30s", "10 × 30s"), restSec: 60, met: 12, note: "All out, then recover fully" },
      { name: "Climb Repeats", focus: "interval", reps: byLevel("4 × 3min climb", "5 × 4min climb", "6 × 5min climb"), restSec: 180, met: 10, note: "Steady seated effort" },
      { name: "Tempo Ride", focus: "tempo", reps: byLevel("15 min tempo", "25 min tempo", "2 × 20 min tempo"), restSec: 180, met: 9, note: "Sustained, comfortably hard" },
      { name: "Recovery Spin", focus: "recovery", reps: byLevel("15 min easy", "20 min easy", "30 min easy"), restSec: 0, met: 5, note: "High cadence, low resistance" },
      { name: "Cadence Drills", focus: "technique", reps: byLevel("4 × 2min", "5 × 2min", "6 × 2min"), restSec: 60, met: 7, note: "Spin smoothly at higher cadence" },
    ],
  },
  {
    id: "rowing",
    label: "Rowing",
    icon: "🚣",
    tagline: "Steady state rows & distance repeats",
    hk: { hkActivityType: "rowing", hkActivityValue: 63, watchIcon: "figure.rower" },
    activity: "rowing",
    location: "indoor",
    fit: { sport: "rowing", subSport: "indoorRowing" },
    equipment: ["rower"],
    keywords: [
      "row", "rows", "rower", "rowing", "erg", "ergometer", "concept2",
      "500m", "1000m", "2k", "stroke rate", "damper",
    ],
    samplePrompts: [
      "3 rowing days, steady state endurance, 30 min",
      "2 rowing days, 500m repeats, 45 min",
      "4 rowing days, 1000m intervals, 40 min",
    ],
    splits: {
      1: ["Technique + Steady Row"],
      2: ["Steady State Row", "Interval Row"],
      3: ["Steady State Row", "Pyramid Row", "Interval Row"],
      4: ["Recovery Row", "Steady State Row", "Pyramid Row", "Interval Row"],
      5: ["Recovery Row", "Steady State Row", "Technique Row", "Pyramid Row", "Interval Row"],
      6: ["Recovery Row", "Steady State Row", "Technique Row", "Pyramid Row", "Sprint Row", "Long Row"],
    },
    warmup: "5 min light row + hip and shoulder mobility",
    cooldown: "5 min light row + easy stretch",
    blocks: [
      { name: "Steady State Row", focus: "endurance", reps: byLevel("20 min steady", "30 min steady", "45 min steady"), restSec: 0, met: 8, note: "Smooth, consistent strokes" },
      { name: "Long Row", focus: "endurance", reps: byLevel("30 min steady", "45 min steady", "60 min steady"), restSec: 0, met: 8, note: "Settle into a rhythm" },
      { name: "500m Repeats", focus: "interval", reps: byLevel("2 × 500m", "4 × 500m", "6 × 500m"), restSec: 120, met: 10, note: "Strong, even splits" },
      { name: "1000m Repeats", focus: "interval", reps: byLevel("2 × 1000m", "3 × 1000m", "4 × 1000m"), restSec: 180, met: 10, note: "Controlled race pace" },
      { name: "Pyramid Row", focus: "mixed", reps: byLevel("3 × 250m", "3 × 500m", "3 × 750m"), restSec: 90, met: 10, note: "Build distance each repeat" },
      { name: "Sprint Intervals", focus: "speed", reps: byLevel("6 × 100m", "8 × 100m", "10 × 100m"), restSec: 60, met: 12, note: "Explosive with full recovery" },
      { name: "Recovery Row", focus: "recovery", reps: byLevel("10 min light", "15 min light", "20 min light"), restSec: 0, met: 5, note: "Keep it very light" },
      { name: "Technique Drill", focus: "technique", reps: byLevel("4 × 2min drill", "5 × 2min drill", "6 × 2min drill"), restSec: 60, met: 5, note: "Focus on catch and drive" },
    ],
  },
  {
    id: "strength",
    label: "Strength",
    icon: "🏋️",
    tagline: "Gym sessions, lifting splits & core work",
    hk: { hkActivityType: "traditionalStrengthTraining", hkActivityValue: 50, watchIcon: "dumbbell" },
    activity: "functionalStrengthTraining",
    location: "indoor",
    fit: { sport: "training", subSport: "strengthTraining" },
    equipment: ["dumbbell", "barbell", "bodyweight"],
    keywords: [
      "strength", "lifting", "lift", "lifts", "gym", "dumbbell", "dumbbells",
      "barbell", "bench", "squat", "squats", "deadlift", "deadlifts", "press",
      "pull-up", "pullups", "push-up", "pushups", "plank", " hypertrophy",
      "muscle", "bodyweight", "kettlebell",
    ],
    samplePrompts: [
      "3 strength days, full body, 45 min",
      "2 gym days, upper and lower split, 60 min",
      "4 strength days, hypertrophy, 50 min",
    ],
    splits: {
      1: ["Full Body Strength"],
      2: ["Upper Body", "Lower Body"],
      3: ["Full Body A", "Upper Body", "Lower Body"],
      4: ["Upper Body", "Lower Body", "Full Body", "Core + Mobility"],
      5: ["Upper Push", "Lower Body", "Upper Pull", "Full Body", "Core + Mobility"],
      6: ["Upper Push", "Lower Squat", "Upper Pull", "Lower Hinge", "Full Body", "Core + Mobility"],
    },
    warmup: "5 min dynamic mobility + light warm-up sets",
    cooldown: "5 min easy walk + static stretching",
    blocks: [
      { name: "Goblet Squat", focus: "strength", equipment: ["dumbbell", "kettlebell"], reps: byLevel("2 × 10", "3 × 10", "4 × 8"), restSec: 90, met: 6, note: "Depth before load" },
      { name: "One-Arm Dumbbell Row", focus: "strength", equipment: ["dumbbell"], reps: byLevel("2 × 10", "3 × 10", "4 × 8"), restSec: 90, met: 5, note: "Pull with the elbow" },
      { name: "Dumbbell Bench Press", focus: "strength", equipment: ["dumbbell"], reps: byLevel("2 × 10", "3 × 10", "4 × 8"), restSec: 90, met: 5, note: "Control the lowering" },
      { name: "Romanian Deadlift", focus: "strength", equipment: ["dumbbell", "barbell", "kettlebell"], reps: byLevel("2 × 10", "3 × 10", "4 × 8"), restSec: 90, met: 6, note: "Hinge at the hips" },
      { name: "Standing Shoulder Press", focus: "strength", equipment: ["dumbbell", "barbell"], reps: byLevel("2 × 10", "3 × 10", "4 × 8"), restSec: 90, met: 5.5, note: "Avoid arching the lower back" },
      { name: "Walking Lunges", focus: "strength", equipment: ["bodyweight"], reps: byLevel("2 × 10", "3 × 12", "4 × 12"), restSec: 75, met: 6.5, note: "Step long, torso upright" },
      { name: "Plank", focus: "core", equipment: ["bodyweight"], reps: byLevel("3 × 30s", "3 × 45s", "3 × 60s"), restSec: 45, met: 3.5, note: "Brace the core" },
      { name: "Dead Bug", focus: "core", equipment: ["bodyweight"], reps: byLevel("2 × 10", "3 × 12", "3 × 15"), restSec: 45, met: 3, note: "Slow and controlled" },
      { name: "Air Squat", focus: "strength", equipment: ["bodyweight"], reps: byLevel("2 × 12", "3 × 15", "4 × 15"), restSec: 60, met: 5, note: "Bodyweight squat — no equipment needed, sit deep and drive through the heels" },
      { name: "Push-Up", focus: "strength", equipment: ["bodyweight"], reps: byLevel("2 × 8", "3 × 12", "4 × 15"), restSec: 60, met: 6, note: "Bodyweight pressing — keep a straight line" },
      { name: "Glute Bridge", focus: "strength", equipment: ["bodyweight"], reps: byLevel("2 × 12", "3 × 15", "4 × 15"), restSec: 45, met: 4, note: "Bodyweight hip hinge — pause at the top" },
      { name: "Reverse Lunge", focus: "strength", equipment: ["bodyweight"], reps: byLevel("2 × 8/side", "3 × 10/side", "4 × 12/side"), restSec: 60, met: 5.5, note: "Bodyweight single-leg work — step back softly" },
    ],
  },
  walking,
  yoga,
  hiit,
  pilates,
  triathlon,
  kayaking,
];

export function getSport(id) {
  const clean = String(id || "").toLowerCase().trim();
  return SPORTS.find((s) => s.id === clean) || SPORTS[0];
}

export function publicSports() {
  return SPORTS.map(({ id, label, icon, tagline, samplePrompts }) => ({
    id, label, icon, tagline, samplePrompts,
  }));
}

// ---------- prompt ↔ sport matching ----------
function words(text) {
  return ` ${String(text || "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim()} `;
}

// Stable, catalog-order tie-break for sports with the same score.
const SPORT_ORDER = new Map(SPORTS.map((sport, index) => [sport.id, index]));
const byScore = (a, b) => b[1] - a[1] || SPORT_ORDER.get(a[0]) - SPORT_ORDER.get(b[0]);

// Apostrophes fold into the word ("don't" -> "dont") so negation survives
// tokenisation. Commas and contrast words such as "but" break a clause so
// "no running, just swim" does not also negate "swim". "just"/"only"/"also"
// stay as words: after a negation they signal an affirmative contrast
// ("not just swimming but also running"), handled by negatedNearby().
const CLAUSE_BREAK = "clausebreak";
function promptWords(text) {
  return ` ${String(text || "").toLowerCase()
    .replace(/[,;.!?]|\b(?:but|instead|rather|except|however|though)\b/g, ` ${CLAUSE_BREAK} `)
    .replace(/['’]/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim()} `;
}

const NEGATIONS = ["no", "not", "avoid", "without", "dont", "cant", "cannot", "skip", "never", "wont"];
const NEGATION_RE = new RegExp(`\\b(?:${NEGATIONS.join("|")})\\b`);
const WARMUP_RE = /\b(easy|light|recovery|warmup|warm up|cooldown|cool down|after|before)\b/;

// Look back a few words for a negation, never crossing a clause boundary:
// "I do not want to row" rules out rowing, "no running but swim" does not.
function nearby(text, count) {
  const recent = text.trim().split(/\s+/).slice(-count);
  const pivot = recent.lastIndexOf(CLAUSE_BREAK);
  return (pivot >= 0 ? recent.slice(pivot + 1) : recent).join(" ");
}

// Only suppress a keyword when a nearby negation actually rules it out.
// "not just swimming", "not only yoga" and "not also running" are affirmative
// contrasts, so the negation must not disqualify the named sport.
function negatedNearby(prefix, count = 6) {
  const recent = nearby(prefix, count);
  if (!NEGATION_RE.test(recent)) return false;
  if (/\b(?:just|only|also)\b/.test(recent)) return false;
  return true;
}

// Context words break ties for exercises shared by more than one sport
// (currently "plank", owned by strength): gym/lift language means strength,
// tabata/cardio language means HIIT. The small bonus only nudges prompts that
// already name one of those sports.
const CONTEXT_BONUS = {
  strength: ["gym", "lift", "lifting", "lifts", "dumbbell", "dumbbells", "barbell", "bench", "squat", "squats", "deadlift", "deadlifts"],
  hiit: ["hiit", "tabata", "cardio", "circuit", "circuits", "crossfit", "metcon", "burpee", "burpees", "interval", "intervals"],
};

function analyzePrompt(text) {
  const t = promptWords(text);
  const scores = {};
  const negated = {};
  // An explicit sport name ("hiit", "Pilates", "yoga", ...) is a stronger
  // signal than shared drill words such as "plank" or "core". Collect those
  // sports here and lift them above every keyword-only match below.
  const explicit = new Set();
  for (const sport of SPORTS) {
    let score = 0;
    const ruledOut = new Set();
    for (const label of [sport.id, sport.label.toLowerCase()]) {
      const l = words(label).trim();
      if (!l) continue;
      let at = t.indexOf(` ${l} `);
      while (at >= 0) {
        const prefix = t.slice(0, at);
        if (!negatedNearby(prefix) && !WARMUP_RE.test(nearby(prefix, 3))) {
          explicit.add(sport.id);
          break;
        }
        at = t.indexOf(` ${l} `, at + 1);
      }
    }
    for (const keyword of sport.keywords) {
      const k = words(keyword).trim();
      if (!k) continue;
      const at = t.indexOf(` ${k} `);
      if (at < 0) continue;
      const prefix = t.slice(0, at);
      // A negated keyword is remembered: it is not a match, and it must not
      // turn into a generic accept when the selected sport is the one ruled out.
      if (negatedNearby(prefix)) { ruledOut.add(k); continue; }
      // "easy walk cooldown" / "run warmup" describe a warm-up, not the sport.
      if (WARMUP_RE.test(nearby(prefix, 3))) continue;
      score += k.includes(" ") ? 3 : 1;
    }
    // The bonus only nudges prompts that already name the sport positively;
    // otherwise "avoid dumbbells" would still score for strength.
    if (score > 0 && CONTEXT_BONUS[sport.id]?.some((word) => t.includes(` ${word} `))) score += 1;
    scores[sport.id] = score;
    negated[sport.id] = ruledOut;
  }
  // A swim + bike + run list is one multisport session, not three unrelated
  // prompts. The disciplines already scored individually; this bonus makes
  // triathlon the detectable sport without duplicating any keywords.
  if (["swimming", "cycling", "running"].every((id) => scores[id] > 0)) scores.triathlon += 5;
  // Named sports outrank all keyword-only matches. Multiple explicit names
  // stay tied ("not just swimming but also running") so the prompt validates
  // for either discipline instead of silently dropping one of them.
  if (explicit.size) {
    const highest = Math.max(...Object.values(scores));
    for (const id of explicit) scores[id] = highest + 2;
  }
  return { scores, negated, text: t };
}

export function sportScores(text) {
  return analyzePrompt(text).scores;
}

export function detectSport(text) {
  const scores = sportScores(text);
  const ranked = Object.entries(scores).sort(byScore);
  return ranked[0]?.[1] > 0 ? ranked[0][0] : null;
}

// Incidental words ("press play", "core values", "trail mix", "tour") are not
// workout requests. Only a number, a training verb, an explicit sport label or
// an explicit exclusion makes keyword matches meaningful enough to reject.
const WORKOUT_TERMS = /\b(?:train|training|trainer|workout|work out|exercis(?:e|es|ing)|session|sessions|practice|drill|drills|interval|intervals|repeat|repeats|lap|laps|sprint|sprints|race|racing|program|routine|plan|fitness|swim|swims|swimming|run|runs|running|jog|jogging|bike|bikes|biking|bicycle|cycle|cycling|ride|riding|spin|spinning|row|rows|rowing|walk|walks|walking|hike|hikes|hiking|yoga|pilates|hiit|kayak|kayaking|paddle|paddling|lift|lifting|strength|cardio|conditioning|brick|transition)\b/i;

function hasWorkoutContext(text, t) {
  if (/\d/.test(String(text || ""))) return true;
  if (WORKOUT_TERMS.test(t)) return true;
  if (NEGATION_RE.test(t)) return true;
  return SPORTS.some((sport) => t.includes(` ${sport.label.toLowerCase()} `) || t.includes(` ${sport.id} `));
}

const GOAL_WORDS = {
  endurance: ["endurance", "aerobic", "steady", "zone 2", "base", "long", "volume"],
  interval: ["interval", "intervals", "repeats", "400m", "500m", "1000m", "fartlek", "speed", "sprint", "hill"],
  tempo: ["tempo", "threshold", "race pace"],
  technique: ["technique", "form", "drill", "drills", "stroke", "cadence"],
  strength: ["strength", "muscle", "hypertrophy", "full body", "upper", "lower", "lift", "gym"],
  recovery: ["recovery", "easy", "light", "restorative"],
};

const COUNT_WORDS = {
  once: 1, twice: 2, thrice: 3,
  one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7,
};

function daysFromPrompt(text) {
  const t = String(text || "").toLowerCase().replaceAll("×", "x");
  // Same tolerant shape as parsePrompt: a number, up to two intervening words
  // (usually the sport and a qualifier), then "day"/"days".
  let m = t.match(/\b(\d{1,3})\s*(?:[a-z]+\s+){0,2}days?\b/);
  if (m) return parseInt(m[1], 10);
  m = t.match(/\b(once|twice|thrice|one|two|three|four|five|six|seven)\s*days?\b/);
  if (m) return COUNT_WORDS[m[1]];
  // "3x per week", "2 x week", "3 times a week", "twice a week", "once a week".
  m = t.match(/\b(\d{1,3}|once|twice|thrice|one|two|three|four|five|six|seven)\s*(?:x\s*)?(?:times?|sessions?)?\s*(?:per\s*|a\s*|each\s*)?week\b/);
  if (m) return /^\d+$/.test(m[1]) ? parseInt(m[1], 10) : COUNT_WORDS[m[1]];
  if (/\b(every|each)\s+day\b|\b(everyday|daily)\b/.test(t)) return 7; // clamped to 1..6 below
  return null;
}

export function extractIntent(prompt = "") {
  const t = String(prompt).toLowerCase().replaceAll("×", "x");
  const parsedDays = daysFromPrompt(t);
  const minMatch = t.match(/\b(\d{1,4})\s*(?:min|minutes)\b/);
  const level = /\b(advanced|experienced|athlete)\b/.test(t) ? "advanced"
    : /\b(intermediate|some experience)\b/.test(t) ? "intermediate"
      : /\b(beginner|new to|just started)\b/.test(t) ? "beginner" : null;
  let goal = null;
  for (const [name, terms] of Object.entries(GOAL_WORDS)) {
    if (terms.some((term) => new RegExp(`\\b${term}\\b`).test(t))) { goal = name; break; }
  }
  return {
    days: parsedDays === null ? 3 : Math.min(6, Math.max(1, parsedDays)),
    minutes: minMatch ? Math.min(90, Math.max(10, parseInt(minMatch[1], 10))) : 30,
    level,
    goal,
  };
}

export function suggestedPrompts(sportId, prompt = "") {
  const sport = getSport(sportId);
  const { days, minutes, level, goal } = extractIntent(prompt);
  const primary = goal || "endurance";
  const secondary = primary === "endurance" ? "interval" : "endurance";
  const suffix = level ? `, ${level}` : "";
  return [
    `${days} ${sport.label.toLowerCase()} days, ${primary} focus, ${minutes} min${suffix}`,
    `${days} ${sport.label.toLowerCase()} days, ${secondary} focus, ${minutes} min${suffix}`,
  ];
}

// A prompt "works" for the selected sport when it is generic or naming that
// sport. If it clearly names a different sport we explain why and hand the UI
// a switch option plus rewritten prompts for the selected sport.
export function validatePromptForSport(prompt = "", sportId = "swimming") {
  const sport = getSport(sportId);
  const { scores, negated, text } = analyzePrompt(prompt);
  const contextual = hasWorkoutContext(prompt, text);
  // A generic sentence is not a mismatch for any sport, even if it happens to
  // contain a word like "press" or "trail".
  const ranked = Object.entries(contextual ? scores : {})
    .filter(([, v]) => v > 0).sort(byScore);
  const top = ranked[0]?.[1] || 0;
  const ruledOut = (negated[sport.id]?.size || 0) > 0 && !scores[sport.id];
  const multiSport = contextual
    && ["swimming", "cycling", "running"].filter((id) => scores[id] > 0).length >= 2;
  const acceptable = !ruledOut && (
    ranked.length === 0
    || (scores[sport.id] === top && top > 0)
    // A two-discipline request is also valid for a triathlon plan.
    || (sport.id === "triathlon" && multiSport)
  );
  if (acceptable) {
    return { ok: true, sport: sport.id, detectedSport: ranked[0]?.[0] || null };
  }
  // When the selected sport was explicitly ruled out and no other sport was
  // named, offer a neutral sport that the same prompt does not exclude.
  const fallback = SPORTS.find((s) => s.id !== sport.id && !(negated[s.id]?.size))?.id || SPORTS[0].id;
  const other = getSport(ranked[0]?.[0] || fallback);
  const alternatives = suggestedPrompts(sport.id, prompt);
  const reason = ruledOut && !ranked.length
    ? `That request rules out ${sport.label.toLowerCase()}, but ${sport.label} is selected. I can switch sports, or keep ${sport.label} and use one of these prompts instead.`
    : `That request sounds like ${other.label.toLowerCase()}, but ${sport.label} is selected. I can switch sports, or keep ${sport.label} and use one of these prompts instead.`;
  return {
    ok: false,
    sport: sport.id,
    detectedSport: other.id,
    reason,
    choices: [
      { type: "switch", sportId: other.id, label: `Switch to ${other.label} and build it`, prompt: String(prompt) },
      ...alternatives.map((text) => ({ type: "prompt", label: text, prompt: text })),
    ],
  };
}

// ---------- deterministic plan building helpers ----------
export function focusFromTitle(title = "") {
  const t = String(title).toLowerCase();
  if (/technique|form|drill|stroke|alignment|transition|posture|balance/.test(t)) return "technique";
  if (/interval|sprint|hill|fartlek|speed|repeat|pyramid|climb/.test(t)) return "interval";
  if (/tempo|threshold|race/.test(t)) return "tempo";
  if (/long|endurance|aerobic|steady|zone 2/.test(t)) return "endurance";
  if (/recovery|easy|light|brick/.test(t)) return "recovery";
  if (/core|mobility/.test(t)) return "core";
  if (/upper|lower|push|pull|squat|hinge|full body|strength/.test(t)) return "strength";
  return "mixed";
}

export const AVOID_TAGS = {
  knee: ["quads-heavy", "knee", "squat", "lunge", "hill", "jump"],
  back: ["spine-load", "spine", "back", "deadlift", "hinge"],
  shoulder: ["overhead", "shoulder", "press", "plank"],
  wrist: ["grip", "wrist"],
};

export function expandEquipment(input = [], sport = null) {
  const raw = Array.isArray(input) ? input : String(input || "").split(",");
  const out = [];
  for (const value of raw) {
    const key = String(value).trim().toLowerCase();
    if (!key) continue;
    const mapped = EQUIPMENT_ALIASES[key];
    if (mapped) out.push(...mapped);
    else out.push(key);
  }
  if (!out.length && sport) out.push(...sport.equipment);
  return [...new Set(out)];
}

function setsOf(reps = "") {
  const m = String(reps).match(/^\s*(\d+)\s*[x×]\s*/);
  return m ? parseInt(m[1], 10) : 1;
}

// Rough duration (minutes) of one block, used only to fit a session to its
// budget. Distances use a sport pace (swim ≈ 50 m/min, so "4 × 50m" ≈ 4 min),
// time tokens are used directly, and unparseable reps default to 5 minutes.
const PACE_M_PER_MIN = {
  swimming: 50, running: 200, cycling: 250, rowing: 150,
  walking: 100, kayaking: 80, triathlon: 100,
};

function paceFor(sport) {
  const id = typeof sport === "string" ? sport : sport?.id || "swimming";
  return PACE_M_PER_MIN[id] || 100;
}

export function blockMinutes(reps = "", restSec = 0, sport = null) {
  const text = String(reps || "").toLowerCase().replaceAll("×", "x");
  const m = text.match(/^\s*(\d+(?:\.\d+)?)\s*x\s*(.+)$/);
  const sets = Math.max(1, m ? parseFloat(m[1]) : 1);
  const body = m ? m[2] : text;
  const min = body.match(/(\d+(?:\.\d+)?)\s*min(?:ute)?s?\b/);
  const sec = body.match(/(\d+(?:\.\d+)?)\s*(?:sec(?:onds?)?|s)\b/);
  const meters = body.match(/(\d+(?:\.\d+)?)\s*(?:met(?:er|ers)?|yds?|yards?|m)\b/);
  let per = 1;
  if (min) per = parseFloat(min[1]);
  else if (sec) per = parseFloat(sec[1]) / 60;
  else if (meters) per = Math.max(0.25, parseFloat(meters[1]) / paceFor(sport));
  else if (!m) per = 5; // no usable prescription: assume a short set
  const rest = Math.max(0, Number(restSec) || 0) / 60;
  const total = sets * per + Math.max(0, sets - 1) * rest;
  return Number.isFinite(total) && total > 0 ? Math.round(total * 100) / 100 : 5;
}

// Shrink a time-based set to fit the session budget instead of skipping it.
function scaleToBudget(reps, restSec, budget) {
  const m = String(reps).match(/^(\d+)\s*[x×]\s*(.+)$/i);
  const sets = m ? parseInt(m[1], 10) : 1;
  const body = (m ? m[2] : String(reps)).toLowerCase();
  const minMatch = body.match(/(\d+(?:\.\d+)?)\s*min/);
  const secMatch = body.match(/(\d+(?:\.\d+)?)\s*s\b/);
  if (!minMatch && !secMatch) return String(reps);
  const per = minMatch ? parseFloat(minMatch[1]) : parseFloat(secMatch[1]) / 60;
  const original = minMatch ? minMatch[0] : secMatch[0];
  const n = sets > 1 ? Math.max(1, Math.min(sets, Math.floor(budget / per))) : 1;
  const value = minMatch ? Math.max(1, Math.floor(budget / n)) : Math.max(5, Math.floor((budget / n) * 60));
  const scaled = body.replace(original, `${value}${minMatch ? "min" : "s"}`);
  return n > 1 ? `${n} × ${scaled}` : scaled;
}

function textMinutes(text = "") {
  const m = String(text).match(/(\d+)\s*min/);
  if (m) return parseInt(m[1], 10);
  const d = String(text).match(/(\d+)\s*m\b/);
  return d ? Math.max(2, Math.round(parseInt(d[1], 10) / 100)) : 3;
}

// Shrink one prescription while keeping its unit ("× 50m" stays metres,
// "min" stays minutes). Counts and time tokens shrink first; distance numbers
// are only touched as a last resort. Returns true when something changed.
function shrinkRepetition(block, allowDistance = false) {
  const reps = String(block.reps || "");
  const counted = reps.match(/^(\d+(?:\.\d+)?)\s*([x×])\s*(.+)$/i);
  const body = counted ? counted[3] : reps;
  if (counted) {
    const n = Math.floor(parseFloat(counted[1]));
    if (n > 1) {
      block.reps = reps.replace(counted[1], String(n - 1));
      block.sets = Math.max(1, (Number(block.sets) || n) - 1);
      return true;
    }
  }
  const min = body.match(/(\d+(?:\.\d+)?)\s*min(?:ute)?s?\b/i);
  const sec = min ? null : body.match(/(\d+(?:\.\d+)?)\s*(?:sec(?:onds?)?|s)\b/i);
  const token = min || sec;
  if (token) {
    const current = parseFloat(token[1]);
    const smaller = min
      ? (current > 20 ? Math.round(current * 0.6) : current > 10 ? current - 5 : current > 3 ? Math.max(3, current - 1) : null)
      : (current > 30 ? Math.round(current * 0.7) : current > 5 ? Math.max(5, current - 5) : null);
    if (smaller !== null && smaller < current) {
      block.reps = reps.replace(token[1], String(smaller));
      return true;
    }
  }
  if (allowDistance) {
    const dist = body.match(/(\d+(?:\.\d+)?)\s*(?:met(?:er|ers)?|yds?|yards?|m)\b/i);
    if (dist) {
      const current = parseFloat(dist[1]);
      if (current > 25) {
        block.reps = reps.replace(dist[1], String(Math.max(25, Math.round(current * 0.7))));
        return true;
      }
    }
  }
  const rest = Number(block.restSec) || 0;
  if (rest > 15) {
    block.restSec = Math.max(15, Math.round(rest / 2));
    return true;
  }
  return false;
}

// Scale or split one prescription until it fits a time budget. Unlike
// scaleToBudget this also shrinks distance repeats (by reducing the leading
// count, then the distance), and never changes the unit of a set.
function fitRepetitionToBudget(block, reps, restSec, budget, sport) {
  let best = { reps, minutes: blockMinutes(reps, restSec, sport) };
  if (best.minutes <= budget) return best;
  const scaled = scaleToBudget(reps, restSec, budget);
  if (scaled !== reps) {
    const minutes = blockMinutes(scaled, restSec, sport);
    if (minutes < best.minutes) best = { reps: scaled, minutes };
    if (best.minutes <= budget) return best;
  }
  const temp = { ...block, reps: best.reps, restSec, sets: setsOf(best.reps) };
  for (let guard = 0; guard < 200 && blockMinutes(temp.reps, temp.restSec, sport) > budget; guard++) {
    if (!shrinkRepetition(temp, true)) break;
  }
  const minutes = blockMinutes(temp.reps, temp.restSec, sport);
  return minutes < best.minutes ? { reps: temp.reps, minutes } : best;
}

function warmCoolMinutes(warmup, cooldown, minutes) {
  // Warm-up/cool-down consume at most 15% of the session each; long catalog
  // defaults otherwise leave no room for actual work in short sessions.
  const cap = Math.max(2, Math.round((Number(minutes) || 30) * 0.15));
  return Math.min(textMinutes(warmup), cap) + Math.min(textMinutes(cooldown), cap);
}

// Fit a session to its time budget. Lowest-priority (last) blocks are dropped
// first; prescriptions are shortened in place, never silently re-unitised.
// Keep three blocks where possible, never fewer than two.
export function fitBlocks(blocks = [], minutes = 30, warmup = "", cooldown = "", sport = null) {
  const list = (Array.isArray(blocks) ? blocks : []).map((b) => ({ ...b }));
  const requested = Math.min(90, Math.max(10, Number(minutes) || 30));
  const fixed = warmCoolMinutes(warmup, cooldown, requested);
  const budget = Math.max(0, requested - fixed);
  const cost = (b) => blockMinutes(b.reps, b.restSec, sport);
  const total = () => list.reduce((sum, b) => sum + cost(b), 0);
  const keep = Math.min(3, list.length);
  const floor = keep;
  let dropped = 0;
  let shortened = 0;

  const shrinkAll = (allowDistance = false) => {
    for (let guard = 0; guard < 300 && total() > budget; guard++) {
      let changed = false;
      for (let i = list.length - 1; i >= 0; i--) {
        if (shrinkRepetition(list[i], allowDistance)) { shortened++; changed = true; break; }
      }
      if (!changed) break;
    }
  };
  while (list.length > keep && total() > budget) { list.pop(); dropped++; }
  shrinkAll();
  while (list.length > floor && total() > budget) { list.pop(); dropped++; }
  shrinkAll();
  shrinkAll(true);

  const estimatedMin = Math.max(10, Math.min(requested, Math.round(fixed + total())));
  const trimmed = dropped > 0 || shortened > 0;
  const note = trimmed
    ? `Duration fitted to ${estimatedMin} min (${requested} min requested): shortened ${shortened} prescription(s)${dropped ? ` and dropped ${dropped} low-priority block(s)` : ""}.`
    : "";
  // The array itself is the result; these helpers are non-enumerable so it
  // still behaves like a plain array in callers and assertions.
  Object.defineProperties(list, {
    blocks: { value: list },
    estimatedMin: { value: estimatedMin },
    trimmed: { value: trimmed },
    note: { value: note },
  });
  return list;
}

// Match an AI block name to a catalog entry so its equipment/muscles/met can
// be taken from the catalog rather than guessed by the model.
export function catalogBlock(name, sport) {
  const key = String(name || "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
  if (!key) return null;
  const blocks = sport?.blocks || [];
  return blocks.find((b) => {
    const candidate = String(b.name).toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
    return candidate === key
      || (candidate.length >= 4 && key.includes(candidate))
      || (key.length >= 4 && candidate.includes(key));
  }) || null;
}

export function blockAllowed(block, profile) {
  const name = String(block.name || "").toLowerCase();
  const avoid = profile.avoid || [];
  if (avoid.includes("knee") && /squat|lunge|hill|step|jump|burpee|stair/.test(name)) return false;
  if (avoid.includes("back") && /deadlift|rdl|hinge|\brow\b/.test(name)) return false;
  if (avoid.includes("shoulder") && /press|overhead|downward dog|plank|push-up/.test(name)) return false;
  if (avoid.includes("wrist") && /\brow|grip|plank|press/.test(name)) return false;
  for (const tag of avoid) {
    const terms = AVOID_TAGS[tag] || [tag];
    if (terms.some((term) => term.length >= 4 && name.includes(term))) return false;
  }
  const eq = expandEquipment(profile.equipment, null);
  // Catalog blocks declare what they need. Bodyweight is always available, so
  // a bodyweight/none profile drops loaded lifts and keeps the bodyweight pool.
  const required = Array.isArray(block.equipment)
    ? block.equipment
    : block.equipment ? [block.equipment] : [];
  if (required.length && !required.some((item) => {
    const key = String(item).toLowerCase();
    return key === "bodyweight" || key === "none" || eq.includes(key);
  })) return false;
  // Backstop for AI-named loaded lifts that carry no catalog metadata.
  const loadedLift = /goblet|romanian|\bdeadlift\b|\bbench\b|shoulder press|overhead press/.test(name);
  if (loadedLift && !eq.some((e) => /dumbbell|barbell|kettlebell|gym/.test(e))) return false;
  if (/dumbbell/.test(name) && !eq.some((e) => /dumbbell|gym/.test(e))) return false;
  if (/barbell/.test(name) && !eq.some((e) => /barbell|gym/.test(e))) return false;
  if (/kettlebell/.test(name) && !eq.includes("kettlebell") && !eq.includes("gym")) return false;
  if (/bike|climb/.test(name) && !eq.some((e) => /bike|outdoor|none|gym/.test(e))) return false;
  if (/rower|erg/.test(name) && !eq.some((e) => /rower|gym|none/.test(e))) return false;
  return true;
}

export function sportBlocks(sport, profile, title, count) {
  if (!sport.blocks.length) return [];
  const focus = focusFromTitle(title);
  const equipment = expandEquipment(profile.equipment, sport);
  const level = profile.level || "intermediate";
  const repsFor = (b) => String(b.reps[level] || b.reps.intermediate);
  const budget = Math.max(5, (profile.minutes || 30) - warmCoolMinutes(sport.warmup, sport.cooldown, profile.minutes || 30));
  const allowed = sport.blocks.filter((b) => blockAllowed(b, profile));
  if (!allowed.length) return [];

  // Focus-matched blocks lead the session. A title with no catalog focus of
  // its own (e.g. "Climb Ride") borrows blocks whose name shares a word with
  // the title; everything else only fills leftover time.
  const titleWords = String(title).toLowerCase().replace(/[^a-z0-9]+/g, " ").split(" ").filter((w) => w.length > 3);
  const matchesTitle = (b) => titleWords.some((w) => b.name.toLowerCase().includes(w));
  const focusBlocks = allowed.filter((b) => b.focus === focus);
  const related = focusBlocks.filter(matchesTitle);
  const leaders = related.length ? [...related, ...focusBlocks.filter((b) => !related.includes(b))]
    : focusBlocks.length ? focusBlocks
      : allowed.filter(matchesTitle);
  const primary = leaders.length ? leaders : allowed;
  const start = (profile.dayIndex || 0) % primary.length;
  const ordered = [...primary.slice(start), ...primary.slice(0, start),
    ...allowed.filter((b) => !primary.includes(b))];

  const picked = [];
  let used = 0;
  const add = (b, reps, minutes) => {
    picked.push({ block: b, reps });
    used += minutes;
  };
  // Give the first three blocks an even share of longer sessions so the plan
  // keeps a realistic structure; short sessions use the whole budget.
  const slots = Math.max(1, Math.min(count, 3));
  const perBlock = budget >= 9 ? Math.max(3, Math.floor(budget / slots)) : budget;
  const focusCap = Math.max(perBlock, Math.min(budget, 6));
  const fitInto = (b, reps, cap = perBlock) => {
    const target = Math.min(budget - used, cap);
    if (target <= 0) return null;
    const fit = fitRepetitionToBudget(b, reps, b.restSec, target, sport);
    return fit.minutes <= budget - used ? fit : null;
  };

  // Always keep one focus block. Scale or split it to fit rather than
  // discarding it when its catalog prescription is longer than the session.
  for (const b of ordered) {
    if (!primary.includes(b)) break;
    const fit = fitInto(b, repsFor(b), focusCap);
    if (fit) { add(b, fit.reps, fit.minutes); break; }
  }
  // Fill the remaining budget; never add a block that cannot fit in it.
  for (const b of ordered) {
    if (picked.length >= count) break;
    if (picked.some((p) => p.block === b)) continue;
    const fit = fitInto(b, repsFor(b));
    if (fit) add(b, fit.reps, fit.minutes);
  }
  // The fallback runs only after the focus block has been given a chance.
  if (!picked.length) {
    const shortest = allowed
      .map((b) => ({ b, reps: repsFor(b) }))
      .sort((x, y) => blockMinutes(x.reps, x.b.restSec, sport) - blockMinutes(y.reps, y.b.restSec, sport));
    for (const item of shortest) {
      if (picked.length >= count) break;
      const fit = fitInto(item.b, item.reps);
      if (fit) add(item.b, fit.reps, fit.minutes);
    }
  }
  // Keep a realistic session structure where the budget allows it.
  if (picked.length < Math.min(3, allowed.length)) {
    const shortest = allowed
      .map((b) => ({ b, reps: repsFor(b) }))
      .sort((x, y) => blockMinutes(x.reps, x.b.restSec, sport) - blockMinutes(y.reps, y.b.restSec, sport));
    for (const item of shortest) {
      if (picked.length >= Math.min(3, allowed.length)) break;
      if (picked.some((p) => p.block === item.b)) continue;
      const fit = fitInto(item.b, item.reps);
      if (fit) add(item.b, fit.reps, fit.minutes);
    }
  }
  return picked.map(({ block: b, reps }, i) => ({
    id: `${sport.id}_${profile.dayIndex || 0}_${i}`,
    name: b.name,
    sets: setsOf(reps),
    reps,
    restSec: Number(b.restSec) || 0,
    note: b.note,
    muscles: ["full-body"],
    equipment,
    met: b.met,
  }));
}

export function goalPrompts(sportId, { days = 3, minutes = 30, level = null } = {}) {
  const sport = getSport(sportId);
  const suffix = level ? `, ${level}` : "";
  return Object.keys(GOAL_WORDS).map((goal) => ({
    goal,
    label: goal.charAt(0).toUpperCase() + goal.slice(1),
    prompt: `${Math.min(6, Math.max(1, days))} ${sport.label.toLowerCase()} days, ${goal} focus, ${Math.min(90, Math.max(10, minutes))} min${suffix}`,
  }));
}
