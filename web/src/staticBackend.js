// Static (GitHub Pages) backend.
//
// GitHub Pages serves files only — no Node, no SQLite, no reverse proxy. This
// module installs a fetch shim that answers every /api/* call the React app
// already makes, using localStorage for persistence and the browser's Web
// Crypto for accounts. Nothing in the UI had to be removed: the same agent,
// web search, file encoders, share codes, templates and watch view run here.
//
// It is installed only when VITE_STATIC is true (see main.jsx / vite.config.js).

import {
  generateWorkout, generateWorkoutWithAI, streamWorkoutWithAI,
} from "./lib/agent.js";
import { webSearch } from "./lib/webSearch.js";
import { publicSports, validatePromptForSport, detectSport, getSport } from "./lib/sports.js";
import { sessionToFileInput, encodeWorkoutFile, workoutFilename } from "./lib/workoutFile.js";
import { sessionToFitInput, encodeFitWorkout, fitFilename } from "./lib/fitFile.js";
import {
  getDb, saveDb, currentToken, setCurrentToken, newSessionToken, sessionExpiry,
  getUserByEmail, getUserById, createUser, createSession, getSessionUser,
  deleteSession, hashPassword, verifyPassword,
} from "./lib/localDb.js";
import { createShare, shareDetail, addComment, toggleStar, displayName } from "./lib/sharing.js";

const BASE_URL = import.meta.env.BASE_URL || "/";
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const DUP_EMAIL = "An account with that email already exists.";
const SHARE_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
// Only catalog ids are valid sport selections. getSport() falls back to
// swimming for anything unknown, so validate explicitly before using it.
const SPORT_IDS = new Set(publicSports().map(s => s.id));
function knownSport(id) {
  return SPORT_IDS.has(String(id ?? "").trim().toLowerCase());
}
function normalizeProfile(value) {
  return value && typeof value === "object" && !Array.isArray(value) ? value : {};
}

// ---------- tiny response helpers ----------
function json(body, status = 200, headers = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", ...headers },
  });
}
function binary(bytes, { type = "application/octet-stream", filename = "", extra = {} } = {}) {
  const headers = { "Content-Type": type, ...extra };
  if (filename) headers["Content-Disposition"] = `attachment; filename="${filename}"`;
  return new Response(bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes), { headers });
}

function uuid(prefix = "") {
  return prefix + (globalThis.crypto?.randomUUID?.() || `${Date.now().toString(36)}${Math.random().toString(36).slice(2)}`);
}

