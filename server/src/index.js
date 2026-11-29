import express from "express";
import cors from "cors";
import path from "node:path";
import crypto from "node:crypto";
import dotenv from "dotenv";
import { generateWorkout, generateWorkoutWithAI, streamWorkoutWithAI } from "./agent.js";
import { webSearch } from "./webSearch.js";
import { publicSports, validatePromptForSport, detectSport } from "./sports.js";
import { load, save, removeRecord, createPairingCode, claimPairingCode, getUserById, withDb } from "./store.js";
import { createShare, shareDetail, addComment, toggleStar, displayName } from "./sharing.js";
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

// Express 4 ignores promises returned by route handlers. An async handler that
// rejects therefore becomes an unhandledRejection, which on Node 22+ ends the
// whole process. Wrap every handler as it is registered so thrown/rejected
// values go through Express's error pipeline (and the JSON middleware below)
// instead. Four-argument functions are error middleware and are left as-is.
function asyncHandler(fn) {
  if (typeof fn !== "function" || fn.length === 4) return fn;
  return function wrapped(req, res, next) {
    try {
      Promise.resolve(fn(req, res, next)).catch(next);
    } catch (err) {
      next(err);
    }
  };
}
for (const method of ["get", "post", "put", "patch", "delete", "use"]) {
  const register = app[method].bind(app);
  app[method] = (...args) => register(...args.map(asyncHandler));
}

// Behind the Codespaces/HTTPS proxy, use X-Forwarded-* for correct URLs/cookies.
app.set("trust proxy", 1);

// Fully local: no external auth provider or proxy is required.
app.use(cors({ credentials: true, origin: true }));
app.use(express.json({ limit: "1mb" }));

// Only the catalog's ids are valid sport selections. getSport() falls back to
// swimming for anything unknown, so validate explicitly before using it.
const SPORT_IDS = new Set(publicSports().map((s) => s.id));
function knownSport(id) {
  return SPORT_IDS.has(String(id ?? "").trim().toLowerCase());
}
function normalizeProfile(value) {
  return value && typeof value === "object" && !Array.isArray(value) ? value : {};
}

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
const DUP_EMAIL = "An account with that email already exists.";

// A duplicate can surface either as our own sentinel (the re-check inside
// withDb) or as SQLite's UNIQUE constraint (e.g. a concurrent/other-process
// insert). Both mean 409 — never an unhandled rejection that ends the process.
function isDuplicateEmail(err) {
  if (err?.status === 409 || err?.code === "DUPLICATE_EMAIL") return true;
  const msg = String(err?.message || "");
  return /UNIQUE constraint failed/i.test(msg) && /users\.email/i.test(msg);
}

app.post("/api/auth/register", async (req, res) => {
  const email = String(req.body?.email || "").trim().toLowerCase();
  const password = String(req.body?.password || "");
  const name = String(req.body?.name || "").slice(0, 80).trim();
  if (!EMAIL_RE.test(email)) return res.status(400).json({ error: "Enter a valid email address." });
  if (password.length < 8) return res.status(400).json({ error: "Password must be at least 8 characters." });
  // Fast fail before the expensive scrypt hash. The authoritative check and
  // insert run together under withDb so two concurrent requests can't both
  // pass the check and then collide on the UNIQUE index.
  if (getUserByEmail(email)) return res.status(409).json({ error: DUP_EMAIL });

  const id = "u_" + crypto.randomUUID();
  const passwordHash = await hashPassword(password);
  let user, token, expires;
  try {
    ({ user, token, expires } = await withDb(() => {
      if (getUserByEmail(email)) throw Object.assign(new Error(DUP_EMAIL), { status: 409 });
      const created = createUser({ id, email, passwordHash, name });
      const newToken = newSessionToken();
      const newExpires = sessionExpiry();
      createSession(newToken, id, newExpires);
      return { user: created, token: newToken, expires: newExpires };
    }));
  } catch (err) {
    if (isDuplicateEmail(err)) return res.status(409).json({ error: DUP_EMAIL });
    throw err; // forwarded to the JSON error middleware by the global handler wrapper
  }
  res.setHeader("Set-Cookie", sessionCookie(token, expires, req));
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
  res.setHeader("Set-Cookie", sessionCookie(token, expires, req));
  res.json({ user: { id: record.id, email: record.email, name: record.name }, token });
});

