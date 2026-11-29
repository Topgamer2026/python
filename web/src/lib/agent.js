// Forge WorkoutAgent — local-first workout planner.
// AI path: Kilo Gateway free/keyless lane (no API key required).
// Offline path: deterministic local generator below, used whenever the gateway
// is unavailable, slow, or returns an unusable response.
import { EXERCISES, EQUIPMENT_ALIASES } from "./exerciseDb.js";
import { webSearch, formatWebContext } from "./webSearch.js";
import {
  getSport, detectSport, sportBlocks, expandEquipment, sportScores,
  blockAllowed, catalogBlock, fitBlocks, AVOID_TAGS,
  validatePromptForSport, suggestedPrompts, SPORTS,
} from "./sports.js";
import { extractVisuals } from "./messageContent.js";

// Re-exported so both API routes (and the UI via /api/sports/validate) use
// exactly the same sport rules as the planner.
export { SPORTS, getSport, detectSport, validatePromptForSport, suggestedPrompts };

// Keyless, CORS-friendly text providers in priority order. Pollinations'
// OpenAI-compatible endpoint sends Access-Control-Allow-Origin: * so it works
// directly from a static GitHub Pages origin; Kilo works from the Node server
// but does not expose CORS to browsers, so it is the second attempt.
const AI_PROVIDERS = [
  { name: "jarvisclaw", label: "JarvisClaw free lane (auto/free)", url: "https://api.jarvisclaw.ai/v1/chat/completions", model: "auto/free" },
  { name: "pollinations", label: "Pollinations free lane (openai-fast)", url: "https://text.pollinations.ai/openai", model: "openai-fast" },
  { name: "kilo", label: "Kilo Gateway free lane (kilo-auto/free)", url: "https://ai-gateway.kilo.ai/api/v1/chat/completions", model: "kilo-auto/free" },
];
const AI_TIMEOUT_MS = 45000;

function norm(s = "") {
  return s.toLowerCase();
}