// ---------- embedded share payloads (work across devices on a static host) ----------
// A share code alone only works in the browser that created it. By also
// encoding the plan into the URL, the Watch (a different device) can open it
// without any server. The short code still works exactly as before.
function encodePayload(obj) {
  const bytes = new TextEncoder().encode(JSON.stringify(obj));
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
function decodePayload(str) {
  try {
    const b64 = String(str).replace(/-/g, "+").replace(/_/g, "/");
    const bin = atob(b64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return JSON.parse(new TextDecoder().decode(bytes));
  } catch { return null; }
}
function embeddedPayload() {
  const sources = [window.location.search, window.location.hash.replace(/^#/, "")];
  for (const source of sources) {
    const params = new URLSearchParams(source);
    const data = params.get("d");
    if (!data) continue;
    const payload = decodePayload(data);
    if (payload?.workout) return payload;
  }
  return null;
}
function shareUrl(code, workout) {
  const path = `${BASE_URL.replace(/\/$/, "")}/watch/${code}`;
  const url = new URL(path, window.location.origin);
  url.searchParams.set("d", encodePayload({ code, workout }));
  url.hash = "";
  return url.href;
}
function findShared(code) {
  const clean = String(code || "").toUpperCase().trim();
  const db = getDb();
  const share = (db.shares || []).find(s => s.code === clean);
  if (share) {
    const workout = (db.workouts || []).find(w => w.id === share.workoutId);
    if (workout) return { code: clean, workout };
  }
  const embedded = embeddedPayload();
  if (embedded && (!embedded.code || embedded.code === clean)) {
    return { code: clean, workout: embedded.workout };
  }
  return null;
}
// Match the server's two distinct 404s for a live share code whose workout was
// removed (an embedded ?d= payload is still served by findShared above).
function shareLookupError(code) {
  const clean = String(code || "").toUpperCase().trim();
  const db = getDb();
  const share = (db.shares || []).find(s => s.code === clean);
  if (share && !(db.workouts || []).some(w => w.id === share.workoutId)) {
    return "That workout was deleted. Generate a new plan on your computer.";
  }
  return "Code not found. On your computer, tap 'Send to Watch' for a fresh code.";
}
// The social link embeds the plan too, so another device can open it without
// a server. Comments and stars live in this browser's share record.
function socialShareUrl(code, workout) {
  const path = `${BASE_URL.replace(/\/$/, "")}/s/${code}`;
  const url = new URL(path, window.location.origin);
  url.searchParams.set("d", encodePayload({ code, workout }));
  return url.href;
}
function ensureShared(code) {
  const clean = String(code || "").toUpperCase().trim();
  const found = findShared(clean);
  if (!found) return null;
  const db = getDb();
  db.shares = db.shares || [];
  db.workouts = db.workouts || [];
  let share = db.shares.find(s => s.code === clean || s.workoutId === found.workout.id);
  if (!share) {
    share = {
      code: clean,
      workoutId: found.workout.id,
      ownerId: found.workout.ownerId || null,
      ownerEmail: found.workout.ownerEmail || null,
      createdAt: found.workout.createdAt || new Date().toISOString(),
      comments: [], stars: [],
    };
    db.shares.unshift(share);
  }
  if (!db.workouts.some(w => w.id === found.workout.id)) db.workouts.unshift(found.workout);
  saveDb(db);
  return { db, share, workout: found.workout };
}
function sessionForDay(workout, day) {
  const sessions = workout?.sessions || [];
  const n = parseInt(day, 10);
  if (Number.isInteger(n)) return sessions.find(s => s.day === n) || sessions[n - 1];
  return sessions[0];
}
function newShareCode(db) {
  for (let i = 0; i < 50; i++) {
    let code = "";
    for (let j = 0; j < 6; j++) code += SHARE_ALPHABET[Math.floor(Math.random() * SHARE_ALPHABET.length)];
    if (!(db.shares || []).some(s => s.code === code)) return code;
  }
  return "W" + Date.now().toString(36).toUpperCase().slice(-5);
}

function saveGenerated(user, workout) {
  const db = getDb();
  db.workouts = db.workouts || [];
  db.workouts.unshift({ ...workout, ownerId: user.id, ownerEmail: user.email, status: "draft" });
  db.workouts = db.workouts.slice(0, 100);
  saveDb(db);
}
function requireUser() {
  const user = getSessionUser(currentToken());
  return user ? { user } : { error: "Sign in to continue.", status: 401 };
}
function argsFrom(body) {
  const prompt = String(body?.prompt || "");
  // Treat a non-object profile (null, string, array, ...) as empty so a
  // malformed request cannot throw in the fetch shim.
  const profile = normalizeProfile(body?.profile);
  if (!prompt && Object.keys(profile).length === 0) {
    return { error: "Pick a sport and describe the workout you want, e.g. '3 run days, endurance, 30 min'." };
  }
  const rawSport = profile.sport;
  const hasSport = rawSport !== undefined && rawSport !== null && String(rawSport).trim() !== "";
  if (hasSport && !knownSport(rawSport)) return { error: "Unknown sport." };
  const sport = hasSport ? String(rawSport).trim().toLowerCase() : (detectSport(prompt) || "swimming");
  const validation = validatePromptForSport(prompt, sport);
  if (!validation.ok) return { validation };
  return { prompt, profile, user: { weightKg: Number(body?.weightKg) || 75 }, useWebSearch: body?.useWebSearch === true };
}

// ---------- meta (same feature map as the server, static-mode notes) ----------
function meta() {
  return json({
    app: "SwimPlan — multi-sport workout generator (GitHub Pages edition)",
    sports: {
      list: "GET /api/sports → catalog of selectable sports",
      validate: "POST /api/sports/validate { prompt, sport } → { ok, reason?, choices? }",
      ids: publicSports().map((s) => s.id),
    },
    mode: "static / in-browser backend",
    storage: "this browser's localStorage (accounts, plans, templates, shares, completions)",
    auth: { configured: true, provider: "browser PBKDF2 accounts", mode: "email + password, session in localStorage" },
    sharing: {
      create: "POST /api/shares { workoutId } (signed in) → { code, url, watchUrl } — public /s/:code link",
      open: "GET /api/shares/:code (public — decodes the plan from the share URL) → workout + comments + stars",
      comment: "POST /api/shares/:code/comments { text } (signed in) — stored in this browser only",
      star: "POST /api/shares/:code/star (signed in) — toggles this account's star in this browser",
    },
    appleWatch: {
      supported: true,
      how: "web-view",
      needsIPhone: true,
      needsCompanionApp: false,
      needsIcloudPassword: false,
      computerFlow: "Generate a multi-sport workout plan in chat, then download an individually named Apple .workout file for each session.",
      watchFlow: "Transfer the downloaded .workout file to iPhone, tap it, and use Fitness → Add to put the sport-specific workout on Apple Watch.",
      limitation: "On a static host the Watch share link carries the plan in its URL, so no server is needed. The .workout byte format is experimental and community reverse-engineered; Apple may change it.",
      endpoints: {
        share: "POST /api/workouts/:id/share (signed in) → { code, url }",
        sendEmail: "POST /api/workouts/:id/watch-email { email } (signed in) → saves the REQUIRED address; browser emails the attached .workout files through a keyless relay",
        completed: "POST /api/share/:code/complete { dayIndex } (public) → records a finished session and returns { watchEmail } for the automatic email",
        openOnWatch: "GET /api/share/:code (public — decodes the plan from the share URL)",
        workoutFile: "POST /api/workout-file { session } → Apple .workout bytes (experimental)",
        fitFile: "POST /api/workout-fit { session, poolLength? } → sport-specific FIT derived from the plan",
        templates: "GET/POST /api/templates, DELETE /api/templates/:id",
      },
      credit: {
        format: "Workout-file byte format: reverse-engineered schema documented by matjic/ios-workout-generator (Apache-2.0); swim encoding calibrated against real captures.",
        workflow: "Download-and-import flow inspired by Workflow, an app powered by Code Canvas Complete.",
      },
    },
    agent: {
      type: "JarvisClaw free keyless text API (CORS-enabled) → Pollinations → Kilo Gateway → local deterministic fallback",
      storage: "localStorage",
      endpoint: "POST /api/agent/generate { prompt, profile }",
      streamEndpoint: "POST /api/agent/generate/stream → SSE: status, search, delta, fallback, result, error",
      webSearch: {
        endpoint: "POST /api/web-search { query, maxResults? }",
        providers: "Tavily → Firecrawl → Parallel → Exa → DuckDuckGo (keyless, automatic fallback)",
        integrated: "Set useWebSearch: true on generation calls to add live web context to the AI prompt.",
      },
    },
  });
}

// ---------- route handler ----------
async function handle(pathname, method, body, init, url) {
  const authToken = currentToken();
  let match;

  // Bare /api is not an endpoint; the server's app.use("/api") catch-all
  // answers it with JSON rather than letting the SPA return index.html.
  if (pathname === "/api") return json({ error: `Unknown API route: ${method} /` }, 404);

  // ---- auth ----
  if (pathname === "/api/auth/register" && method === "POST") {
    const email = String(body?.email || "").trim().toLowerCase();
    const password = String(body?.password || "");
    const name = String(body?.name || "").trim().slice(0, 80);
    if (!EMAIL_RE.test(email)) return json({ error: "Enter a valid email address." }, 400);
    if (password.length < 8) return json({ error: "Password must be at least 8 characters." }, 400);
    if (getUserByEmail(email)) return json({ error: DUP_EMAIL }, 409);
    const id = uuid("u_");
    const passwordHash = await hashPassword(password);
    // hashPassword yields to the event loop, so a second concurrent register
    // can pass the check above while this one is hashing. Re-check with no await
    // before createUser so check + insert are atomic (mirrors the server's
    // withDb lock) and the loser gets the same 409 instead of a duplicate user.
    if (getUserByEmail(email)) return json({ error: DUP_EMAIL }, 409);
    const user = createUser({ id, email, passwordHash, name, createdAt: new Date().toISOString() });
    const token = newSessionToken();
    createSession(token, id, sessionExpiry());
    setCurrentToken(token);
    return json({ user: { id, email, name }, token }, 201);
  }
  if (pathname === "/api/auth/login" && method === "POST") {
    const email = String(body?.email || "").trim().toLowerCase();
    const password = String(body?.password || "");
    const record = getUserByEmail(email);
    if (!record || !(await verifyPassword(password, record.passwordHash))) {
      return json({ error: "Email or password is incorrect." }, 401);
    }
    const token = newSessionToken();
    createSession(token, record.id, sessionExpiry());
    setCurrentToken(token);
    return json({ user: { id: record.id, email: record.email, name: record.name }, token });
  }
  if (pathname === "/api/auth/logout" && method === "POST") {
    deleteSession(authToken);
    setCurrentToken("");
    return json({ ok: true });
  }
  if (pathname === "/api/auth/me" && method === "GET") {
    return json({ user: getSessionUser(authToken) });
  }

  if (pathname === "/api/meta" && method === "GET") return meta();

  // ---- sports catalog + prompt/sport compatibility check ----
  if (pathname === "/api/sports" && method === "GET") {
    return json({ sports: publicSports() });
  }
  if (pathname === "/api/sports/validate" && method === "POST") {
    const a = requireUser(); if (a.error) return json({ error: a.error }, a.status);
    const prompt = String(body?.prompt || "").trim();
    if (!prompt) return json({ error: "Type a workout request first." }, 400);
    const rawSport = body?.sport;
    const hasSport = rawSport !== undefined && rawSport !== null && String(rawSport).trim() !== "";
    if (hasSport && !knownSport(rawSport)) return json({ error: "Unknown sport." }, 400);
    // Missing/empty sport keeps the legacy swimming default.
    const sport = hasSport ? String(rawSport).trim().toLowerCase() : "swimming";
    return json(validatePromptForSport(prompt, sport));
  }

  // ---- keyless web search ----
  if (pathname === "/api/web-search" && method === "POST") {
    const a = requireUser(); if (a.error) return json({ error: a.error }, a.status);
    const query = String(body?.query || "").trim();
    if (!query) return json({ error: "Enter a search query." }, 400);
    const rawMaxResults = Number(body?.maxResults);
    const maxResults = Math.round(Math.min(10, Math.max(1, rawMaxResults === 0 ? 1 : rawMaxResults || 5)));
    try {
      const { results, provider, attempts } = await webSearch(query, { maxResults });
      return json({ results, provider, attempts });
    } catch (err) {
      return json({ error: `Web search unavailable: ${err.message}` }, 502);
    }
  }

  // ---- agent ----
  if (pathname === "/api/agent/generate" && method === "POST") {
    const a = requireUser(); if (a.error) return json({ error: a.error }, a.status);
    const args = argsFrom(body);
    if (args.error) return json({ error: args.error }, 400);
    if (args.validation) return json({ error: args.validation.reason, validation: args.validation }, 400);
    const full = { ...args.profile, email: a.user.email };
    let workout, visuals = [], source = "local";
    try {
      const generated = await generateWorkoutWithAI({ prompt: args.prompt, profile: full, user: args.user, useWebSearch: args.useWebSearch });
      const { visuals: found, ...plan } = generated;
      workout = plan;
      visuals = found || [];
      source = plan.source === "pollinations-free" ? "pollinations-free" : "kilo-free";
    } catch (err) {
      console.warn(`AI generation unavailable (${err.message}); using local planner.`);
      workout = generateWorkout({ prompt: args.prompt, profile: full, user: args.user });
    }
    saveGenerated(a.user, workout);
    return json({ workout, owner: a.user, source, visuals });
  }

  if (pathname === "/api/agent/generate/stream" && method === "POST") {
    const a = requireUser(); if (a.error) return json({ error: a.error }, a.status);
    const args = argsFrom(body);
    if (args.error) return json({ error: args.error }, 400);
    if (args.validation) return json({ error: args.validation.reason, validation: args.validation }, 400);
    const full = { ...args.profile, email: a.user.email };
    const encoder = new TextEncoder();
    let cancelled = false;
    const localAbort = new AbortController();
    const onAbort = () => { cancelled = true; localAbort.abort(); };
    const clientSignal = init?.signal;
    if (clientSignal?.aborted) onAbort();
    clientSignal?.addEventListener?.("abort", onAbort, { once: true });

    const stream = new ReadableStream({
      start(controller) {
        const send = (event, data) => {
          if (cancelled) return;
          try { controller.enqueue(encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)); }
          catch { /* stream closed */ }
        };
        (async () => {
          try {
            let result;
            try {
              result = await streamWorkoutWithAI({
                prompt: args.prompt, profile: full, user: args.user,
                signal: localAbort.signal, useWebSearch: args.useWebSearch,
                onProgress: (event) => {
                  if (event.type === "status" || event.type === "search" || event.type === "delta") send(event.type, event);
                },
              });
            } catch (err) {
              if (cancelled) return;
              send("fallback", { reason: String(err.message || err) });
              result = { workout: generateWorkout({ prompt: args.prompt, profile: full, user: args.user }), source: "local" };
            }
            if (cancelled) return;
            saveGenerated(a.user, result.workout);
            send("result", { ...result, owner: a.user });
          } catch (err) {
            send("error", { error: `Could not build that plan: ${err.message}` });
          } finally {
            clientSignal?.removeEventListener?.("abort", onAbort);
            try { controller.close(); } catch { /* already closed */ }
          }
        })();
      },
      cancel() { cancelled = true; localAbort.abort(); },
    });
    return new Response(stream, {
      headers: {
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-cache, no-transform",
        Connection: "keep-alive",
      },
    });
  }

  // ---- share codes: computer creates, Watch opens ----
  if ((match = pathname.match(/^\/api\/workouts\/([^/]+)\/share$/)) && method === "POST") {
    const a = requireUser(); if (a.error) return json({ error: a.error }, a.status);
    const db = getDb();
    const w = (db.workouts || []).find(x => x.id === decodeURIComponent(match[1]));
    if (!w) return json({ error: "Workout not found" }, 404);
    if (!(w.ownerId === a.user.id || w.ownerEmail === a.user.email)) {
      return json({ error: "That plan belongs to a different account." }, 403);
    }
    db.shares = db.shares || [];
    const existing = db.shares.find(s => s.workoutId === w.id);
    if (existing) return json({ ok: true, code: existing.code, url: shareUrl(existing.code, w), workoutId: w.id, reused: true });
    const code = newShareCode(db);
    db.shares.unshift({ code, workoutId: w.id, ownerId: a.user.id, ownerEmail: a.user.email, createdAt: new Date().toISOString() });
    db.shares = db.shares.slice(0, 200);
    saveDb(db);
    return json({ ok: true, code, url: shareUrl(code, w), workoutId: w.id });
  }

  // Required email for the Send-to-Watch flow. Saved on the workout so the
  // watch view can email the plan again the moment a session is marked done.
  if ((match = pathname.match(/^\/api\/workouts\/([^/]+)\/watch-email$/)) && method === "POST") {
    const a = requireUser(); if (a.error) return json({ error: a.error }, a.status);
    const email = String(body?.email ?? "").trim().toLowerCase();
    if (!EMAIL_RE.test(email)) return json({ error: "Enter a valid email address to send the workout to." }, 400);
    const db = getDb();
    const w = (db.workouts || []).find(x => x.id === decodeURIComponent(match[1]));
    if (!w) return json({ error: "Workout not found" }, 404);
    if (!(w.ownerId === a.user.id || w.ownerEmail === a.user.email)) {
      return json({ error: "That plan belongs to a different account." }, 403);
    }
    w.watchEmail = email;
    w.watchEmailAt = new Date().toISOString();
    db.shares = db.shares || [];
    let share = db.shares.find(s => s.workoutId === w.id);
    if (!share) {
      share = { code: newShareCode(db), workoutId: w.id, ownerId: a.user.id, ownerEmail: a.user.email, createdAt: new Date().toISOString() };
      db.shares.unshift(share);
      db.shares = db.shares.slice(0, 200);
    }
    saveDb(db);
    return json({
      ok: true, email, workoutId: w.id,
      code: share.code, url: shareUrl(share.code, w), workout: w,
    });
  }

  if ((match = pathname.match(/^\/api\/share\/([^/]+)\/download\.(workout|fit)$/)) && method === "GET") {
    const found = findShared(decodeURIComponent(match[1]));
    if (!found) return json({ error: shareLookupError(decodeURIComponent(match[1])) }, 404);
    const session = sessionForDay(found.workout, url.searchParams.get("day"));
    if (!session) return json({ error: "No session to encode." }, 404);
    try {
      if (match[2] === "workout") {
        const input = sessionToFileInput(session, { name: `${getSport(session.sport).label} — ${session.title}` });
        const { bytes } = encodeWorkoutFile(input);
        return binary(bytes, {
          filename: workoutFilename(input.name, session?.sport || input.activity),
          extra: { "X-Workout-Experimental": "community reverse-engineered format; verify on device" },
        });
      }
      const pool = url.searchParams.get("pool") ?? url.searchParams.get("poolLength") ?? 25;
      const input = sessionToFitInput(session, { poolLength: pool, poolLengthUnit: url.searchParams.get("unit") || url.searchParams.get("poolUnit") || undefined });
      const { bytes } = encodeFitWorkout(input);
      return binary(bytes, {
        type: "application/vnd.ant.fit",
        filename: fitFilename(input.name),
        extra: { "X-Fit-Sport": `${input.sport || "swimming"}/${input.subSport || "lapSwimming"}`, "X-Fit-Pool-Length": String(input.poolLength), "X-Fit-Pool-Unit": String(input.poolLengthUnit) },
      });
    } catch (e) {
      const extension = match[2] === "workout" ? ".workout" : ".fit";
      return json({ error: `Could not encode ${extension} file: ${e.message}` }, 400);
    }
  }

  if ((match = pathname.match(/^\/api\/share\/([^/]+)$/)) && method === "GET") {
    const found = findShared(decodeURIComponent(match[1]));
    if (!found) return json({ error: shareLookupError(decodeURIComponent(match[1])) }, 404);
    return json({ ok: true, code: found.code, workout: found.workout });
  }

  // Mark a session done from the Watch web view. Works with a short code on a
  // real server and with the embedded ?d= payload on GitHub Pages.
  if ((match = pathname.match(/^\/api\/share\/([^/]+)\/complete$/)) && method === "POST") {
    const code = String(decodeURIComponent(match[1])).toUpperCase().trim();
    const found = ensureShared(code);
    if (!found) return json({ error: shareLookupError(code) }, 404);
    const sessions = found.workout.sessions || [];
    const raw = body?.dayIndex;
    const idx = typeof raw === "string" ? Number(raw) : raw;
    if (!Number.isInteger(idx) || idx < 0 || idx >= sessions.length) {
      return json({
        error: sessions.length
          ? `dayIndex must be an integer from 0 to ${sessions.length - 1}`
          : "This workout has no sessions to complete.",
      }, 400);
    }
    const at = new Date().toISOString();
    const db = found.db || getDb();
    db.completions = db.completions || [];
    db.completions.unshift({
      uuid: uuid("c_"), workoutId: found.workout.id, dayIndex: idx, at,
      durationMin: Number(sessions[idx].estimatedMin) || 0,
      source: "web-watch-view",
      userId: found.workout.ownerId || null,
      email: found.workout.watchEmail || found.workout.ownerEmail || null,
    });
    db.completions = db.completions.slice(0, 200);
    found.workout.lastCompletedAt = at;
    saveDb(db);
    return json({
      ok: true, code, workoutId: found.workout.id, dayIndex: idx, completedAt: at,
      watchEmail: found.workout.watchEmail || null,
    });
  }

  // ---- social shares: public plan page + account comments/stars ----
  if (pathname === "/api/shares" && method === "POST") {
    const a = requireUser(); if (a.error) return json({ error: a.error }, a.status);
    const db = getDb();
    const result = createShare(db, {
      workoutId: String(body?.workoutId || ""),
      user: a.user,
      makeCode: newShareCode,
    });
    if (result.error) return json({ error: result.error }, result.status);
    saveDb(db);
    return json({
      ok: true, code: result.share.code,
      url: socialShareUrl(result.share.code, result.workout),
      watchUrl: shareUrl(result.share.code, result.workout),
      workoutId: result.workout.id, reused: result.reused,
    });
  }

  if ((match = pathname.match(/^\/api\/shares\/([^/]+)\/comments$/)) && method === "POST") {
    const a = requireUser(); if (a.error) return json({ error: a.error }, a.status);
    const found = ensureShared(decodeURIComponent(match[1]));
    if (!found) return json({ error: "Share link not found." }, 404);
    const result = addComment(found.db, found.share.code, a.user, body?.text, { makeId: () => uuid("c_") });
    if (result.error) return json({ error: result.error }, result.status);
    saveDb(found.db);
    return json({ ok: true, comment: result.comment });
  }

  if ((match = pathname.match(/^\/api\/shares\/([^/]+)\/star$/)) && method === "POST") {
    const a = requireUser(); if (a.error) return json({ error: a.error }, a.status);
    const found = ensureShared(decodeURIComponent(match[1]));
    if (!found) return json({ error: "Share link not found." }, 404);
    const result = toggleStar(found.db, found.share.code, a.user);
    if (result.error) return json({ error: result.error }, result.status);
    saveDb(found.db);
    return json({ ok: true, ...result });
  }

  if ((match = pathname.match(/^\/api\/shares\/([^/]+)$/)) && method === "GET") {
    const found = ensureShared(decodeURIComponent(match[1]));
    if (!found) {
      // Let the shared helper choose the message so a share whose workout was
      // deleted reports the same error as the server's shareDetail.
      const detail = shareDetail(getDb(), decodeURIComponent(match[1]), null, getUserById);
      return json({ error: detail.error || "Share link not found. Ask for a fresh link." }, detail.status || 404);
    }
    const viewer = getSessionUser(currentToken());
    const detail = shareDetail(found.db, found.share.code, viewer, getUserById);
    if (detail.error) return json({ error: detail.error }, detail.status);
    return json({ ...detail, viewer: viewer ? { id: viewer.id, name: displayName(viewer) } : null });
  }

  // ---- file encoders for hand-edited builder sessions ----
  if (pathname === "/api/workout-file" && method === "POST") {
    const a = requireUser(); if (a.error) return json({ error: a.error }, a.status);
    const { session, name, vars } = body || {};
    if (!session || !Array.isArray(session.blocks)) {
      return json({ error: "Send { session: { title, day, warmup, cooldown, blocks: [{ name, reps, restSec }] }, vars?, name? }." }, 400);
    }
    try {
      const input = sessionToFileInput(session, { ...(name ? { name } : {}), vars: vars || {} });
      const { bytes } = encodeWorkoutFile(input);
      return binary(bytes, {
        filename: workoutFilename(input.name, session?.sport || input.activity),
        extra: { "X-Workout-Experimental": "community reverse-engineered format; verify on device" },
      });
    } catch (e) { return json({ error: `Could not encode .workout file: ${e.message}` }, 400); }
  }

  if (pathname === "/api/workout-fit" && method === "POST") {
    const a = requireUser(); if (a.error) return json({ error: a.error }, a.status);
    const { session, name, vars, poolLength, poolLengthUnit, pool } = body || {};
    if (!session || !Array.isArray(session.blocks)) {
      return json({ error: "Send { session: { title, day, warmup, cooldown, blocks: [{ name, reps, restSec }] }, vars?, name?, poolLength? }." }, 400);
    }
    try {
      const input = sessionToFitInput(session, { ...(name ? { name } : {}), vars: vars || {}, poolLength: poolLength ?? pool, poolLengthUnit });
      const { bytes } = encodeFitWorkout(input);
      return binary(bytes, {
        type: "application/vnd.ant.fit",
        filename: fitFilename(input.name),
        extra: { "X-Fit-Sport": `${input.sport || "swimming"}/${input.subSport || "lapSwimming"}`, "X-Fit-Pool-Length": String(input.poolLength), "X-Fit-Pool-Unit": String(input.poolLengthUnit) },
      });
    } catch (e) { return json({ error: `Could not encode .fit file: ${e.message}` }, 400); }
  }

  // ---- templates ----
  if (pathname === "/api/templates" && method === "GET") {
    const a = requireUser(); if (a.error) return json({ error: a.error }, a.status);
    const db = getDb();
    const mine = (db.templates || []).filter(t => t.ownerId === a.user.id || t.ownerEmail === a.user.email);
    return json({ templates: mine });
  }
  if (pathname === "/api/templates" && method === "POST") {
    const a = requireUser(); if (a.error) return json({ error: a.error }, a.status);
    const { name, spec } = body || {};
    if (!name || !spec || !Array.isArray(spec.blocks)) {
      return json({ error: "Send { name, spec: { warmup, cooldown, estimatedMin, blocks: [{ name, reps, restSec }], variables? } }." }, 400);
    }
    const variables = Array.isArray(spec.variables)
      ? spec.variables.filter(v => v && v.name).map(v => ({ name: String(v.name).slice(0, 30), default: v.default ?? "" })).slice(0, 20)
      : [];
    const db = getDb();
    db.templates = db.templates || [];
    const t = {
      id: uuid("t_"), name: String(name).slice(0, 80),
      spec: { warmup: spec.warmup || "", cooldown: spec.cooldown || "", estimatedMin: spec.estimatedMin || 30, blocks: spec.blocks.slice(0, 20), variables },
      ownerId: a.user.id, ownerEmail: a.user.email, createdAt: new Date().toISOString(),
    };
    db.templates.unshift(t);
    db.templates = db.templates.slice(0, 100);
    saveDb(db);
    return json({ template: t });
  }
  if ((match = pathname.match(/^\/api\/templates\/([^/]+)$/)) && method === "DELETE") {
    const a = requireUser(); if (a.error) return json({ error: a.error }, a.status);
    const db = getDb();
    const i = (db.templates || []).findIndex(t => t.id === decodeURIComponent(match[1]));
    if (i < 0) return json({ error: "Template not found" }, 404);
    const t = db.templates[i];
    if (!(t.ownerId === a.user.id || t.ownerEmail === a.user.email)) {
      return json({ error: "That template belongs to a different account." }, 403);
    }
    db.templates.splice(i, 1);
    saveDb(db);
    return json({ ok: true });
  }

  // ---- workouts ----
  if (pathname === "/api/workouts" && method === "GET") {
    const a = requireUser(); if (a.error) return json({ error: a.error }, a.status);
    const mine = (getDb().workouts || []).filter(w => w.ownerId === a.user.id).slice(0, 100);
    return json({ workouts: mine });
  }
  if ((match = pathname.match(/^\/api\/workouts\/([^/]+)\/clone$/)) && method === "POST") {
    const a = requireUser(); if (a.error) return json({ error: a.error }, a.status);
    const db = getDb();
    const w = (db.workouts || []).find(x => x.id === decodeURIComponent(match[1]));
    if (!w) return json({ error: "Workout not found" }, 404);
    if (!(w.ownerId === a.user.id || w.ownerEmail === a.user.email)) {
      return json({ error: "That plan belongs to a different account." }, 403);
    }
    const copy = JSON.parse(JSON.stringify(w));
    copy.id = uuid("w_");
    copy.createdAt = new Date().toISOString();
    copy.status = "draft";
    copy.clonedFrom = w.id;
    delete copy.pushedAt; delete copy.sync;
    for (const s of copy.sessions || []) for (const b of s.blocks || []) b.id = uuid("b_");
    db.workouts.unshift(copy);
    db.workouts = db.workouts.slice(0, 100);
    saveDb(db);
    return json({ workout: copy });
  }
  if ((match = pathname.match(/^\/api\/workouts\/([^/]+)\/push$/)) && method === "POST") {
    const a = requireUser(); if (a.error) return json({ error: a.error }, a.status);
    const db = getDb();
    const w = (db.workouts || []).find(x => x.id === decodeURIComponent(match[1]));
    if (!w) return json({ error: "Workout not found" }, 404);
    if (!(w.ownerId === a.user.id || w.ownerEmail === a.user.email)) {
      return json({ error: "That plan belongs to a different account." }, 403);
    }
    db.shares = db.shares || [];
    let share = db.shares.find(s => s.workoutId === w.id);
    if (!share) {
      share = { code: newShareCode(db), workoutId: w.id, ownerId: a.user.id, ownerEmail: a.user.email, createdAt: new Date().toISOString() };
      db.shares.unshift(share);
      db.shares = db.shares.slice(0, 200);
    }
    // Match the server: the legacy push response stays deprecated, but a
    // paired Watch polls /api/watch/pending for this status.
    w.status = "pushed-to-watch";
    w.pushedAt = new Date().toISOString();
    saveDb(db);
    return json({
      ok: true, workoutId: w.id, code: share.code, url: shareUrl(share.code, w),
      deprecated: "Native auto-push is not supported. Use the code + url above on the Watch browser, then enter intervals in Workout → the session's sport → Custom.",
      cloudKitNote: "local-browser",
    });
  }
  if ((match = pathname.match(/^\/api\/workouts\/([^/]+)$/)) && method === "GET") {
    const a = requireUser(); if (a.error) return json({ error: a.error }, a.status);
    const w = (getDb().workouts || []).find(x => x.id === decodeURIComponent(match[1]));
    if (!w) return json({ error: "Workout not found" }, 404);
    if (!(w.ownerId === a.user.id || w.ownerEmail === a.user.email)) {
      return json({ error: "That plan belongs to a different account." }, 403);
    }
    return json({ workout: w });
  }

  // ---- pairing (native Watch app creates/claims codes) ----
  if (pathname === "/api/pairing/create" && method === "POST") {
    const a = requireUser(); if (a.error) return json({ error: a.error }, a.status);
    const db = getDb();
    db.pairingCodes = db.pairingCodes || [];
    let code = "";
    do { code = String(Math.floor(100000 + Math.random() * 900000)); }
    while (db.pairingCodes.some(p => p.code === code && !p.claimedAt));
    db.pairingCodes.unshift({ code, userId: a.user.id, email: a.user.email, createdAt: new Date().toISOString(), claimedBy: null });
    db.pairingCodes = db.pairingCodes.slice(0, 200);
    saveDb(db);
    return json({ code, expiresInSec: 600, howTo: "On the Watch app type this 6-digit code. Watch needs only WiFi/cellular." });
  }
  if (pathname === "/api/pairing/claim" && method === "POST") {
    const { code, watchName } = body || {};
    const device = String(body?.watchDeviceId || "").trim();
    if (!code || !device) return json({ error: "Send { code, watchDeviceId }" }, 400);
    const db = getDb();
    const rec = (db.pairingCodes || []).find(p => p.code === String(code).trim() && !p.claimedAt && !p.claimedBy);
    if (!rec) return json({ error: "Invalid or expired pairing code." }, 400);
    if (new Date(rec.createdAt).getTime() + 600000 < Date.now()) return json({ error: "Pairing code expired." }, 400);
    rec.claimedAt = new Date().toISOString();
    rec.claimedBy = device;
    db.devices = db.devices || [];
    let linked = db.devices.find(d => d.deviceId === device);
    if (!linked) {
      linked = { deviceId: device, userId: rec.userId, email: rec.email, pairedAt: rec.claimedAt };
      db.devices.unshift(linked);
    }
    // Already paired: keep the original owner, and report the account this
    // watch is actually linked to (same as the server backend).
    if (watchName) linked.watchName = watchName;
    saveDb(db);
    return json({ ok: true, userId: linked.userId, email: linked.email, message: "Watch paired. It can now poll /api/watch/pending standalone." });
  }

  // ---- watch-only polling / completions ----
  const watchDeviceId = (() => {
    const headers = init?.headers;
    if (!headers) return "";
    if (typeof headers.get === "function") return String(headers.get("x-watch-device-id") || "").trim();
    if (Array.isArray(headers)) {
      return String((headers.find(h => String(h[0] || "").toLowerCase() === "x-watch-device-id") || [])[1] || "").trim();
    }
    // Plain objects are case-sensitive: normalize the keys first.
    for (const [key, value] of Object.entries(headers)) {
      if (String(key).toLowerCase() === "x-watch-device-id") return String(value ?? "").trim();
    }
    return "";
  })();

  if (pathname === "/api/watch/pending" && method === "GET") {
    if (!watchDeviceId) return json({ error: "Missing x-watch-device-id header" }, 400);
    const db = getDb();
    const link = (db.devices || []).find(d => d.deviceId === watchDeviceId);
    if (!link) return json({ error: "Watch not paired. Claim a pairing code first.", needPairing: true }, 401);
    const mine = (db.workouts || []).filter(w => (w.ownerId === link.userId || w.ownerEmail === link.email) && (w.status === "pushed-to-watch" || w.status === "shared-to-watch-web-view"));
    return json({ ok: true, email: link.email, count: mine.length, workouts: mine });
  }
  if (pathname === "/api/watch/complete" && method === "POST") {
    if (!watchDeviceId) return json({ error: "Missing x-watch-device-id" }, 400);
    const { workoutId, dayIndex, durationMin, avgHr, source, icloudRecord } = body || {};
    const db = getDb();
    const link = (db.devices || []).find(d => d.deviceId === watchDeviceId);
    if (!link) return json({ error: "Watch not paired. Claim a pairing code first.", needPairing: true }, 401);
    if (!workoutId) return json({ error: "Send { workoutId, dayIndex, durationMin }" }, 400);
    const w = (db.workouts || []).find(x => x.id === workoutId);
    if (!w) return json({ error: "Workout not found" }, 404);
    if (!(w.ownerId === link.userId || w.ownerEmail === link.email)) {
      return json({ error: "That plan belongs to a different account." }, 403);
    }
    const sessions = w.sessions || [];
    const idx = dayIndex ?? 0;
    if (!Number.isInteger(idx) || idx < 0 || idx >= sessions.length) {
      return json({
        error: sessions.length
          ? `dayIndex must be an integer from 0 to ${sessions.length - 1}`
          : "This workout has no sessions to complete.",
      }, 400);
    }
    const minutes = Number(durationMin);
    if (!Number.isFinite(minutes) || minutes <= 0 || minutes > 600) {
      return json({ error: "durationMin must be greater than 0 and at most 600" }, 400);
    }
    const at = new Date().toISOString();
    db.completions = db.completions || [];
    db.completions.unshift({
      uuid: uuid("c_"),
      deviceId: watchDeviceId, workoutId, dayIndex: idx, durationMin: minutes,
      avgHr: avgHr ?? null, source: source || "watchos-healthkit", userId: link.userId, email: link.email, at,
      icloud: {
        recordType: "ForgeCompletion",
        recordName: `${workoutId}-day${idx}-${Math.floor(new Date(at).getTime() / 1000)}`,
        writtenBy: "watch",
        // Only a record type name from the Watch; ignore junk values.
        claimedByWatchAs: typeof icloudRecord === "string" && icloudRecord.trim()
          ? icloudRecord.trim() : "ForgeCompletion",
        status: "saved-to-icloud-by-watch",
      },
    });
    db.completions = db.completions.slice(0, 200);
    saveDb(db);
    return json({ ok: true, icloud: db.completions[0].icloud });
  }
  if (pathname === "/api/completions" && method === "GET") {
    const a = requireUser(); if (a.error) return json({ error: a.error }, a.status);
    const mine = (getDb().completions || []).filter(c => c.userId === a.user.id || c.email === a.user.email);
    return json({ completions: mine });
  }

  // Express reports the path relative to its "/api" mount for unknown routes.
  return json({ error: `Unknown API route: ${method} ${pathname.replace(/^\/api/, "") || "/"}` }, 404);
}

// ---------- fetch shim ----------
export function installStaticBackend() {
  if (globalThis.__swimplanStaticInstalled) return;
  globalThis.__swimplanStaticInstalled = true;
  const originalFetch = globalThis.fetch.bind(globalThis);

  globalThis.fetch = async function staticFetch(input, init = {}) {
    let url, method, body = null;
    if (typeof input === "string" || input instanceof URL) {
      url = new URL(String(input), window.location.href);
      method = String(init.method || "GET").toUpperCase();
      body = init.body;
    } else if (input && typeof input === "object" && "url" in input) {
      url = new URL(input.url, window.location.href);
      method = String(input.method || init.method || "GET").toUpperCase();
      body = init.body ?? (await input.clone().text().catch(() => null));
    } else {
      return originalFetch(input, init);
    }

    // Only intercept calls to THIS origin. External endpoints such as
    // https://ai-gateway.kilo.ai/api/v1/chat/completions also contain "/api/"
    // in their pathname and must go to the real network. Bare /api is included
    // so it can be answered with the same JSON 404 as the Express catch-all.
    const isApi = url.pathname === "/api" || url.pathname.startsWith("/api/");
    if (url.origin !== window.location.origin || !isApi) return originalFetch(input, init);

    let parsed = null;
    if (typeof body === "string" && body) {
      try { parsed = JSON.parse(body); }
      catch { return json({ error: 'Invalid JSON body.' }, 400); }
    } else if (body && typeof body === "object" && !(body instanceof ArrayBuffer) && !ArrayBuffer.isView(body)) {
      parsed = body;
    }
    try {
      return await handle(url.pathname, method, parsed, init, url);
    } catch (err) {
      console.error("Static backend error:", err);
      return json({ error: String(err?.message || err) }, 500);
    }
  };
}
