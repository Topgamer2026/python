// Tiny file-backed store (no external DB needed for demo).
// Browser auth is handled by Clerk; workouts still live here + mirror to
// CloudKit so the Watch works standalone.
import fs from "node:fs";
import path from "node:path";

const DATA_DIR = path.join(process.cwd(), "data");
const FILE = path.join(DATA_DIR, "forge-data.json");

function ensure() {
  if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
  if (!fs.existsSync(FILE)) {
    fs.writeFileSync(FILE, JSON.stringify({ workouts: [], shares: [], templates: [], pairingCodes: [], devices: [], completions: [] }, null, 2));
  } else {
    // Backfill newer collections on old data files.
    try {
      const db = JSON.parse(fs.readFileSync(FILE, "utf-8"));
      let changed = false;
      for (const k of ["workouts", "shares", "templates", "pairingCodes", "devices", "completions"]) {
        if (!Array.isArray(db[k])) { db[k] = []; changed = true; }
      }
      if (changed) fs.writeFileSync(FILE, JSON.stringify(db, null, 2));
    } catch { /* load() will surface corrupt files */ }
  }
}

export function load() {
  ensure();
  return JSON.parse(fs.readFileSync(FILE, "utf-8"));
}
export function save(db) {
  ensure();
  fs.writeFileSync(FILE, JSON.stringify(db, null, 2));
}

// Pairing codes: web (Google/Apple login) -> standalone Watch (no phone).
// Watch has WiFi/cellular but no easy OAuth webview, so it types a 6-digit code.
export function createPairingCode(db, { userId, email }) {
  const code = String(Math.floor(100000 + Math.random() * 900000));
  const rec = { code, userId, email, createdAt: Date.now(), expiresAt: Date.now() + 10 * 60 * 1000, claimedBy: null };
  db.pairingCodes = [...(db.pairingCodes || []), rec].slice(-50);
  save(db);
  return rec;
}

export function claimPairingCode(db, code, watchDeviceId) {
  const rec = (db.pairingCodes || []).find((c) => c.code === String(code).trim());
  if (!rec) return { error: "Code not found. Check the web app for a fresh code." };
  if (Date.now() > rec.expiresAt) return { error: "Code expired. Generate a new one on the web app." };
  rec.claimedBy = watchDeviceId;
  // bind device -> user
  db.devices = db.devices || [];
  const existing = db.devices.find((d) => d.deviceId === watchDeviceId);
  if (existing) {
    existing.userId = rec.userId;
    existing.email = rec.email;
    existing.pairedAt = new Date().toISOString();
  } else {
    db.devices.push({ deviceId: watchDeviceId, userId: rec.userId, email: rec.email, pairedAt: new Date().toISOString(), platform: "watchOS-standalone" });
  }
  save(db);
  return { userId: rec.userId, email: rec.email };
}

export function userIdForDevice(db, deviceId) {
  const d = (db.devices || []).find((x) => x.deviceId === deviceId);
  return d ? { userId: d.userId, email: d.email } : null;
}