// Free-text injury mentions are negation-aware: "no knee pain" and
// "back is fine" must not become avoid flags. Explicit overrides are trusted.
function avoidFromPrompt(text = "") {
  const found = [];
  for (const part of ["knee", "back", "shoulder", "wrist"]) {
    for (const match of String(text).matchAll(new RegExp(`\\b${part}\\b`, "gi"))) {
      const clause = text.slice(Math.max(0, match.index - 60), match.index).split(/[,;.!?\n]/).pop() || "";
      const before = clause.trim().split(/\s+/).slice(-3).join(" ");
      const after = text.slice(match.index + part.length, match.index + part.length + 45);
      if (/\b(no|not|without|never|dont|don't|skip|zero)\b/i.test(before)) continue;
      if (/\b(is|are|was|were|feels?|seems?)\s+(fine|ok|okay|good|great|better|healed|perfect|not)\b/i.test(after)) continue;
      if (/\b(not)\s+(an?\s+)?(issue|problem|pain|injury)\b/i.test(after)) continue;
      if (/\b(pain|injury|issue|problem)\s+free\b/i.test(after)) continue;
      found.push(part);
      break;
    }
  }
  return found;
}

export function parsePrompt(prompt = "", overrides = {}) {
  const t = norm(prompt + " " + JSON.stringify(overrides));
  const has = (...words) => words.some((w) => t.includes(w));

  // An explicit sport (picked in the UI) always wins. Without one we infer it
  // from the prompt; a generic prompt falls back to swimming for old clients.
  const sportId = getSport(overrides.sport || detectSport(prompt) || "swimming").id;
  const sport = getSport(sportId);
  // `goal` is kept for backwards compatibility with the older scoring code.
  const goal = sportId === "swimming" ? "swimming" : sportId === "strength" ? "strength" : "endurance";

  // Level
  let level = overrides.level || "beginner";
  if (has("advanced", "experienced", "years", "athlete")) level = "advanced";
  else if (has("intermediate", "some experience", "6 month", "1 year")) level = "intermediate";
  else if (has("beginner", "new", "just started", "sedentary")) level = "beginner";

  // Days. Read numbers from the prompt first, then let explicit settings win
  // (chips/profile are a deliberate user choice, not a fallback).
  const pt = norm(prompt);
  let daysPerWeek = 3;
  const dayMatch = pt.match(/(\d{1,3})\s*(?:[a-z]+\s+){0,2}days?\b|(\d)\s*x\s*(?:per\s*)?week/);
  if (dayMatch) daysPerWeek = parseInt(dayMatch[1] || dayMatch[2], 10);
  const dayOverride = Number(overrides.daysPerWeek);
  if (Number.isFinite(dayOverride) && dayOverride > 0) daysPerWeek = dayOverride;
  daysPerWeek = Math.min(6, Math.max(1, daysPerWeek));

  // Minutes — same rule: prompt numbers fill in, explicit settings override.
  let minutes = 30;
  const minMatch = pt.match(/(\d{2,3})\s*min/);
  if (minMatch) minutes = parseInt(minMatch[1], 10);
  const minuteOverride = Number(overrides.minutesPerSession);
  if (Number.isFinite(minuteOverride) && minuteOverride > 0) minutes = minuteOverride;
  minutes = Math.min(90, Math.max(10, minutes));

  // Injuries / avoid — explicit settings win, free-text flags add to them.
  const inferredAvoid = avoidFromPrompt(prompt);
  const avoid = [...new Set([
    ...(Array.isArray(overrides.avoid) ? overrides.avoid : []), ...inferredAvoid,
  ])];
  const equipment = expandEquipment(overrides.equipment, sport);

  return {
    goal, sport: sport.id, level, daysPerWeek, minutes,
    equipment, avoid, raw: prompt,
  };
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
  const eq = expandEquipment(profile.equipment, null);
  const allowed = EXERCISES.filter((ex) => {
    if (!blockAllowed(ex, profile)) return false;
    if (!ex.equipment.some((e) => eq.includes(e) || e === "bodyweight" || e === "none")) return false;
    const label = `${ex.name} ${ex.muscles.join(" ")}`.toLowerCase();
    return !(profile.avoid || []).some((tag) =>
      (AVOID_TAGS[tag] || [tag]).some((term) => term.length >= 4 && label.includes(term)));
  });
  const pool = allowed.length ? allowed : EXERCISES;
  const ranked = pool.map((e) => ({ e, s: scoreExercise(e, profile) }))
    .filter((x) => x.s > -1000)
    .sort((a, b) => b.s - a.s);
  // Rotate the starting exercise by day so Technique / Aerobic / Interval
  // days open with different sets instead of repeating the same three drills.
  const start = ranked.length ? (Number(profile.dayIndex) || 0) % ranked.length : 0;
  const rotated = start ? [...ranked.slice(start), ...ranked.slice(0, start)] : ranked;
  // diversify muscles: greedy
  const picked = [];
  const usedMuscles = new Set();
  for (const { e } of rotated) {
    if (picked.length >= count) break;
    const overlap = e.muscles.filter((m) => usedMuscles.has(m)).length;
    if (picked.length < 3 || overlap <= 1) {
      picked.push(e);
      e.muscles.forEach((m) => usedMuscles.add(m));
    }
  }
  for (const { e } of rotated) {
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
  const sport = getSport(profile.sport);
  if (sport.splits?.[profile.daysPerWeek]) return sport.splits[profile.daysPerWeek];
  // Legacy fallback (old clients used swimming without a sport field).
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
  const sport = getSport(profile.sport);
  if (profile.sport && sport.id !== "swimming") {
    return { hkType: sport.hk.hkActivityType, hkValue: sport.hk.hkActivityValue, watchIcon: sport.hk.watchIcon };
  }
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
  const sport = getSport(profile.sport);
  const split = splitFor(profile);

  // How many blocks fit in `minutes`?
  const perSession = Math.min(6, Math.max(3, Math.round(profile.minutes / 10)));

  const fitNotes = [];
  const sessions = split.map((title, i) => {
    // rotate goal emphasis slightly per day so the full week is balanced
    const dayProfile = { ...profile, dayIndex: i };
    const candidates = sport.blocks.length
      ? sportBlocks(sport, dayProfile, title, perSession)
      : pickExercises(dayProfile, perSession).map((ex, idx) => ({
        ...dose(ex, dayProfile, idx),
        id: ex.id,
        name: ex.name,
        muscles: ex.muscles,
        equipment: ex.equipment,
        met: ex.met,
      }));
    const blocks = fitBlocks(candidates, profile.minutes, sport.warmup, sport.cooldown, sport);
    if (blocks.trimmed && blocks.note) fitNotes.push(`Day ${i + 1}: ${blocks.note}`);
    const hk = hkActivityType(profile, title);
    // Kcal = average MET × active minutes × (weight in kg / 60): a MET is
    // kcal/kg/hour, so 7 MET for 30 min at 75 kg is ~260 kcal, not ~15.
    const averageMet = blocks.length
      ? blocks.reduce((sum, e) => sum + (Number(e.met) > 0 ? e.met : 5), 0) / blocks.length
      : 5;
    const kcal = Math.round(averageMet * blocks.estimatedMin * ((user.weightKg || 75) / 60));
    return {
      day: i + 1,
      title,
      estimatedMin: blocks.estimatedMin,
      estimatedKcal: kcal,
      hkActivityType: hk.hkType,
      hkActivityValue: hk.hkValue,
      watchIcon: hk.watchIcon,
      sport: sport.id,
      warmup: sport.warmup,
      cooldown: sport.cooldown,
      blocks,
    };
  });

  const reasoning = [
    `Sport detected: ${sport.label} (${profile.level}, ${profile.daysPerWeek}x${profile.minutes}min).`,
    sport.id === "swimming"
      ? "Swimming-only mode: every session uses pool-based swim drills or intervals."
      : `${sport.label}-only mode: every session uses ${sport.label.toLowerCase()} drills or intervals.`,
    `Equipment: ${profile.equipment.join(", ")}.`,
    `${sport.label} split chosen for ${profile.daysPerWeek}d: ${split.join(" / ")}.`,
    `Sets and rest scale for ${profile.level} athletes and ${profile.minutes} minutes.`,
    profile.avoid.length ? `Avoid flags noted: ${profile.avoid.join(", ")} — swap any painful move.` : "No injury flags found.",
    ...fitNotes,
  ];

  return {
    id: "w_" + Date.now().toString(36) + Math.random().toString(36).slice(2, 8),
    createdAt: new Date().toISOString(),
    profile,
    sport: sport.id,
    split,
    sessions,
    agentReasoning: reasoning,
    // CloudKit record shape (see cloudkit.js + watchOS app)
    cloudKitRecordType: "ForgeWorkout",
    version: 1,
  };
}

// ---------- Keyless AI generation (Kilo Gateway free lane) ----------
// The gateway works without an API key for free models. If a key is supplied
// via env it is used, but it is never required.
function cleanJson(text) {
  let s = String(text || "").trim();
  s = s.replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "").trim();
  const start = s.indexOf("{");
  const end = s.lastIndexOf("}");
  if (start >= 0 && end > start) s = s.slice(start, end + 1);
  return JSON.parse(s);
}

function clamp(n, min, max, fallback) {
  const v = Number(n);
  return Number.isFinite(v) ? Math.min(max, Math.max(min, Math.round(v))) : fallback;
}

// Only level/daysPerWeek/minutes may come from the model, clamped exactly as
// parsePrompt clamps them. Sport, avoid, equipment and goal stay local.
function whitelistedProfile(aiProfile, baseProfile) {
  const next = { ...baseProfile };
  const raw = aiProfile && typeof aiProfile === "object" && !Array.isArray(aiProfile) ? aiProfile : {};
  if (["beginner", "intermediate", "advanced"].includes(String(raw.level).toLowerCase())) {
    next.level = String(raw.level).toLowerCase();
  }
  next.daysPerWeek = clamp(raw.daysPerWeek, 1, 6, baseProfile.daysPerWeek);
  next.minutes = clamp(raw.minutes, 10, 90, baseProfile.minutes);
  return next;
}

// Generic terms that must never appear in another sport's blocks, even when
// the keyword scorer cannot see them on its own.
const CROSS_SPORT_BLOCK_TERMS = {
  swimming: ["squat", "deadlift", "bench", "lunge", "burpee", "push-up", "plank", "jog", "ride", "yoga", "pose", "paddle"],
  running: ["squat", "deadlift", "bench", "swim", "freestyle", "backstroke", "butterfly", "erg", "rower", "bike", "paddle", "yoga", "pose"],
  cycling: ["squat", "deadlift", "swim", "freestyle", "jog", "rower", "paddle", "yoga", "pose"],
  rowing: ["squat", "deadlift", "swim", "freestyle", "jog", "bike", "ride", "paddle", "yoga", "pose"],
  strength: ["swim", "freestyle", "backstroke", "breaststroke", "butterfly", "kickboard", "pull buoy", "jog", "bike", "ride", "paddle", "yoga", "pose"],
  walking: ["squat", "deadlift", "swim", "freestyle", "bike", "erg", "paddle", "yoga pose"],
  yoga: ["squat", "deadlift", "swim", "freestyle", "jog", "bike", "erg", "paddle", "400m"],
  hiit: ["swim", "freestyle", "jog", "bike", "erg", "paddle", "yoga pose"],
  pilates: ["swim", "freestyle", "jog", "bike", "erg", "paddle", "400m"],
  kayaking: ["squat", "deadlift", "swim", "freestyle", "jog", "bike", "erg", "yoga pose"],
  // Triathlon bricks mix sports by design; no cross-sport rejection.
};

function aiNameFitsSport(name, sport) {
  const lower = String(name || "").toLowerCase();
  if (!lower.trim()) return false;
  if (catalogBlock(name, sport)) return true;
  if (sport.id === "triathlon") return true;
  if ((CROSS_SPORT_BLOCK_TERMS[sport.id] || []).some((term) => lower.includes(term))) return false;
  const scores = sportScores(lower);
  const foreign = Object.entries(scores).some(([id, value]) => id !== sport.id && value > 0);
  return !(foreign && !(scores[sport.id] > 0));
}

function normalizeAiPlan(ai, base, profile, web = null, provider = AI_PROVIDERS[0]) {
  if (!ai || !Array.isArray(ai.sessions) || ai.sessions.length === 0) {
    throw new Error("AI returned no sessions");
  }
  const merged = whitelistedProfile(ai.profile, base.profile);
  const count = Math.min(6, Math.max(1, merged.daysPerWeek));
  const sport = getSport(merged.sport);
  const fitNotes = [];
  const sessions = ai.sessions.slice(0, count).map((raw, i) => {
    const fallback = base.sessions[i] || base.sessions[0];
    const fallbackBlocks = Array.isArray(fallback.blocks) && fallback.blocks.length
      ? fallback.blocks : (base.sessions[0]?.blocks || []);
    const warmup = String(raw?.warmup || fallback.warmup).slice(0, 200);
    const cooldown = String(raw?.cooldown || fallback.cooldown).slice(0, 200);
    const chosen = [];
    const aiBlocks = Array.isArray(raw?.blocks) ? raw.blocks.slice(0, 5) : [];
    aiBlocks.forEach((b, j) => {
      if (!b || typeof b !== "object") return;
      const name = String(b.name || "").trim();
      const catalog = catalogBlock(name, sport);
      const usable = aiNameFitsSport(name, sport)
        && blockAllowed(catalog || { name: name || sport.label }, merged);
      if (!usable) {
        const swap = fallbackBlocks[j % fallbackBlocks.length];
        if (swap) chosen.push({ ...swap, id: `ai_swap_${i}_${j}` });
        return;
      }
      chosen.push({
        id: `ai_${i}_${j}_${Math.random().toString(36).slice(2, 7)}`,
        name: (name || `${sport.label} set ${j + 1}`).slice(0, 80),
        sets: clamp(b.sets, 1, 20, 1),
        reps: String(b.reps || fallbackBlocks[j % fallbackBlocks.length]?.reps || "4 × 50m").slice(0, 60),
        restSec: clamp(b.restSec, 0, 240, Number(catalog?.restSec) || 20),
        note: String(b.note || catalog?.note || "Keep the effort smooth").slice(0, 160),
        muscles: catalog?.muscles ? [...catalog.muscles] : ["cardiovascular", "full-body"],
        equipment: catalog?.equipment ? [...catalog.equipment] : [...merged.equipment],
        met: Number(b.met) > 0 ? clamp(b.met, 1, 16, 7) : (catalog?.met || 7),
      });
    });
    // The prompt asks for 3-5 blocks: pad short replies from the local plan.
    for (const block of fallbackBlocks) {
      if (chosen.length >= 3) break;
      chosen.push({ ...block, id: `ai_pad_${i}_${chosen.length}` });
    }
    if (!chosen.length) {
      for (const block of fallbackBlocks.slice(0, 3)) chosen.push({ ...block });
    }
    const blocks = fitBlocks(chosen, merged.minutes, warmup, cooldown, sport);
    if (blocks.trimmed && blocks.note) fitNotes.push(`Day ${i + 1}: ${blocks.note}`);
    return {
      day: i + 1,
      title: String(raw?.title || fallback.title).slice(0, 80),
      estimatedMin: blocks.estimatedMin,
      estimatedKcal: clamp(raw?.estimatedKcal, 1, 2000, fallback.estimatedKcal),
      hkActivityType: fallback.hkActivityType,
      hkActivityValue: fallback.hkActivityValue,
      watchIcon: fallback.watchIcon,
      sport: sport.id,
      warmup,
      cooldown,
      blocks,
    };
  });
  while (sessions.length < count) {
    const extra = base.sessions[sessions.length] || base.sessions[0];
    sessions.push({ ...extra, day: sessions.length + 1 });
  }
  return {
    ...base,
    sessions,
    profile: merged,
    split: sessions.map((s) => s.title),
    agentReasoning: [
      `AI plan generated via ${provider.label}, keyless.`,
      Array.isArray(ai.agentReasoning) ? ai.agentReasoning.slice(0, 6).map((r) => String(r).slice(0, 200)) : [],
      `${sport.label} plan: ${merged.daysPerWeek}d x ${merged.minutes}min.`,
      web ? [`Live web context: ${web.count} source(s) via keyless ${web.provider} search.`] : [],
      ...fitNotes,
    ].flat().filter(Boolean),
    source: `${provider.name}-free`,
  };
}

const AI_GUIDANCE = {
  swimming: "Swimming ONLY, pool equipment only. Blocks must be concrete swim sets (distance x reps, drills, kicks, pulls).",
  running: "Running ONLY. Blocks must be concrete runs, intervals, tempo segments or strides with distance/time.",
  cycling: "Cycling ONLY. Blocks must be concrete rides, intervals, climbs or sprints with distance/time.",
  rowing: "Rowing ONLY. Blocks must be concrete rows, distance repeats or drills with distance/time.",
  strength: "Strength training ONLY. Blocks must be named lifts with sets x reps and realistic rest.",
  walking: "Walking / hiking ONLY. Blocks must be concrete walks, brisk intervals, hill repeats or step-ups with time/distance.",
  yoga: "Yoga / mobility ONLY. Blocks must be named poses or flows with holds in seconds or minutes, never distance repeats.",
  hiit: "HIIT / conditioning ONLY. Blocks must be short timed intervals, circuits or bodyweight drills with short rest.",
  pilates: "Pilates ONLY. Blocks must be named mat or reformer exercises with slow, controlled sets, holds or reps — never running or swimming intervals.",
  triathlon: "Triathlon ONLY. Blocks must be multisport bricks (swim/bike/run sequencing), transitions or race-pace drills with time/distance.",
  kayaking: "Kayaking / paddling ONLY. Blocks must be paddle technique drills, flatwater endurance or whitewater intervals with time/distance.",
};

// Shared prompt so the streaming and non-streaming paths ask for the same plan.
function aiMessages(prompt, parsed, attempt, web = null) {
  const sport = getSport(parsed.sport);
  const guidance = AI_GUIDANCE[sport.id] || `${sport.label} ONLY. Blocks must be concrete ${sport.label.toLowerCase()} drills or intervals with distance/time.`;
  const system = [
    `You are a ${sport.label} workout planner. Return ONLY compact, valid JSON — no prose, no markdown, no code fences.`,
    "Shape: {\"profile\":{\"level\":\"beginner|intermediate|advanced\",\"daysPerWeek\":1-6,\"minutes\":10-90},\"sessions\":[{\"title\":string,\"estimatedMin\":number,\"warmup\":string,\"cooldown\":string,\"estimatedKcal\":number,\"blocks\":[{\"name\":string,\"sets\":number,\"reps\":string,\"restSec\":number,\"note\":string}]}]}",
    "Exactly one session per requested day. Exactly 3 to 5 blocks per session. Keep every note under 80 characters.",
    guidance,
    "Respect requested duration, level and injury/avoid notes. Keep rest times realistic. Close all JSON brackets.",
    `When a visual would help the athlete, append it AFTER the JSON object (never inside it): <image-generate prompt="a clear description of the image"> for a generated image, or an inline <svg>...</svg> using only simple shapes. Never use scripts, styles, events or remote URLs in the SVG.`,
    ...(web ? ["Live web context may follow in the user message. Use it only when directly relevant; never switch sports or copy long passages."] : []),
  ].join(" ");
  const userText = `Sport: ${sport.label}\nPrompt: ${prompt}\nConstraints: ${JSON.stringify({ level: parsed.level, daysPerWeek: parsed.daysPerWeek, minutes: parsed.minutes, avoid: parsed.avoid })}${web ? `\n\n${web.text}` : ""}`;
  return [
    { role: "system", content: system },
    { role: "user", content: attempt === 0 ? userText : `${userText}\nThe previous reply was not valid JSON. Output strict JSON only.` },
  ];
}

function aiHeaders() {
  // Browser build is always keyless.
  return { "Content-Type": "application/json" };
}

// AbortSignal.timeout / AbortSignal.any are missing on Safari <17.4 and older
// Watch browsers. Fall back to a local AbortController so AI generation still
// works there instead of always dropping to the local planner. Keep in sync
// with the equivalents in webSearch.js (do not import from there — that module
// is unrelated to the planner's request lifecycle).
function timeoutSignal(ms) {
  if (typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function") {
    return AbortSignal.timeout(ms);
  }
  const controller = new AbortController();
  setTimeout(() => controller.abort(), ms);
  return controller.signal;
}

function anySignal(signals) {
  if (typeof AbortSignal !== "undefined" && typeof AbortSignal.any === "function") {
    return AbortSignal.any(signals);
  }
  const controller = new AbortController();
  for (const s of signals) {
    if (!s) continue;
    if (s.aborted) {
      controller.abort(s.reason);
      break;
    }
    s.addEventListener("abort", () => controller.abort(s.reason), { once: true });
  }
  return controller.signal;
}

// Call one keyless provider. Both speak the OpenAI chat-completions dialect.
async function aiRequest(provider, { messages, temperature, stream, signal }) {
  const timeout = timeoutSignal(AI_TIMEOUT_MS);
  const combined = signal ? anySignal([timeout, signal]) : timeout;
  const res = await fetch(provider.url, {
    method: "POST",
    headers: { ...aiHeaders(), ...(stream ? { Accept: "text/event-stream" } : {}) },
    body: JSON.stringify({
      model: provider.model,
      messages,
      temperature,
      max_tokens: 8000,
      stream,
    }),
    signal: combined,
  });
  if (!res.ok) {
    const detail = await res.text().catch(() => "");
    throw new Error(`${provider.name} HTTP ${res.status}: ${String(detail).slice(0, 160)}`);
  }
  return res;
}

function aiSource(provider) {
  return `${provider.name}-free`;
}

// Fetch live, keyless web context for the planner. Search failures never block
// workout generation: the AI simply falls back to its own knowledge.
async function gatherWebContext(prompt, parsed, { signal, onProgress, enabled = false } = {}) {
  if (!enabled) return null;
  const sport = getSport(parsed.sport);
  const query = `${prompt} ${sport.label} training workout plan`.trim();
  onProgress?.({ type: "status", message: `Checking the web for current ${sport.label.toLowerCase()} guidance…` });
  try {
    const result = await webSearch(query, {
      maxResults: 3,
      signal,
      onAttempt: ({ provider, status }) => {
        if (status === "rate_limited") {
          onProgress?.({ type: "status", message: `${provider} search is busy — trying another source…` });
        }
      },
    });
    onProgress?.({
      type: "search",
      provider: result.provider,
      count: result.results.length,
      results: result.results.map((r) => ({ title: r.title, url: r.url })),
    });
    return { text: formatWebContext(result.results, result.provider), provider: result.provider, count: result.results.length };
  } catch (err) {
    if (signal?.aborted) throw err;
    onProgress?.({ type: "status", message: "Web search unavailable — planning with built-in knowledge…" });
    return null;
  }
}

// Session titles appear early in the streamed JSON — surface them as progress.
export function extractTitles(text = "") {
  const titles = [];
  for (const m of String(text).matchAll(/"title"\s*:\s*"([^"\\]{1,80})"/g)) {
    if (!titles.includes(m[1])) titles.push(m[1]);
  }
  return titles;
}

// Read an OpenAI-compatible SSE response body and return the assembled content.
// Each event is `data: {...}` (or several data lines), ending with `data: [DONE]`.
export async function parseSseDeltas(body, onDelta) {
  if (!body) throw new Error("AI gateway returned no stream");
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let raw = "";
  let content = "";

  function handleEvent(part) {
    const dataLines = part.split(/\r?\n/)
      .filter((line) => line.startsWith("data:"))
      .map((line) => line.slice(5).trimStart());
    if (!dataLines.length) return;
    const data = dataLines.join("\n").trim();
    if (!data || data === "[DONE]") return;
    let payload;
    try {
      payload = JSON.parse(data);
    } catch {
      return; // ignore a malformed/keepalive chunk rather than dropping the plan
    }
    if (payload?.error) throw new Error(String(payload.error?.message || payload.error));
    const delta = payload?.choices?.[0]?.delta?.content ?? payload?.choices?.[0]?.message?.content;
    const text = Array.isArray(delta) ? delta.join("") : delta ?? payload?.content;
    if (typeof text !== "string" || !text) return;
    content += text;
    onDelta?.(text, content);
  }

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      const chunk = decoder.decode(value, { stream: true });
      raw += chunk;
      buffer += chunk;
      const parts = buffer.split(/\r?\n\r?\n/);
      buffer = parts.pop() ?? "";
      for (const part of parts) handleEvent(part);
    }
  } finally {
    reader.releaseLock?.();
  }
  if (buffer.trim()) handleEvent(buffer);
  // Some endpoints ignore stream:true and answer with a plain JSON body.
  if (!content && raw.trim().startsWith("{")) {
    try {
      const payload = JSON.parse(raw);
      const text = payload?.choices?.[0]?.message?.content ?? payload?.content;
      if (typeof text === "string") content = text;
    } catch { /* not JSON — nothing to salvage */ }
  }
  return content;
}

