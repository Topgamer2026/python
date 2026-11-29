import express from "express";
import cors from "cors";
import path from "node:path";
import crypto from "node:crypto";
import dotenv from "dotenv";
import { generateWorkout, generateWorkoutWithAI, streamWorkoutWithAI } from "./agent.js";
import { webSearch } from "./webSearch.js";
import { load, save, createPairingCode, claimPairingCode } from "./store.js";
import { sessionToFileInput, encodeWorkoutFile, workoutFilename } from "./workoutFile.js";
import { sessionToFitInput, encodeFitWorkout, fitFilename } from "./fitFile.js";
import { pushToCloudKit, cloudKitConfigured, toCloudKitCompletionRecord } from "./cloudkit.js";
import { createUser, getUserByEmail, createSession } from "./store.js";
import {
  hashPassword, verifyPassword, newSessionToken, sessionExpiry,
  tokenFromRequest, userFromRequest, clearSession,
  sessionCookie, expiredCookie, authConfigured,
} from "./auth.js";

dotenv.config();
const app = express();

// Behind the Codespaces/HTTPS proxy, use X-Forwarded-* for correct URLs/cookies.
app.set("trust proxy", 1);

// Fully local: no external auth provider or proxy is required.
app.use(cors({ credentials: true, origin: true }));
app.use(express.json({ limit: "1mb" }));

// ---------- helpers ----------
async function requireUser(req, res, next) {
  const user = await userFromRequest(req);
  if (!user) return res.status(401).json({ error: "Sign in to continue." });
  req.user = user;
  req.db = load();
  next();
}

// ---------- real auth ----------
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

app.post("/api/auth/register", async (req, res) => {
  const email = String(req.body?.email || "").trim().toLowerCase();
  const password = String(req.body?.password || "");
  const name = String(req.body?.name || "").trim().slice(0, 80);
  if (!EMAIL_RE.test(email)) return res.status(400).json({ error: "Enter a valid email address." });
  if (password.length < 8) return res.status(400).json({ error: "Password must be at least 8 characters." });
  if (getUserByEmail(email)) return res.status(409).json({ error: "An account with that email already exists." });

  const id = "u_" + crypto.randomUUID();
  const passwordHash = await hashPassword(password);
  const user = createUser({ id, email, passwordHash, name });
  const token = newSessionToken();
  const expires = sessionExpiry();
  createSession(token, id, expires);
  res.setHeader("Set-Cookie", sessionCookie(token, expires));
  res.status(201).json({ user, token });
});

app.post("/api/auth/login", async (req, res) => {
  const email = String(req.body?.email || "").trim().toLowerCase();
  const password = String(req.body?.password || "");
  const record = getUserByEmail(email);
  if (!record || !(await verifyPassword(password, record.password_hash))) {
    return res.status(401).json({ error: "Email or password is incorrect." });
  }
  const token = newSessionToken();
  const expires = sessionExpiry();
  createSession(token, record.id, expires);
  res.setHeader("Set-Cookie", sessionCookie(token, expires));
  res.json({ user: { id: record.id, email: record.email, name: record.name }, token });
});

app.post("/api/auth/logout", (req, res) => {
  clearSession(req);
  res.setHeader("Set-Cookie", expiredCookie());
  res.json({ ok: true });
});

app.get("/api/auth/me", async (req, res) => {
  res.json({ user: await userFromRequest(req) });
});