app.post("/api/auth/logout", (req, res) => {
  clearSession(req);
  res.setHeader("Set-Cookie", expiredCookie(req));
  res.json({ ok: true });
});

app.get("/api/auth/me", async (req, res) => {
  res.json({ user: await userFromRequest(req) });
});

// ---------- public meta ----------
app.get("/api/meta", (req, res) => {
  res.json({
    app: "SwimPlan — local multi-sport workout generator",
    sports: {
      list: "GET /api/sports → catalog of selectable sports",
      validate: "POST /api/sports/validate { prompt, sport } → { ok, reason?, choices? }",
      ids: publicSports().map((s) => s.id),
    },
    auth: { configured: authConfigured, provider: "local SQLite accounts", mode: "email + password (scrypt), httpOnly session cookie" },
    sharing: {
      create: "POST /api/shares { workoutId } (signed in) → { code, url, watchUrl } — public /s/:code link for one of your plans",
      open: "GET /api/shares/:code (public) → { workout, owner, comments, stars, starredByMe }",
      comment: "POST /api/shares/:code/comments { text } (signed in) → account-attributed comment",
      star: "POST /api/shares/:code/star (signed in) → toggles this account's star and returns { starred, stars }",
    },
    appleWatch: {
      supported: true,
      how: "web-view",
      needsIPhone: true,
      needsCompanionApp: false,
      needsIcloudPassword: false,
      computerFlow: "Generate a multi-sport workout plan in chat, then download an individually named Apple .workout file for each session.",
      watchFlow: "Transfer the downloaded .workout file to iPhone, tap it, and use Fitness → Add to put the sport-specific workout on Apple Watch.",
      limitation: "The .workout file format is experimental and community reverse-engineered; Apple may change it. The web app cannot launch local files or auto-import them.",
      endpoints: {
        share: "POST /api/workouts/:id/share (signed in, on computer) → { code, url }",
        sendEmail: "POST /api/workouts/:id/watch-email { email } (signed in) → saves the REQUIRED address, returns share { code, url }; browser emails the attached .workout files through a keyless relay",
        completed: "POST /api/share/:code/complete { dayIndex } (public) → records a finished session and returns { watchEmail }; the browser emails the workout to that address immediately",
        openOnWatch: "GET /api/share/:code (public, no sign-in — used by the Watch browser)",
        workoutFile: "GET /api/share/:code/download.workout?day=N (public) or POST /api/workout-file { session } (signed in) → Apple .workout bytes (experimental, community reverse-engineered format)",
        fitFile: "GET /api/share/:code/download.fit?day=N&pool=25 (public) or POST /api/workout-fit { session, poolLength? } (signed in) → sport-specific FIT derived from the plan (sport mapped from the session). For Garmin + Intervals.icu/TrainingPeaks/Final Surge, or Apple Watch only indirectly via third-party apps (WorkOutDoors/HealthFit/Watchletic) — NOT a direct import into Apple's Workout app",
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

// ---------- sports catalog + prompt/sport compatibility check ----------
app.get("/api/sports", (req, res) => {
  res.json({ sports: publicSports() });
});

app.post("/api/sports/validate", requireUser, (req, res) => {
  const prompt = String(req.body?.prompt || "").trim();
  if (!prompt) return res.status(400).json({ error: "Type a workout request first." });
  const rawSport = req.body?.sport;
  const hasSport = rawSport !== undefined && rawSport !== null && String(rawSport).trim() !== "";
  if (hasSport && !knownSport(rawSport)) return res.status(400).json({ error: "Unknown sport." });
  // Missing/empty sport keeps the legacy swimming default.
  const sport = hasSport ? String(rawSport).trim().toLowerCase() : "swimming";
  res.json(validatePromptForSport(prompt, sport));
});

// ---------- keyless web search ----------
// Direct access for the browser; generation uses the same module internally.
app.post("/api/web-search", requireUser, async (req, res) => {
  const query = String(req.body?.query || "").trim();
  if (!query) return res.status(400).json({ error: "Enter a search query." });
  const rawMaxResults = Number(req.body?.maxResults);
  const maxResults = Math.round(Math.min(10, Math.max(1, rawMaxResults === 0 ? 1 : rawMaxResults || 5)));
  try {
    const { results, provider, attempts } = await webSearch(query, { maxResults });
    res.json({ results, provider, attempts });
  } catch (err) {
    res.status(502).json({ error: `Web search unavailable: ${err.message}` });
  }
});

// ---------- agent ----------
function generatedArgs(req) {
  const body = req.body || {};
  const prompt = String(body.prompt || "");
  // A null/string/array profile is not an object; treating it as {} keeps a
  // malformed request from throwing inside this async handler.
  const profile = normalizeProfile(body.profile);
  if (!prompt && Object.keys(profile).length === 0) {
    return { error: "Pick a sport and describe the workout you want, e.g. '3 run days, endurance, 30 min'." };
  }
  const rawSport = profile.sport;
  const hasSport = rawSport !== undefined && rawSport !== null && String(rawSport).trim() !== "";
  if (hasSport && !knownSport(rawSport)) return { error: "Unknown sport." };
  // Old callers may omit `sport`: infer it from the prompt so they keep working.
  const sport = hasSport ? String(rawSport).trim().toLowerCase() : (detectSport(prompt) || "swimming");
  const validation = validatePromptForSport(prompt, sport);
  if (!validation.ok) return { validation };
  return {
    args: {
      prompt,
      profile: { ...profile, email: req.user.email },
      user: { weightKg: Number(req.body?.weightKg) || 75 },
      useWebSearch: req.body?.useWebSearch === true,
    },
  };
}

function saveGeneratedWorkout(user, workout) {
  return withDb((db) => {
    db.workouts = db.workouts || [];
    db.workouts.unshift({ ...workout, ownerId: user.id, ownerEmail: user.email, status: "draft" });
    // withDb() deletes the keys this slice evicts (save() only upserts).
    db.workouts = db.workouts.slice(0, 100);
  });
}

app.post("/api/agent/generate", requireUser, async (req, res) => {
  const input = generatedArgs(req);
  if (input.error) return res.status(400).json({ error: input.error });
  if (input.validation) return res.status(400).json({ error: input.validation.reason, validation: input.validation });
  let workout;
  let visuals = [];
  let source = "local";
  try {
    const generated = await generateWorkoutWithAI(input.args);
    // Visual directives are UI data, not part of the saved workout.
    const { visuals: found, ...plan } = generated;
    workout = plan;
    visuals = found || [];
    source = "kilo-free";
  } catch (err) {
    console.warn(`AI generation unavailable (${err.message}); using local planner.`);
    workout = generateWorkout(input.args);
  }
  await saveGeneratedWorkout(req.user, workout);
  res.json({ workout, owner: req.user, source, visuals });
});

// Server-sent events: stream AI progress, then the finished workout. Same
// prompt/saving/fallback rules as the non-streaming route above.
app.post("/api/agent/generate/stream", requireUser, async (req, res) => {
  const input = generatedArgs(req);
  if (input.error) return res.status(400).json({ error: input.error });
  if (input.validation) return res.status(400).json({ error: input.validation.reason, validation: input.validation });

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
    await saveGeneratedWorkout(req.user, result.workout);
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
  // Behind trust proxy, Host may be rewritten to the internal host. Prefer the
  // forwarded host (first comma-separated value) so Watch links point at the
  // public origin; fall back to Host when no forwarded header is present.
  const forwardedHost = req.header("x-forwarded-host");
  const host = forwardedHost ? forwardedHost.split(",")[0].trim() : req.get("host");
  return `${req.protocol}://${host}/watch/${code}`;
}

function watchEmailFromRequest(req) {
  return String(req.body?.email ?? "").trim().toLowerCase();
}

// One Watch share per plan. Reused by the share button, the legacy push route
// and the required-email flow so a plan keeps a single 6-character code.
function ensureWatchShare(db, workout, user) {
  db.shares = db.shares || [];
  let share = db.shares.find((s) => s.workoutId === workout.id);
  if (!share) {
    share = {
      code: newShareCode(db),
      workoutId: workout.id,
      ownerId: user.id,
      ownerEmail: user.email,
      createdAt: new Date().toISOString(),
    };
    db.shares.unshift(share);
    db.shares = db.shares.slice(0, 200);
  }
  return share;
}

// Required before a plan can be sent to a Watch: the address the workout is
// emailed to (including automatically when a session is marked done).
app.post("/api/workouts/:id/watch-email", requireUser, async (req, res) => {
  const email = watchEmailFromRequest(req);
  if (!EMAIL_RE.test(email)) {
    return res.status(400).json({ error: "Enter a valid email address to send the workout to." });
  }
  const out = await withDb((db) => {
    const w = (db.workouts || []).find((x) => x.id === req.params.id);
    if (!w) return { status: 404, body: { error: "Workout not found" } };
    if (!(w.ownerId === req.user.id || w.ownerEmail === req.user.email)) {
      return { status: 403, body: { error: "That plan belongs to a different account." } };
    }
    w.watchEmail = email;
    w.watchEmailAt = new Date().toISOString();
    const share = ensureWatchShare(db, w, req.user);
    return {
      status: 200,
      body: {
        ok: true, email, workoutId: w.id,
        code: share.code, url: shareUrl(req, share.code), workout: w,
      },
    };
  });
  res.status(out.status).json(out.body);
});

// Computer (signed in): create / reuse a Watch code for one of your workouts.
app.post("/api/workouts/:id/share", requireUser, async (req, res) => {
  const out = await withDb((db) => {
    const w = (db.workouts || []).find((x) => x.id === req.params.id);
    if (!w) return { status: 404, body: { error: "Workout not found" } };
    if (!(w.ownerId === req.user.id || w.ownerEmail === req.user.email)) {
      return { status: 403, body: { error: "That plan belongs to a different account." } };
    }
    db.shares = db.shares || [];
    const existing = db.shares.find((s) => s.workoutId === w.id);
    if (existing) {
      return { status: 200, body: { ok: true, code: existing.code, url: shareUrl(req, existing.code), workoutId: w.id, reused: true } };
    }
    const code = newShareCode(db);
    db.shares.unshift({ code, workoutId: w.id, ownerId: req.user.id, ownerEmail: req.user.email, createdAt: new Date().toISOString() });
    db.shares = db.shares.slice(0, 200);
    return { status: 200, body: { ok: true, code, url: shareUrl(req, code), workoutId: w.id } };
  });
  res.status(out.status).json(out.body);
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

// Public (no sign-in on a Watch): mark one session done. The response tells
// the client whether the user chose an address, so it can email the workout
// immediately instead of asking the user to download and attach it by hand.
app.post("/api/share/:code/complete", async (req, res) => {
  const code = String(req.params.code || "").toUpperCase().trim();
  const out = await withDb((db) => {
    const share = (db.shares || []).find((s) => s.code === code);
    if (!share) return { status: 404, body: { error: "Code not found. On your computer, tap 'Send to Watch' for a fresh code." } };
    const w = (db.workouts || []).find((x) => x.id === share.workoutId);
    if (!w) return { status: 404, body: { error: "That workout was deleted. Generate a new plan on your computer." } };
    const sessions = w.sessions || [];
    const raw = req.body?.dayIndex;
    const idx = typeof raw === "string" ? Number(raw) : raw;
    if (!Number.isInteger(idx) || idx < 0 || idx >= sessions.length) {
      return {
        status: 400,
        body: {
          error: sessions.length
            ? `dayIndex must be an integer from 0 to ${sessions.length - 1}`
            : "This workout has no sessions to complete.",
        },
      };
    }
    const at = new Date().toISOString();
    db.completions = db.completions || [];
    db.completions.unshift({
      uuid: "c_" + crypto.randomUUID(),
      workoutId: w.id, dayIndex: idx, at,
      durationMin: Number(sessions[idx].estimatedMin) || 0,
      source: "web-watch-view",
      userId: w.ownerId || null,
      email: w.watchEmail || w.ownerEmail || null,
    });
    db.completions = db.completions.slice(0, 200);
    w.lastCompletedAt = at;
    return {
      status: 200,
      body: {
        ok: true, code, workoutId: w.id, dayIndex: idx, completedAt: at,
        watchEmail: w.watchEmail || null,
      },
    };
  });
  res.status(out.status).json(out.body);
});

// ---------- social shares: public plan page + account comments/stars ----------
// A share code doubles as the Watch code: one unguessable link per plan. The
// /s/:code page is public to read; writing a comment or star needs an account.
function socialUrl(req, code) {
  // Behind trust proxy, Host may be rewritten to the internal host. Prefer the
  // forwarded host (first comma-separated value) so /s/ links point at the
  // public origin; fall back to Host when no forwarded header is present.
  const forwardedHost = req.header("x-forwarded-host");
  const host = forwardedHost ? forwardedHost.split(",")[0].trim() : req.get("host");
  return `${req.protocol}://${host}/s/${code}`;
}

app.post("/api/shares", requireUser, async (req, res) => {
  const out = await withDb((db) => {
    const result = createShare(db, {
      workoutId: String(req.body?.workoutId || ""),
      user: req.user,
      makeCode: (db) => newShareCode(db),
    });
    if (result.error) return { status: result.status, body: { error: result.error } };
    return { status: 200, body: {
      ok: true,
      code: result.share.code,
      url: socialUrl(req, result.share.code),
      watchUrl: shareUrl(req, result.share.code),
      workoutId: result.workout.id,
      reused: result.reused,
    } };
  });
  res.status(out.status).json(out.body);
});

app.get("/api/shares/:code", async (req, res) => {
  const viewer = await userFromRequest(req);
  const result = shareDetail(load(), req.params.code, viewer, getUserById);
  if (result.error) return res.status(result.status).json({ error: result.error });
  res.json({ ...result, viewer: viewer ? { id: viewer.id, name: displayName(viewer) } : null });
});

app.post("/api/shares/:code/comments", requireUser, async (req, res) => {
  const out = await withDb((db) => {
    const result = addComment(db, req.params.code, req.user, req.body?.text, {
      makeId: () => "c_" + crypto.randomUUID(),
    });
    if (result.error) return { status: result.status, body: { error: result.error } };
    return { status: 200, body: { ok: true, comment: result.comment } };
  });
  res.status(out.status).json(out.body);
});

app.post("/api/shares/:code/star", requireUser, async (req, res) => {
  const out = await withDb((db) => {
    const result = toggleStar(db, req.params.code, req.user);
    if (result.error) return { status: result.status, body: { error: result.error } };
    return { status: 200, body: { ok: true, ...result } };
  });
  res.status(out.status).json(out.body);
});

function sendWorkoutFile(res, session, nameOverride, vars) {
  if (!session) return res.status(404).json({ error: "No session to encode." });
  try {
    const input = sessionToFileInput(session, { ...(nameOverride ? { name: nameOverride } : {}), vars: vars || {} });
    const { bytes } = encodeWorkoutFile(input);
    res.setHeader("Content-Type", "application/octet-stream");
    res.setHeader("Content-Disposition", `attachment; filename="${workoutFilename(input.name, session?.sport || input.activity)}"`);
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
    res.setHeader("X-Fit-Sport", `${input.sport || "swimming"}/${input.subSport || "lapSwimming"}`);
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
  // save() upserts by key, so rows added since the last write keep their old
  // seq and load() returns them oldest-first. Sort on read and cap here too,
  // so an older DB with rows above the 100-template write limit can't leak.
  const mine = all
    .filter((t) => t.ownerId === req.user.id || t.ownerEmail === req.user.email)
    .sort((a, b) => String(b.createdAt || "").localeCompare(String(a.createdAt || "")))
    .slice(0, 100);
  res.json({ templates: mine });
});

app.post("/api/templates", requireUser, async (req, res) => {
  const { name, spec } = req.body || {};
  if (!name || !spec || !Array.isArray(spec.blocks)) {
    return res.status(400).json({ error: "Send { name, spec: { warmup, cooldown, estimatedMin, blocks: [{ name, reps, restSec }], variables? } }." });
  }
  const variables = Array.isArray(spec.variables)
    ? spec.variables.filter((v) => v && v.name).map((v) => ({ name: String(v.name).slice(0, 30), default: v.default ?? "" })).slice(0, 20)
    : [];
  const t = await withDb((db) => {
    db.templates = db.templates || [];
    const template = {
      // Two templates created in the same millisecond must not overwrite each
      // other: withDb()/save() upsert by id (keyFor() uses rec.id here).
      id: "t_" + Date.now().toString(36) + "_" + Math.random().toString(36).slice(2, 8),
      name: String(name).slice(0, 80),
      spec: { warmup: spec.warmup || "", cooldown: spec.cooldown || "", estimatedMin: spec.estimatedMin || 30, blocks: spec.blocks.slice(0, 20), variables },
      ownerId: req.user.id, ownerEmail: req.user.email,
      createdAt: new Date().toISOString(),
    };
    db.templates.unshift(template);
    // save() only upserts, so `.slice()` alone would leave evicted rows in
    // SQLite forever. withDb() diffs the freshly loaded snapshot inside the
    // lock and deletes the dropped keys in the same transaction as the upsert.
    db.templates = db.templates.slice(0, 100);
    return template;
  });
  res.json({ template: t });
});

app.delete("/api/templates/:id", requireUser, (req, res) => {
  const db = req.db;
  const t = (db.templates || []).find((x) => x.id === req.params.id);
  if (!t) return res.status(404).json({ error: "Template not found" });
  if (!(t.ownerId === req.user.id || t.ownerEmail === req.user.email)) {
    return res.status(403).json({ error: "That template belongs to a different account." });
  }
  removeRecord("templates", t.id);
  res.json({ ok: true });
});

// ---------- workouts ----------
app.get("/api/workouts", requireUser, (req, res) => {
  // Cap on read too: an older database may still hold rows above the 100-plan
  // write limit from before eviction was wired into save().
  const mine = (req.db.workouts || []).filter((w) => w.ownerId === req.user.id).slice(0, 100);
  res.json({ workouts: mine });
});

// Clone a saved plan into a new draft (reference-app parity: Clone Workout).
app.post("/api/workouts/:id/clone", requireUser, async (req, res) => {
  const out = await withDb((db) => {
    const w = (db.workouts || []).find((x) => x.id === req.params.id);
    if (!w) return { status: 404, body: { error: "Workout not found" } };
    if (!(w.ownerId === req.user.id || w.ownerEmail === req.user.email)) {
      return { status: 403, body: { error: "That plan belongs to a different account." } };
    }
    const copy = JSON.parse(JSON.stringify(w));
    // Same shape as generateWorkout()'s ids: two clones in the same millisecond
    // must not overwrite each other (withDb upserts by key).
    copy.id = "w_" + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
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
    return { status: 200, body: { workout: copy } };
  });
  res.status(out.status).json(out.body);
});
// Single workout (signed-in owner) — used by the computer UI for the share panel.
app.get("/api/workouts/:id", requireUser, (req, res) => {
  const w = (req.db.workouts || []).find((x) => x.id === req.params.id);
  if (!w) return res.status(404).json({ error: "Workout not found" });
  if (!(w.ownerId === req.user.id || w.ownerEmail === req.user.email)) {
    return res.status(403).json({ error: "That plan belongs to a different account." });
  }
  res.json({ workout: w });
});

// Legacy native-app push endpoint (kept so old clients don't break).
// There is no supported web-only path for automatic import into Apple's
// preinstalled Workout app, so this now mints the same Watch web-view share
// code as POST /api/workouts/:id/share instead of promising auto-delivery.
app.post("/api/workouts/:id/push", requireUser, async (req, res) => {
  const out = await withDb((db) => {
    const w = (db.workouts || []).find((x) => x.id === req.params.id);
    if (!w) return { status: 404, body: { error: "Workout not found" } };
    if (!(w.ownerId === req.user.id || w.ownerEmail === req.user.email)) {
      return { status: 403, body: { error: "That plan belongs to a different account." } };
    }
    db.shares = db.shares || [];
    let share = db.shares.find((s) => s.workoutId === w.id);
    if (!share) {
      share = { code: newShareCode(db), workoutId: w.id, ownerId: req.user.id, ownerEmail: req.user.email, createdAt: new Date().toISOString() };
      db.shares.unshift(share);
      db.shares = db.shares.slice(0, 200);
    }
    // The legacy push endpoint still mints a Watch web-view code, but tag the
    // workout as pushed so a paired Watch can discover it via /api/watch/pending.
    w.status = "pushed-to-watch";
    w.pushedAt = new Date().toISOString();
    return { status: 200, body: { w, share } };
  });
  if (out.status !== 200) return res.status(out.status).json(out.body);
  const { w, share } = out.body;
  const result = await pushToCloudKit({ workout: w, userId: req.user.id });
  res.json({
    ok: true,
    workoutId: w.id,
    code: share.code,
    url: shareUrl(req, share.code),
    deprecated: "Native auto-push is not supported. Use the code + url above: open it on your Apple Watch browser over WiFi/cellular (no iPhone, no companion app), then enter the intervals in Workout → the session's sport → Custom.",
    cloudKitNote: result?.mode || "local-queue",
  });
});

// ---------- pairing (web creates, Watch claims — no phone) ----------
app.post("/api/pairing/create", requireUser, async (req, res) => {
  const rec = await withDb((db) => createPairingCode(db, { userId: req.user.id, email: req.user.email }));
  res.json({ code: rec.code, expiresInSec: 600, howTo: "On the Watch app type this 6-digit code. Watch needs only WiFi/cellular." });
});

app.post("/api/pairing/claim", async (req, res) => {
  const { code, watchName } = req.body || {};
  const device = String(req.body?.watchDeviceId || "").trim();
  if (!code || !device) return res.status(400).json({ error: "Send { code, watchDeviceId }" });
  const out = await withDb((db) => {
    const r = claimPairingCode(db, code, device);
    if (r.error) return { error: r.error };
    // stash watch name
    const d = db.devices.find((x) => x.deviceId === device);
    if (d && watchName) d.watchName = watchName;
    return r;
  });
  if (out.error) return res.status(400).json({ error: out.error });
  res.json({ ok: true, ...out, message: "Watch paired. It can now poll /api/watch/pending standalone." });
});

// ---------- Watch-only polling endpoints (standalone, WiFi/cellular) ----------
app.get("/api/watch/pending", (req, res) => {
  const db = load();
  const deviceId = String(req.header("x-watch-device-id") || "").trim();
  if (!deviceId) return res.status(400).json({ error: "Missing x-watch-device-id header" });
  const link = (db.devices || []).find((d) => d.deviceId === deviceId);
  if (!link) return res.status(401).json({ error: "Watch not paired. Claim a pairing code first.", needPairing: true });
  const mine = (db.workouts || []).filter((w) => (w.ownerId === link.userId || w.ownerEmail === link.email) && (w.status === "pushed-to-watch" || w.status === "shared-to-watch-web-view"));
  res.json({ ok: true, email: link.email, count: mine.length, workouts: mine });
});

app.post("/api/watch/complete", async (req, res) => {
  const deviceId = String(req.header("x-watch-device-id") || "").trim();
  const { workoutId, dayIndex, durationMin, avgHr, source, icloudRecord } = req.body || {};
  const out = await withDb((db) => {
    if (!deviceId) return { status: 400, body: { error: "Missing x-watch-device-id" } };
    const link = (db.devices || []).find((d) => d.deviceId === deviceId);
    if (!link) return { status: 401, body: { error: "Watch not paired. Claim a pairing code first.", needPairing: true } };
    if (!workoutId) return { status: 400, body: { error: "Send { workoutId, dayIndex, durationMin }" } };
    const w = (db.workouts || []).find((x) => x.id === workoutId);
    if (!w) return { status: 404, body: { error: "Workout not found" } };
    if (!(w.ownerId === link.userId || w.ownerEmail === link.email)) {
      return { status: 403, body: { error: "That plan belongs to a different account." } };
    }
    const sessions = w.sessions || [];
    const idx = dayIndex ?? 0;
    // The Watch sends a zero-based index (session.day - 1) for a real session.
    if (!Number.isInteger(idx) || idx < 0 || idx >= sessions.length) {
      return {
        status: 400,
        body: {
          error: sessions.length
            ? `dayIndex must be an integer from 0 to ${sessions.length - 1}`
            : "This workout has no sessions to complete.",
        },
      };
    }
    const minutes = Number(durationMin);
    if (!Number.isFinite(minutes) || minutes <= 0 || minutes > 600) {
      return { status: 400, body: { error: "durationMin must be greater than 0 and at most 600" } };
    }
    const at = new Date().toISOString();
    // The Watch already saved this completion to iCloud (ForgeCompletion record
    // in the user's private CloudKit DB — written on-device, no iPhone needed).
    // The backend keeps the mirror below so the web history matches iCloud.
    const icloud = toCloudKitCompletionRecord({
      workoutId, dayIndex: idx, durationMin: minutes,
      userId: link.userId, at,
    });
    db.completions = db.completions || [];
    db.completions.unshift({
      uuid: "c_" + crypto.randomUUID(),
      deviceId, workoutId, dayIndex: idx, durationMin: minutes,
      avgHr: avgHr ?? null, source: source || "watchos-healthkit",
      userId: link.userId, email: link.email, at,
      icloud: {
        recordType: icloud.recordType,
        recordName: icloud.recordName,
        writtenBy: "watch",
        // Only accept a record type name from the Watch; ignore junk values.
        claimedByWatchAs: typeof icloudRecord === "string" && icloudRecord.trim()
          ? icloudRecord.trim() : "ForgeCompletion",
        status: "saved-to-icloud-by-watch",
      },
    });
    db.completions = db.completions.slice(0, 200);
    return { status: 200, body: { ok: true, icloud: db.completions[0].icloud } };
  });
  res.status(out.status).json(out.body);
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
// Pages builds use VITE_BASE=/python/, so their index.html requests
// /python/assets/... . Serve that prefix from the same dist when the built
// site is hosted at the root (e.g. behind a localhost:5000 tunnel).
app.use("/python", express.static(WEB_DIST));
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

// Final error middleware. The registration-time wrapper above routes every
// thrown/rejected handler error here. Always answer with JSON so a client's
// fetch().json() never has to parse an HTML error page, and so an async route
// can never take down the process.
app.use((err, req, res, next) => {
  if (res.headersSent) return next(err);
  // express.json() emits these before routing; keep the answer JSON-only so a
  // client's fetch().json() never has to parse Express's HTML error page.
  if (err?.type === "entity.too.large" || err?.status === 413 || err?.statusCode === 413) {
    return res.status(413).json({ error: "Request body too large." });
  }
  if (err?.type === "entity.parse.failed" || err instanceof SyntaxError) {
    return res.status(400).json({ error: "Invalid JSON body." });
  }
  const status = Number.isInteger(err?.status) && err.status >= 400 && err.status <= 599 ? err.status : 500;
  if (status >= 500) console.error("Request failed:", err?.message || err);
  res.status(status).json({ error: status >= 500 ? "Internal server error." : String(err?.message || "Request failed.") });
});

const PORT = Number(process.env.PORT || 5000);
app.listen(PORT, "0.0.0.0", () => {
  console.log(`SwimPlan server on :${PORT} | auth=sqlite-users | storage=sqlite | cloudkit=${cloudKitConfigured ? "configured" : "local-queue"} | ai=kilo-free`);
});