// Streaming variant: emits progress events while the model writes the JSON,
// then returns the same normalized workout shape as generateWorkoutWithAI.
export async function streamWorkoutWithAI({ prompt = "", profile = {}, user = {}, onProgress, signal, useWebSearch = false } = {}) {
  const base = generateWorkout({ prompt, profile, user });
  const parsed = parsePrompt(prompt, profile);
  const web = await gatherWebContext(prompt, parsed, { signal, onProgress, enabled: useWebSearch });
  onProgress?.({ type: "status", message: "Connecting to the AI planner…" });

  let lastError;
  for (const provider of AI_PROVIDERS) {
    for (let attempt = 0; attempt < 2; attempt++) {
      if (signal?.aborted) throw lastError || new Error("Generation stopped");
      if (attempt === 1) {
        const reason = lastError?.message ? `: ${String(lastError.message).slice(0, 160)}` : "";
        onProgress?.({ type: "status", message: `Retrying with the AI planner${reason}…` });
      }
      try {
        const res = await aiRequest(provider, {
          messages: aiMessages(prompt, parsed, attempt, web),
          temperature: attempt === 0 ? 0.3 : 0.1,
          stream: true,
          signal,
        });
        const content = await parseSseDeltas(res.body, (text, full) => {
          onProgress?.({ type: "delta", text, chars: full.length, titles: extractTitles(full) });
        });
        if (!content.trim()) throw new Error(`${provider.name} returned no content`);
        const { text: planText, visuals } = extractVisuals(content);
        return {
          workout: normalizeAiPlan(cleanJson(planText), base, parsed, web, provider),
          source: aiSource(provider),
          webSearch: web ? { provider: web.provider, count: web.count } : null,
          visuals,
        };
      } catch (err) {
        lastError = err;
        if (signal?.aborted) throw err; // the client hung up; don't start another request
      }
    }
    onProgress?.({ type: "status", message: `${provider.label} unavailable — trying the next AI provider…` });
  }
  throw lastError || new Error("AI generation failed");
}

export async function generateWorkoutWithAI({ prompt = "", profile = {}, user = {}, useWebSearch = false } = {}) {
  const base = generateWorkout({ prompt, profile, user });
  const parsed = parsePrompt(prompt, profile);
  const web = await gatherWebContext(prompt, parsed, { enabled: useWebSearch });

  let lastError;
  for (const provider of AI_PROVIDERS) {
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const res = await aiRequest(provider, {
          messages: aiMessages(prompt, parsed, attempt, web),
          temperature: attempt === 0 ? 0.3 : 0.1,
          stream: false,
        });
        const payload = await res.json();
        const content = payload?.choices?.[0]?.message?.content ?? payload?.content;
        if (!content) throw new Error(`${provider.name} returned no content`);
        const { text: planText, visuals } = extractVisuals(content);
        return { ...normalizeAiPlan(cleanJson(planText), base, parsed, web, provider), visuals };
      } catch (err) {
        lastError = err;
      }
    }
  }
  throw lastError || new Error("AI generation failed");
}