// ---------- public meta ----------
app.get("/api/meta", (req, res) => {
  res.json({
    app: "SwimPlan — local swimming workout generator",
    auth: { configured: authConfigured, provider: "local SQLite accounts", mode: "email + password (scrypt), httpOnly session cookie" },
    appleWatch: {
      supported: true,
      how: "web-view",
      needsIPhone: true,
      needsCompanionApp: false,
      needsIcloudPassword: false,
      computerFlow: "Generate a swim plan in chat, then download an individually named Apple .workout file for each session.",
      watchFlow: "Transfer the downloaded .workout file to iPhone, tap it, and use Fitness → Add to put the custom swim on Apple Watch.",
      limitation: "The .workout file format is experimental and community reverse-engineered; Apple may change it. The web app cannot launch local files or auto-import them.",
      endpoints: {
        share: "POST /api/workouts/:id/share (signed in, on computer) → { code, url }",
        openOnWatch: "GET /api/share/:code (public, no sign-in — used by the Watch browser)",
        workoutFile: "GET /api/share/:code/download.workout?day=N (public) or POST /api/workout-file { session } (signed in) → Apple .workout bytes (experimental, community reverse-engineered format)",
        fitFile: "GET /api/share/:code/download.fit?day=N&pool=25 (public) or POST /api/workout-fit { session, poolLength? } (signed in) → Garmin FIT swim workout (sport=swimming). For Garmin + Intervals.icu/TrainingPeaks/Final Surge, or Apple Watch only indirectly via third-party apps (WorkOutDoors/HealthFit/Watchletic) — NOT a direct import into Apple's Workout app",
        templates: "GET/POST /api/templates, DELETE /api/templates/:id (signed in)",
      },
      credit: {
        format: "Workout-file byte format: reverse-engineered schema documented by matjic/ios-workout-generator (Apache-2.0); swim encoding calibrated against real captures (fixtures/workout-captures/CALIBRATION.md).",
        workflow: "Download-and-import flow inspired by Workflow, an app powered by Code Canvas Complete: https://code-canvas-complete-production.up.railway.app",
      },
    },
    agent: {
      type: "Kilo Gateway free lane (keyless, streamed) with local deterministic fallback",
      storage: "SQLite (local file)",
      endpoint: "POST /api/agent/generate { prompt, profile }",
      streamEndpoint: "POST /api/agent/generate/stream { prompt, profile, useWebSearch? } → SSE events: status, search, delta, fallback, result, error",
      webSearch: {
        endpoint: "POST /api/web-search { query, maxResults? } → { results, provider, attempts }",
        providers: "Tavily → Firecrawl → Parallel → Exa → DuckDuckGo (keyless, automatic fallback)",
        integrated: "Set useWebSearch: true on generation calls to add live web context to the AI prompt.",
      },
    },
  });
});

// ---------- keyless web search ----------
// Direct access for the browser; generation uses the same module internally.
app.post("/api/web-search", requireUser, async (req, res) => {
  const query = String(req.body?.query || "").trim();
  if (!query) return res.status(400).json({ error: "Enter a search query." });
  const maxResults = Math.min(10, Math.max(1, Number(req.body?.maxResults) || 5));
  try {
    const { results, provider, attempts } = await webSearch(query, { maxResults });
    res.json({ results, provider, attempts });
  } catch (err) {
    res.status(502).json({ error: `Web search unavailable: ${err.message}` });
  }
});

// ---------- agent ----------
function generatedArgs(req) {
  const { prompt = "", profile = {} } = req.body || {};
  if (!prompt && Object.keys(profile).length === 0) {
    return { error: "Tell the swim planner something, e.g. '3 swim days, freestyle endurance, 30 min'." };
  }
  return {
    args: {
      prompt,
      profile: { ...profile, email: req.user.email },
      user: { weightKg: Number(req.body?.weightKg) || 75 },
      useWebSearch: req.body?.useWebSearch === true,
    },
  };
}

function saveGeneratedWorkout(req, workout) {
  const db = req.db;
  db.workouts = db.workouts || [];
  db.workouts.unshift({ ...workout, ownerId: req.user.id, ownerEmail: req.user.email, status: "draft" });
  db.workouts = db.workouts.slice(0, 100);
  save(db);
}

app.post("/api/agent/generate", requireUser, async (req, res) => {
  const input = generatedArgs(req);
  if (input.error) return res.status(400).json({ error: input.error });
  let workout;
  let source = "local";
  try {
    workout = await generateWorkoutWithAI(input.args);
    source = "kilo-free";
  } catch (err) {
    console.warn(`AI generation unavailable (${err.message}); using local planner.`);
    workout = generateWorkout(input.args);
  }
  saveGeneratedWorkout(req, workout);
  res.json({ workout, owner: req.user, source });
});

