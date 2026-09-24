import express from "express";
import cors from "cors";
import path from "node:path";
import dotenv from "dotenv";
import { clerkMiddleware, getAuth } from "@clerk/express";
import { publishableKeyFromHost } from "@clerk/shared/keys";
import { generateWorkout } from "./agent.js";
import { load, save, createPairingCode, claimPairingCode } from "./store.js";
import { pushToCloudKit, cloudKitConfigured, toCloudKitCompletionRecord } from "./cloudkit.js";
import { userFromRequest, authConfigured } from "./auth.js";
import { CLERK_PROXY_PATH, clerkProxyMiddleware, getClerkProxyHost } from "./middlewares/clerkProxyMiddleware.js";

dotenv.config();
const app = express();

// The Clerk proxy must be mounted before body parsers so its raw responses stream correctly.
app.use(CLERK_PROXY_PATH, clerkProxyMiddleware());
app.use(cors({ credentials: true, origin: true }));
app.use(clerkMiddleware((req) => ({
  publishableKey: publishableKeyFromHost(getClerkProxyHost(req) || "", process.env.CLERK_PUBLISHABLE_KEY),
})));
app.use(express.json({ limit: "1mb" }));

// ---------- helpers ----------
function requireUser(req, res, next) {
  const db = load();
  const clerkAuth = getAuth(req);
  const userId = clerkAuth?.userId || clerkAuth?.sessionClaims?.sub;
  const claims = clerkAuth?.sessionClaims || {};
  const user = userId
    ? {
        id: userId,
        email: claims.email || claims.email_address || `${userId}@clerk.local`,
        provider: "clerk",
        demo: false,
      }
    : userFromRequest(req, db);
  if (!user) return res.status(401).json({ error: "Not signed in. Use Google/Apple on the web, or pair the Watch with a code." });
  req.user = user;
  req.db = db;
  next();
}

// ---------- public meta ----------
app.get("/api/meta", (req, res) => {
  res.json({
    app: "SwimPlan — web-only swimming workout generator",
    auth: { configured: authConfigured, provider: "Replit-managed Clerk", mode: authConfigured ? "managed Google/Apple OAuth" : "demo" },
    cloudKit: { configured: cloudKitConfigured, container: process.env.CLOUDKIT_CONTAINER || null, note: "Apple's built-in Workout app does not accept web or iCloud imports; copy the swim intervals into Pool Swim → Custom." },
    watch: {
      standalone: true,
      needsIPhone: false,
      syncModes: ["icloud-cloudkit", "direct-https-polling"],
      pairing: "POST /api/pairing/claim { code, watchDeviceId } with x-watch-device-id header afterwards",
      doneFlow: "Watch saves HKWorkout + writes ForgeCompletion record to iCloud private DB (on-device, no iPhone), then mirrors to POST /api/watch/complete; web reads GET /api/completions",
    },
    agent: { type: "own-built (no external LLM key needed)", endpoint: "POST /api/agent/generate { prompt, profile }" },
  });
});

// ---------- agent ----------
app.post("/api/agent/generate", requireUser, (req, res) => {
  const { prompt = "", profile = {} } = req.body || {};
  if (!prompt && Object.keys(profile).length === 0) {
    return res.status(400).json({ error: "Tell the swim planner something, e.g. '3 swim days, freestyle endurance, 30 min'." });
  }
  const workout = generateWorkout({ prompt, profile: { ...profile, email: req.user.email }, user: { weightKg: Number(req.body?.weightKg) || 75 } });
  const db = req.db;
  db.workouts = db.workouts || [];
  db.workouts.unshift({ ...workout, ownerId: req.user.id, ownerEmail: req.user.email, status: "draft" });
  db.workouts = db.workouts.slice(0, 100);
  save(db);
  res.json({ workout, owner: req.user });
});

// ---------- workouts ----------
app.get("/api/workouts", requireUser, (req, res) => {
  const mine = (req.db.workouts || []).filter((w) => w.ownerId === req.user.id || req.user.demo);
  res.json({ workouts: mine });
});

// Push to Watch: queues for iCloud/CloudKit + marks ready for direct Watch polling.
app.post("/api/workouts/:id/push", requireUser, async (req, res) => {
  const db = req.db;
  const w = (db.workouts || []).find((x) => x.id === req.params.id);
  if (!w) return res.status(404).json({ error: "Workout not found" });
  const result = await pushToCloudKit({ workout: w, userId: req.user.id });
  w.status = "pushed-to-watch";
  w.pushedAt = new Date().toISOString();
  w.sync = result;
  save(db);
  res.json({
    ok: true,
    workoutId: w.id,
    ...result,
    watchSteps: [
      "On your Apple Watch (Forge Watch app, WiFi/cellular ON, no iPhone needed): it auto-syncs.",
      "If using iCloud mode: same Apple ID signed in -> CloudKit subscription fires -> workout appears.",
      "If using direct mode: Watch polls GET /api/watch/pending with your pairing — workout appears in seconds.",
      "Tap Start on the Watch to log it to HealthKit (HKWorkout).",
    ],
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
  const mine = all.filter((c) => c.userId === req.user.id || c.email === req.user.email || req.user.demo);
  res.json({ completions: mine });
});

// ---------- serve web build (single-port deploy) ----------
const WEB_DIST = path.join(process.cwd(), "web", "dist");
app.use(express.static(WEB_DIST));
app.get("*", (req, res, next) => {
  if (req.path.startsWith("/api/")) return next();
  res.sendFile(path.join(WEB_DIST, "index.html"), (err) => {
    if (err) {
      // web not built yet -> helpful message
      res.status(200).send(`<h1>SwimPlan backend is running ✅</h1><p>API: <a href="/api/meta">/api/meta</a></p><p>Build the web UI: <code>npm --prefix web install && npm --prefix web run build</code> then reload.</p>`);
    }
  });
});

const PORT = Number(process.env.PORT || 5000);
app.listen(PORT, "0.0.0.0", () => {
  console.log(`SwimPlan server on :${PORT} | auth=${authConfigured ? "clerk" : "demo"} | cloudkit=${cloudKitConfigured ? "configured" : "local-queue"}`);
});
