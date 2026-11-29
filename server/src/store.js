// Local SQLite store (Node built-in `node:sqlite`, no external database).
// Collections are kept as JSON documents in a single table per collection so
// the rest of the app can keep using the simple load()/save() object API.
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const DATA_DIR = path.join(ROOT, "data");
const DB_FILE = path.join(DATA_DIR, "forge.sqlite");
const LEGACY_FILE = path.join(DATA_DIR, "forge-data.json");

const COLLECTIONS = ["workouts", "shares", "templates", "pairingCodes", "devices", "completions"];
// Auth data lives in its own tables with dedicated queries (never bulk-replaced
// by save()) so sessions and credentials stay consistent under concurrent use.
const TABLE = {
  workouts: "workouts",
  shares: "shares",
  templates: "templates",
  pairingCodes: "pairing_codes",
  devices: "devices",
  completions: "completions",
};

let db = null;

function keyFor(collection, rec) {
  if (collection === "workouts" || collection === "templates") return rec.id;
  if (collection === "shares" || collection === "pairingCodes") return rec.code;
  if (collection === "devices") return rec.deviceId;
  return rec.id || rec.workoutId || `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

function open() {
  if (db) return db;
  fs.mkdirSync(DATA_DIR, { recursive: true });
  db = new DatabaseSync(DB_FILE);
  db.exec("PRAGMA journal_mode = WAL");
  for (const name of Object.values(TABLE)) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS ${name} (
        seq INTEGER PRIMARY KEY AUTOINCREMENT,
        key TEXT UNIQUE,
        data TEXT NOT NULL
      )
    `);
  }
  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      email TEXT NOT NULL UNIQUE,
      password_hash TEXT NOT NULL,
      name TEXT,
      created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS sessions (
      token TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      created_at TEXT NOT NULL,
      expires_at TEXT NOT NULL,
      FOREIGN KEY (user_id) REFERENCES users(id)
    );
    CREATE INDEX IF NOT EXISTS sessions_user_idx ON sessions(user_id);
  `);
  migrateLegacy();
  return db;
}

function migrateLegacy() {
  if (!fs.existsSync(LEGACY_FILE)) return;
  const count = db.prepare("SELECT COUNT(*) AS n FROM workouts").get().n;
  if (count > 0) return;
  let legacy;
  try {
    legacy = JSON.parse(fs.readFileSync(LEGACY_FILE, "utf-8"));
  } catch {
    return;
  }
  const insert = {};
  for (const c of COLLECTIONS) insert[c] = db.prepare(`INSERT INTO ${TABLE[c]} (key, data) VALUES (?, ?)`);
  for (const c of COLLECTIONS) {
    for (const rec of Array.isArray(legacy[c]) ? legacy[c] : []) {
      try {
        insert[c].run(String(keyFor(c, rec)), JSON.stringify(rec));
      } catch {
        // skip duplicate/invalid records
      }
    }
  }
}

export function load() {
  const conn = open();
  const result = {};
  for (const c of COLLECTIONS) {
    result[c] = conn
      .prepare(`SELECT data FROM ${TABLE[c]} ORDER BY seq ASC`)
      .all()
      .map((row) => JSON.parse(row.data));
  }
  return result;
}

export function save(data) {
  const conn = open();
  conn.exec("BEGIN");
  try {
    for (const c of COLLECTIONS) {
      conn.exec(`DELETE FROM ${TABLE[c]}`);
      const insert = conn.prepare(`INSERT INTO ${TABLE[c]} (key, data) VALUES (?, ?)`);
      for (const rec of Array.isArray(data?.[c]) ? data[c] : []) {
        insert.run(String(keyFor(c, rec)), JSON.stringify(rec));
      }
    }
    conn.exec("COMMIT");
  } catch (err) {
    conn.exec("ROLLBACK");
    throw err;
  }
  return data;
}

// Pairing codes: web -> standalone Watch (no phone required).
export function createPairingCode(data, { userId, email }) {
  const code = String(Math.floor(100000 + Math.random() * 900000));
  const rec = { code, userId, email, createdAt: Date.now(), expiresAt: Date.now() + 10 * 60 * 1000, claimedBy: null };
  data.pairingCodes = [...(data.pairingCodes || []), rec].slice(-50);
  save(data);
  return rec;
}

export function claimPairingCode(data, code, watchDeviceId) {
  const rec = (data.pairingCodes || []).find((c) => c.code === String(code).trim());
  if (!rec) return { error: "Code not found. Check the web app for a fresh code." };
  if (Date.now() > rec.expiresAt) return { error: "Code expired. Generate a new one on the web app." };
  rec.claimedBy = watchDeviceId;
  data.devices = data.devices || [];
  const existing = data.devices.find((d) => d.deviceId === watchDeviceId);
  if (existing) {
    existing.userId = rec.userId;
    existing.email = rec.email;
    existing.pairedAt = new Date().toISOString();
  } else {
    data.devices.push({ deviceId: watchDeviceId, userId: rec.userId, email: rec.email, pairedAt: new Date().toISOString(), platform: "watchOS-standalone" });
  }
  save(data);
  return { userId: rec.userId, email: rec.email };
}

export function userIdForDevice(data, deviceId) {
  const d = (data.devices || []).find((x) => x.deviceId === deviceId);
  return d ? { userId: d.userId, email: d.email } : null;
}

// ---------- Real auth (SQLite) ----------
export function createUser({ id, email, passwordHash, name }) {
  const conn = open();
  conn.prepare("INSERT INTO users (id, email, password_hash, name, created_at) VALUES (?, ?, ?, ?, ?)")
    .run(id, email.toLowerCase(), passwordHash, name || null, new Date().toISOString());
  return getUserById(id);
}

export function getUserByEmail(email) {
  const conn = open();
  const row = conn.prepare("SELECT id, email, password_hash, name, created_at FROM users WHERE email = ?")
    .get(String(email || "").toLowerCase());
  return row || null;
}

export function getUserById(id) {
  const conn = open();
  const row = conn.prepare("SELECT id, email, name, created_at FROM users WHERE id = ?").get(id);
  return row || null;
}

export function createSession(token, userId, expiresAt) {
  const conn = open();
  conn.prepare("INSERT INTO sessions (token, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)")
    .run(token, userId, new Date().toISOString(), expiresAt.toISOString());
}

export function getSessionUser(token) {
  if (!token) return null;
  const conn = open();
  const row = conn.prepare(`
    SELECT u.id, u.email, u.name, u.created_at, s.expires_at
    FROM sessions s JOIN users u ON u.id = s.user_id
    WHERE s.token = ?
  `).get(token);
  if (!row) return null;
  if (new Date(row.expires_at).getTime() < Date.now()) {
    conn.prepare("DELETE FROM sessions WHERE token = ?").run(token);
    return null;
  }
  return { id: row.id, email: row.email, name: row.name, createdAt: row.created_at, provider: "local", demo: false };
}

export function deleteSession(token) {
  if (!token) return;
  open().prepare("DELETE FROM sessions WHERE token = ?").run(token);
}