// Server-sent events: stream AI progress, then the finished workout. Same
// prompt/saving/fallback rules as the non-streaming route above.
app.post("/api/agent/generate/stream", requireUser, async (req, res) => {
  const input = generatedArgs(req);
  if (input.error) return res.status(400).json({ error: input.error });

  res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
  res.setHeader("Cache-Control", "no-cache, no-transform");
  res.setHeader("Connection", "keep-alive");
  res.setHeader("X-Accel-Buffering", "no"); // don't let a reverse proxy buffer the stream
  res.flushHeaders?.();

  const send = (event, data) => {
    if (res.writableEnded || res.destroyed) return;
    res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  };
  const controller = new AbortController();
  // `res` closes when the client disconnects; `req` closes after the body is read.
  res.on("close", () => { if (!res.writableEnded) controller.abort(); });
  const heartbeat = setInterval(() => {
    if (!res.writableEnded && !res.destroyed) res.write(": ping\n\n");
  }, 15000);

  try {
    let result;
    try {
      result = await streamWorkoutWithAI({
        ...input.args, signal: controller.signal,
        onProgress: (event) => {
          if (event.type === "status" || event.type === "search" || event.type === "delta") send(event.type, event);
        },
      });
    } catch (err) {
      if (controller.signal.aborted) return; // client went away; nothing left to send
      console.warn(`Streaming AI unavailable (${err.message}); using local planner.`);
      send("fallback", { reason: err.message });
      result = { workout: generateWorkout(input.args), source: "local" };
    }
    saveGeneratedWorkout(req, result.workout);
    send("result", { ...result, owner: req.user });
  } catch (err) {
    send("error", { error: `Could not build that plan: ${err.message}` });
  } finally {
    clearInterval(heartbeat);
    res.end();
  }
});

// ---------- share codes: computer generates, Watch opens (no sign-in, no phone) ----------
// The Watch browser only needs WiFi/cellular. Typing a 6-character code at
// /watch is far easier than signing in with Google/Apple on the tiny screen,
// so shared workouts are public but unguessable.
function newShareCode(db) {
  const alphabet = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
  for (let attempt = 0; attempt < 50; attempt++) {
    let code = "";
    for (let i = 0; i < 6; i++) code += alphabet[Math.floor(Math.random() * alphabet.length)];
    if (!(db.shares || []).some((s) => s.code === code)) return code;
  }
  return "W" + Date.now().toString(36).toUpperCase().slice(-5);
}

function shareUrl(req, code) {
  return `${req.protocol}://${req.get("host")}/watch/${code}`;
}

// Computer (signed in): create / reuse a Watch code for one of your workouts.
app.post("/api/workouts/:id/share", requireUser, (req, res) => {
  const db = req.db;
  const w = (db.workouts || []).find((x) => x.id === req.params.id);
  if (!w) return res.status(404).json({ error: "Workout not found" });
  if (!(w.ownerId === req.user.id || w.ownerEmail === req.user.email)) {
    return res.status(403).json({ error: "That plan belongs to a different account." });
  }
  db.shares = db.shares || [];
  const existing = db.shares.find((s) => s.workoutId === w.id);
  if (existing) {
    return res.json({ ok: true, code: existing.code, url: shareUrl(req, existing.code), workoutId: w.id, reused: true });
  }
  const code = newShareCode(db);
  db.shares.unshift({ code, workoutId: w.id, ownerId: req.user.id, ownerEmail: req.user.email, createdAt: new Date().toISOString() });
  db.shares = db.shares.slice(0, 200);
  save(db);
  res.json({ ok: true, code, url: shareUrl(req, code), workoutId: w.id });
});

// Watch (public, no sign-in): fetch a shared workout with the 6-character code.
app.get("/api/share/:code", (req, res) => {
  const db = load();
  const code = String(req.params.code || "").toUpperCase().trim();
  const share = (db.shares || []).find((s) => s.code === code);
  if (!share) return res.status(404).json({ error: "Code not found. On your computer, tap 'Send to Watch' for a fresh code." });
  const w = (db.workouts || []).find((x) => x.id === share.workoutId);
  if (!w) return res.status(404).json({ error: "That workout was deleted. Generate a new plan on your computer." });
  res.json({ ok: true, code, workout: w });
});

