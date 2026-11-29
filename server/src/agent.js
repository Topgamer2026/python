// Forge WorkoutAgent — local-first workout planner.
// AI path: Kilo Gateway free/keyless lane (no API key required).
// Offline path: deterministic local generator below, used whenever the gateway
// is unavailable, slow, or returns an unusable response.
import { EXERCISES, EQUIPMENT_ALIASES } from "./exerciseDb.js";
import { webSearch, formatWebContext } from "./webSearch.js";

const KILO_URL = process.env.KILO_GATEWAY_URL || "https://ai-gateway.kilo.ai/api/v1/chat/completions";
const KILO_MODEL = process.env.KILO_MODEL || "kilo-auto/free";
const KILO_TIMEOUT_MS = Number(process.env.KILO_TIMEOUT_MS || 30000);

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

// ---------- Keyless AI generation (Kilo Gateway free lane) ----------
// The gateway works without an API key for free models. If a key is supplied
// via env it is used, but it is never required. All plans stay swimming-only.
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

function normalizeAiPlan(ai, base, profile, web = null) {
  if (!ai || !Array.isArray(ai.sessions) || ai.sessions.length === 0) {
    throw new Error("AI returned no sessions");
  }
  const count = Math.min(6, Math.max(1, profile.daysPerWeek));
  const sessions = ai.sessions.slice(0, count).map((raw, i) => {
    const fallback = base.sessions[i] || base.sessions[0];
    const blocks = Array.isArray(raw.blocks) && raw.blocks.length
      ? raw.blocks.slice(0, 8).map((b, j) => ({
          id: `ai_${j}_${Math.random().toString(36).slice(2, 7)}`,
          name: String(b.name || `Swim set ${j + 1}`).slice(0, 80),
          sets: clamp(b.sets, 1, 20, 1),
          reps: String(b.reps || "4 × 50m").slice(0, 60),
          restSec: clamp(b.restSec, 0, 300, 20),
          note: String(b.note || "Keep technique smooth").slice(0, 160),
          muscles: ["cardiovascular", "full-body"],
          equipment: ["pool"],
          met: Number(b.met) > 0 ? Number(b.met) : 7,
        }))
      : fallback.blocks;
    return {
      day: i + 1,
      title: String(raw.title || fallback.title).slice(0, 80),
      estimatedMin: clamp(raw.estimatedMin, 10, 90, profile.minutes),
      estimatedKcal: clamp(raw.estimatedKcal, 1, 2000, fallback.estimatedKcal),
      hkActivityType: "swimming",
      hkActivityValue: 82,
      watchIcon: "figure.pool.swim",
      warmup: String(raw.warmup || fallback.warmup).slice(0, 200),
      cooldown: String(raw.cooldown || fallback.cooldown).slice(0, 200),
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
    profile: { ...base.profile, ...(ai.profile && typeof ai.profile === "object" ? ai.profile : {}) },
    split: sessions.map((s) => s.title),
    agentReasoning: [
      `AI plan generated via Kilo Gateway free lane (${KILO_MODEL}, keyless).`,
      Array.isArray(ai.agentReasoning) ? ai.agentReasoning.slice(0, 6).map((r) => String(r).slice(0, 200)) : [],
      `Swimming-only: pool-based sessions, ${profile.daysPerWeek}d x ${profile.minutes}min.`,
      web ? [`Live web context: ${web.count} source(s) via keyless ${web.provider} search.`] : [],
    ].flat().filter(Boolean),
    source: "kilo-free",
  };
}

// Shared prompt so the streaming and non-streaming paths ask for the same plan.
function aiMessages(prompt, parsed, attempt, web = null) {
  const system = [
    "You are a swimming workout planner. Return ONLY compact, valid JSON — no prose, no markdown, no code fences.",
    "Shape: {\"profile\":{\"level\":\"beginner|intermediate|advanced\",\"daysPerWeek\":1-6,\"minutes\":10-90},\"sessions\":[{\"title\":string,\"estimatedMin\":number,\"warmup\":string,\"cooldown\":string,\"estimatedKcal\":number,\"blocks\":[{\"name\":string,\"sets\":number,\"reps\":string,\"restSec\":number,\"note\":string}]}]}",
    "Exactly one session per requested day. Exactly 3 to 5 blocks per session. Keep every note under 80 characters.",
    "Swimming ONLY, pool equipment only. Blocks must be concrete swim sets (distance x reps, drills, kicks, pulls).",
    "Respect requested duration, level and injury/avoid notes. Keep rest times realistic. Close all JSON brackets.",
    ...(web ? ["Live web context may follow in the user message. Use it only when directly relevant; never switch away from swimming or copy long passages."] : []),
  ].join(" ");
  const userText = `Prompt: ${prompt}\nConstraints: ${JSON.stringify({ level: parsed.level, daysPerWeek: parsed.daysPerWeek, minutes: parsed.minutes, avoid: parsed.avoid })}${web ? `\n\n${web.text}` : ""}`;
  return [
    { role: "system", content: system },
    { role: "user", content: attempt === 0 ? userText : `${userText}\nThe previous reply was not valid JSON. Output strict JSON only.` },
  ];
}

function aiHeaders() {
  const headers = { "Content-Type": "application/json" };
  // Keyless by default; an optional key is only used if explicitly provided.
  if (process.env.KILO_API_KEY) headers.Authorization = `Bearer ${process.env.KILO_API_KEY}`;
  return headers;
}

// Fetch live, keyless web context for the planner. Search failures never block
// workout generation: the AI simply falls back to its own knowledge.
async function gatherWebContext(prompt, parsed, { signal, onProgress, enabled = false } = {}) {
  if (!enabled) return null;
  const query = `${prompt} swimming training workout plan`.trim();
  onProgress?.({ type: "status", message: "Checking the web for current swim guidance…" });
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
    const text = Array.isArray(delta) ? delta.join("") : delta;
    if (typeof text !== "string" || !text) return;
    content += text;
    onDelta?.(text, content);
  }

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const parts = buffer.split(/\r?\n\r?\n/);
      buffer = parts.pop() ?? "";
      for (const part of parts) handleEvent(part);
    }
  } finally {
    reader.releaseLock?.();
  }
  if (buffer.trim()) handleEvent(buffer);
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
  for (let attempt = 0; attempt < 2; attempt++) {
    if (attempt === 1) onProgress?.({ type: "status", message: "That draft had invalid JSON — retrying…" });
    try {
      const timeout = AbortSignal.timeout(KILO_TIMEOUT_MS);
      const combined = signal ? AbortSignal.any([timeout, signal]) : timeout;
      const res = await fetch(KILO_URL, {
        method: "POST",
        headers: { ...aiHeaders(), Accept: "text/event-stream" },
        body: JSON.stringify({
          model: KILO_MODEL,
          messages: aiMessages(prompt, parsed, attempt, web),
          temperature: attempt === 0 ? 0.3 : 0.1,
          max_tokens: 8000,
          stream: true,
        }),
        signal: combined,
      });
      if (!res.ok) throw new Error(`Kilo gateway HTTP ${res.status}`);
      const content = await parseSseDeltas(res.body, (text, full) => {
        onProgress?.({ type: "delta", text, chars: full.length, titles: extractTitles(full) });
      });
      if (!content.trim()) throw new Error("Kilo gateway returned no content");
      return {
        workout: normalizeAiPlan(cleanJson(content), base, parsed, web),
        source: "kilo-free",
        webSearch: web ? { provider: web.provider, count: web.count } : null,
      };
    } catch (err) {
      lastError = err;
      if (signal?.aborted) throw err; // the client hung up; don't start a retry
    }
  }
  throw lastError || new Error("AI generation failed");
}

export async function generateWorkoutWithAI({ prompt = "", profile = {}, user = {}, useWebSearch = false } = {}) {
  const base = generateWorkout({ prompt, profile, user });
  const parsed = parsePrompt(prompt, profile);
  const web = await gatherWebContext(prompt, parsed, { enabled: useWebSearch });

  let lastError;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const body = {
        model: KILO_MODEL,
        messages: aiMessages(prompt, parsed, attempt, web),
        temperature: attempt === 0 ? 0.3 : 0.1,
        max_tokens: 8000,
      };
      const res = await fetch(KILO_URL, {
        method: "POST",
        headers: aiHeaders(),
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(KILO_TIMEOUT_MS),
      });
      if (!res.ok) throw new Error(`Kilo gateway HTTP ${res.status}`);
      const payload = await res.json();
      const content = payload?.choices?.[0]?.message?.content;
      if (!content) throw new Error("Kilo gateway returned no content");
      return normalizeAiPlan(cleanJson(content), base, parsed, web);
    } catch (err) {
      lastError = err;
    }
  }
  throw lastError || new Error("AI generation failed");
}