function sendWorkoutFile(res, session, nameOverride, vars) {
  if (!session) return res.status(404).json({ error: "No session to encode." });
  try {
    const input = sessionToFileInput(session, { ...(nameOverride ? { name: nameOverride } : {}), vars: vars || {} });
    const { bytes } = encodeWorkoutFile(input);
    res.setHeader("Content-Type", "application/octet-stream");
    res.setHeader("Content-Disposition", `attachment; filename="${workoutFilename(input.name)}"`);
    res.setHeader("X-Workout-Experimental", "community reverse-engineered format; verify on device");
    return res.send(bytes);
  } catch (e) {
    return res.status(400).json({ error: `Could not encode .workout file: ${e.message}` });
  }
}

// Public .workout download for a shared session (computer → AirDrop → iPhone).
// EXPERIMENTAL: community reverse-engineered byte format (see workoutFile.js).
app.get("/api/share/:code/download.workout", (req, res) => {
  const db = load();
  const code = String(req.params.code || "").toUpperCase().trim();
  const share = (db.shares || []).find((s) => s.code === code);
  if (!share) return res.status(404).json({ error: "Code not found. On your computer, tap 'Send to Watch' for a fresh code." });
  const w = (db.workouts || []).find((x) => x.id === share.workoutId);
  if (!w) return res.status(404).json({ error: "That workout was deleted. Generate a new plan on your computer." });
  const sessions = w.sessions || [];
  const day = parseInt(req.query.day, 10);
  const session = Number.isInteger(day)
    ? sessions.find((s) => s.day === day) || sessions[day - 1]
    : sessions[0];
  return sendWorkoutFile(res, session);
});

// Signed-in .workout encoding for arbitrary (e.g. hand-edited builder) sessions.
app.post("/api/workout-file", requireUser, (req, res) => {
  const { session, name, vars } = req.body || {};
  if (!session || !Array.isArray(session.blocks)) {
    return res.status(400).json({ error: "Send { session: { title, day, warmup, cooldown, blocks: [{ name, reps, restSec }] }, vars?, name? }." });
  }
  return sendWorkoutFile(res, session, name, vars);
});

function sendFitFile(res, session, { name, vars, poolLength, poolLengthUnit } = {}) {
  if (!session) return res.status(404).json({ error: "No session to encode." });
  try {
    const input = sessionToFitInput(session, { ...(name ? { name } : {}), vars: vars || {}, poolLength, poolLengthUnit });
    const { bytes } = encodeFitWorkout(input);
    res.setHeader("Content-Type", "application/vnd.ant.fit");
    res.setHeader("Content-Disposition", `attachment; filename="${fitFilename(input.name)}"`);
    res.setHeader("X-Fit-Sport", "swimming/lapSwimming");
    res.setHeader("X-Fit-Pool-Length", String(input.poolLength));
    res.setHeader("X-Fit-Pool-Unit", String(input.poolLengthUnit));
    return res.send(bytes);
  } catch (e) {
    return res.status(400).json({ error: `Could not encode .fit file: ${e.message}` });
  }
}

// Public .fit download for a shared session.
// Garmin FIT (official SDK): for Garmin watches, Intervals.icu, TrainingPeaks,
// Final Surge. Apple Watch only INDIRECTLY via third-party apps
// (WorkOutDoors/HealthFit/Watchletic) or those platforms — NOT a direct import
// into Apple's built-in Workout app.
app.get("/api/share/:code/download.fit", (req, res) => {
  const db = load();
  const code = String(req.params.code || "").toUpperCase().trim();
  const share = (db.shares || []).find((s) => s.code === code);
  if (!share) return res.status(404).json({ error: "Code not found. On your computer, tap 'Send to Watch' for a fresh code." });
  const w = (db.workouts || []).find((x) => x.id === share.workoutId);
  if (!w) return res.status(404).json({ error: "That workout was deleted. Generate a new plan on your computer." });
  const sessions = w.sessions || [];
  const day = parseInt(req.query.day, 10);
  const session = Number.isInteger(day)
    ? sessions.find((s) => s.day === day) || sessions[day - 1]
    : sessions[0];
  const pool = req.query.pool ?? req.query.poolLength ?? 25;
  const poolUnit = req.query.unit ?? req.query.poolUnit;
  return sendFitFile(res, session, { poolLength: pool, poolLengthUnit: poolUnit });
});

// Signed-in .fit encoding for arbitrary (e.g. hand-edited builder) sessions.
app.post("/api/workout-fit", requireUser, (req, res) => {
  const { session, name, vars, poolLength, poolLengthUnit, pool } = req.body || {};
  if (!session || !Array.isArray(session.blocks)) {
    return res.status(400).json({ error: "Send { session: { title, day, warmup, cooldown, blocks: [{ name, reps, restSec }] }, vars?, name?, poolLength? }." });
  }
  return sendFitFile(res, session, { name, vars, poolLength: poolLength ?? pool, poolLengthUnit });
});

// ---------- templates (saved builder blueprints, owner-scoped) ----------
app.get("/api/templates", requireUser, (req, res) => {
  const all = req.db.templates || [];
  const mine = all.filter((t) => t.ownerId === req.user.id || t.ownerEmail === req.user.email);
  res.json({ templates: mine });
});

app.post("/api/templates", requireUser, (req, res) => {
  const { name, spec } = req.body || {};
  if (!name || !spec || !Array.isArray(spec.blocks)) {
    return res.status(400).json({ error: "Send { name, spec: { warmup, cooldown, estimatedMin, blocks: [{ name, reps, restSec }], variables? } }." });
  }
  const variables = Array.isArray(spec.variables)
    ? spec.variables.filter((v) => v && v.name).map((v) => ({ name: String(v.name).slice(0, 30), default: v.default ?? "" })).slice(0, 20)
    : [];
  const db = req.db;
  db.templates = db.templates || [];
  const t = {
    id: "t_" + Date.now().toString(36),
    name: String(name).slice(0, 80),
    spec: { warmup: spec.warmup || "", cooldown: spec.cooldown || "", estimatedMin: spec.estimatedMin || 30, blocks: spec.blocks.slice(0, 20), variables },
    ownerId: req.user.id, ownerEmail: req.user.email,
    createdAt: new Date().toISOString(),
  };
  db.templates.unshift(t);
  db.templates = db.templates.slice(0, 100);
  save(db);
  res.json({ template: t });
});

app.delete("/api/templates/:id", requireUser, (req, res) => {
  const db = req.db;
  const i = (db.templates || []).findIndex((t) => t.id === req.params.id);
  if (i < 0) return res.status(404).json({ error: "Template not found" });
  const t = db.templates[i];
  if (!(t.ownerId === req.user.id || t.ownerEmail === req.user.email)) {
    return res.status(403).json({ error: "That template belongs to a different account." });
  }
  db.templates.splice(i, 1);
  save(db);
  res.json({ ok: true });
});

// ---------- workouts ----------
app.get("/api/workouts", requireUser, (req, res) => {
  const mine = (req.db.workouts || []).filter((w) => w.ownerId === req.user.id);
  res.json({ workouts: mine });
});

// Clone a saved plan into a new draft (reference-app parity: Clone Workout).
app.post("/api/workouts/:id/clone", requireUser, (req, res) => {
  const db = req.db;
  const w = (db.workouts || []).find((x) => x.id === req.params.id);
  if (!w) return res.status(404).json({ error: "Workout not found" });
  if (!(w.ownerId === req.user.id || w.ownerEmail === req.user.email)) {
    return res.status(403).json({ error: "That plan belongs to a different account." });
  }
  const copy = JSON.parse(JSON.stringify(w));
  copy.id = "w_" + Date.now().toString(36);
  copy.createdAt = new Date().toISOString();
  copy.status = "draft";
  copy.clonedFrom = w.id;
  delete copy.pushedAt;
  delete copy.sync;
  for (const s of copy.sessions || []) {
    for (const b of s.blocks || []) b.id = `b_${copy.id}_${Math.random().toString(36).slice(2, 8)}`;
  }
  db.workouts.unshift(copy);
  db.workouts = db.workouts.slice(0, 100);
  save(db);
  res.json({ workout: copy });
});
// Single workout (signed-in owner) — used by the computer UI for the share panel.
app.get("/api/workouts/:id", requireUser, (req, res) => {
  const w = (req.db.workouts || []).find((x) => x.id === req.params.id);
  if (!w) return res.status(404).json({ error: "Workout not found" });
  res.json({ workout: w });
});

// Legacy native-app push endpoint (kept so old clients don't break).
// There is no supported web-only path for automatic import into Apple's
// preinstalled Workout app, so this now mints the same Watch web-view share
// code as POST /api/workouts/:id/share instead of promising auto-delivery.
app.post("/api/workouts/:id/push", requireUser, async (req, res) => {
  const db = req.db;
  const w = (db.workouts || []).find((x) => x.id === req.params.id);
  if (!w) return res.status(404).json({ error: "Workout not found" });
  db.shares = db.shares || [];
  let share = db.shares.find((s) => s.workoutId === w.id);
  if (!share) {
    share = { code: newShareCode(db), workoutId: w.id, ownerId: req.user.id, ownerEmail: req.user.email, createdAt: new Date().toISOString() };
    db.shares.unshift(share);
    db.shares = db.shares.slice(0, 200);
  }
  w.status = "shared-to-watch-web-view";
  w.pushedAt = new Date().toISOString();
  save(db);
  const result = await pushToCloudKit({ workout: w, userId: req.user.id });
  res.json({
    ok: true,
    workoutId: w.id,
    code: share.code,
    url: shareUrl(req, share.code),
    deprecated: "Native auto-push is not supported. Use the code + url above: open it on your Apple Watch browser over WiFi/cellular (no iPhone, no companion app), then enter the intervals in Workout → Pool Swim → Custom.",
    cloudKitNote: result?.mode || "local-queue",
  });
});

// ---------- pairing (web creates, Watch claims — no phone) ----------
app.post("/api/pairing/create", requireUser, (req, res) => {
  const db = req.db;
  const rec = createPairingCode(db, { userId: req.user.id, email: req.user.email });
  res.json({ code: rec.code, expiresInSec: 600, howTo: "On the Watch app type this 6-digit code. Watch needs only WiFi/cellular." });
});

app.post("/api/pairing/claim", (req, res) => {
  const { code, watchDeviceId, watchName } = req.body || {};
  if (!code || !watchDeviceId) return res.status(400).json({ error: "Send { code, watchDeviceId }" });
  const db = load();
  const r = claimPairingCode(db, code, watchDeviceId);
  if (r.error) return res.status(400).json({ error: r.error });
  // stash watch name
  const d = db.devices.find((x) => x.deviceId === watchDeviceId);
  if (d && watchName) d.watchName = watchName;
  save(db);
  res.json({ ok: true, ...r, message: "Watch paired. It can now poll /api/watch/pending standalone." });
});

// ---------- Watch-only polling endpoints (standalone, WiFi/cellular) ----------
app.get("/api/watch/pending", (req, res) => {
  const db = load();
  const deviceId = req.header("x-watch-device-id");
  if (!deviceId) return res.status(400).json({ error: "Missing x-watch-device-id header" });
  const link = (db.devices || []).find((d) => d.deviceId === deviceId);
  if (!link) return res.status(401).json({ error: "Watch not paired. Claim a pairing code first.", needPairing: true });
  const mine = (db.workouts || []).filter((w) => (w.ownerId === link.userId || w.ownerEmail === link.email) && w.status === "pushed-to-watch");
  res.json({ ok: true, email: link.email, count: mine.length, workouts: mine });
});

app.post("/api/watch/complete", (req, res) => {
  const db = load();
  const deviceId = req.header("x-watch-device-id");
  const { workoutId, dayIndex, durationMin, avgHr, source, icloudRecord } = req.body || {};
  if (!deviceId) return res.status(400).json({ error: "Missing x-watch-device-id" });
  const link = (db.devices || []).find((d) => d.deviceId === deviceId);
  if (!link) return res.status(401).json({ error: "Watch not paired. Claim a pairing code first.", needPairing: true });
  if (!workoutId) return res.status(400).json({ error: "Send { workoutId, dayIndex, durationMin }" });
  const w = (db.workouts || []).find((x) => x.id === workoutId);
  if (!w) return res.status(404).json({ error: "Workout not found" });
  if (dayIndex !== undefined && (!Number.isInteger(dayIndex) || dayIndex < 0)) {
    return res.status(400).json({ error: "dayIndex must be an integer >= 0" });
  }
  if (durationMin !== undefined && (!(Number(durationMin) > 0) || Number(durationMin) > 600)) {
    return res.status(400).json({ error: "durationMin must be between 0 and 600" });
  }
  const at = new Date().toISOString();
  // The Watch already saved this completion to iCloud (ForgeCompletion record
  // in the user's private CloudKit DB — written on-device, no iPhone needed).
  // The backend keeps the mirror below so the web history matches iCloud.
  const icloud = toCloudKitCompletionRecord({
    workoutId, dayIndex: dayIndex ?? 0, durationMin: Number(durationMin) || 0,
    userId: link.userId, at,
  });
  db.completions = db.completions || [];
  db.completions.unshift({
    deviceId, workoutId, dayIndex: dayIndex ?? 0, durationMin: Number(durationMin) || 0,
    avgHr: avgHr ?? null, source: source || "watchos-healthkit",
    userId: link.userId, email: link.email, at,
    icloud: {
      recordType: icloud.recordType,
      recordName: icloud.recordName,
      writtenBy: "watch",
      claimedByWatchAs: icloudRecord || "ForgeCompletion",
      status: "saved-to-icloud-by-watch",
    },
  });
  db.completions = db.completions.slice(0, 200);
  save(db);
  res.json({ ok: true, icloud: db.completions[0].icloud });
});

// Web history of done workouts (mirrors of the iCloud ForgeCompletion records)
app.get("/api/completions", requireUser, (req, res) => {
  const all = req.db.completions || [];
  const mine = all.filter((c) => c.userId === req.user.id || c.email === req.user.email);
  res.json({ completions: mine });
});

// Unknown API routes must return JSON (never the SPA's index.html),
// otherwise fetch().json() on the client throws a "<!doctype" parse error.
app.use("/api", (req, res) => {
  res.status(404).json({ error: `Unknown API route: ${req.method} ${req.path}` });
});

// ---------- serve web build (single-port deploy) ----------
const WEB_DIST = path.join(process.cwd(), "web", "dist");
app.use(express.static(WEB_DIST));
app.get("*", (req, res, next) => {
  if (req.path.startsWith("/api/")) return next();
  // Missing bundled files (e.g. stale /assets/<hash>.js) must 404, not return
  // index.html — otherwise the browser tries to parse HTML as JS (doctype error).
  if (req.path.startsWith("/assets/") || /\.[a-z0-9]+$/i.test(req.path)) {
    return res.status(404).type("text/plain").send("Not found — rebuild the web UI and reload.");
  }
  res.sendFile(path.join(WEB_DIST, "index.html"), (err) => {
    if (err) {
      // web not built yet -> helpful message
      res.status(200).send(`<h1>SwimPlan backend is running ✅</h1><p>API: <a href="/api/meta">/api/meta</a></p><p>Build the web UI: <code>npm --prefix web install && npm --prefix web run build</code> then reload.</p>`);
    }
  });
});

const PORT = Number(process.env.PORT || 5000);
app.listen(PORT, "0.0.0.0", () => {
  console.log(`SwimPlan server on :${PORT} | auth=sqlite-users | storage=sqlite | cloudkit=${cloudKitConfigured ? "configured" : "local-queue"} | ai=kilo-free`);
});
