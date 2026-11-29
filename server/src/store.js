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

// Multiple server processes (or a worker) can share data/forge.sqlite. SQLite
// answers a competing writer with SQLITE_BUSY (errcode 5) or SQLITE_LOCKED
// (errcode 6) instead of waiting, which used to surface as a 500 on save and
// generation endpoints. Recognize both the numeric code and the text forms.
function isBusyError(err) {
  const code = Number(err?.errcode);
  if (Number.isInteger(code) && (code % 256 === 5 || code % 256 === 6)) return true;
  return /database (is\s+)?locked|SQLITE_(BUSY|LOCKED)/i.test(String(err?.message || err?.errstr || ""));
}

const sleepBuffer = new Int32Array(new SharedArrayBuffer(4));
function sleepSync(ms) {
  // Every store write is synchronous; Atomics.wait gives a real short backoff
  // without spinning the CPU or turning save() into an async function.
  Atomics.wait(sleepBuffer, 0, 0, ms);
}

// PRAGMA busy_timeout (set in open()) already waits up to 5s for the lock.
// Retry also covers cases the pragma cannot handle, such as a transaction that
// must be restarted after another process committed. Only busy errors retry;
// constraint/validation errors keep their existing behavior.
function withWriteRetry(fn, { attempts = 4, backoffMs = 25 } = {}) {
  for (let attempt = 0; ; attempt++) {
    try {
      return fn();
    } catch (err) {
      if (!isBusyError(err) || attempt >= attempts - 1) throw err;
      sleepSync(backoffMs * (attempt + 1));
    }
  }
}

function keyFor(collection, rec) {
  if (collection === "workouts" || collection === "templates") return rec.id;
  if (collection === "shares" || collection === "pairingCodes") return rec.code;
  if (collection === "devices") return rec.deviceId;
  if (collection === "completions") {
    // One row per completion, not per workout: a plan can be done on several
    // days and more than once per day. The key stays stable across load→save
    // (uuid/at are stored on the record) so upserts never duplicate or collapse.
    const unique = rec.uuid || rec.id || rec.at || JSON.stringify(rec);
    return `${rec.workoutId || ""}:${rec.dayIndex ?? 0}:${unique}`;
  }
  return rec.id || rec.workoutId || `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

function open() {
  if (db) return db;
  fs.mkdirSync(DATA_DIR, { recursive: true });
  db = new DatabaseSync(DB_FILE);
  db.exec("PRAGMA journal_mode = WAL");
  // Wait for another connection's write lock instead of failing immediately
  // with SQLITE_BUSY. The retry wrapper below handles the remaining cases.
  db.exec("PRAGMA busy_timeout = 5000");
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
  withWriteRetry(() => {
    for (const c of COLLECTIONS) {
      for (const rec of Array.isArray(legacy[c]) ? legacy[c] : []) {
        try {
          insert[c].run(String(keyFor(c, rec)), JSON.stringify(rec));
        } catch (err) {
          if (isBusyError(err)) throw err; // let the whole import retry
          // skip duplicate/invalid records
        }
      }
    }
  });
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

// Upsert per record instead of deleting/reinserting whole collections: with
// concurrent requests a stale snapshot must never wipe a newer record. The
// optional `deletes` map (collection -> keys) is an explicit list produced by
// withDb() from a freshly loaded snapshot — it is the only way a save can
// remove rows, so a plain save(data) still never infers deletions.
export function save(data, deletes = {}) {
  const conn = open();
  withWriteRetry(() => {
    // Acquire the write lock up front: a deferred BEGIN that upgrades to a
    // write can fail with SQLITE_BUSY even when busy_timeout is set.
    conn.exec("BEGIN IMMEDIATE");
    try {
      for (const c of COLLECTIONS) {
        // Capped collections (`.slice(0, N)`) drop old records from the snapshot.
        // Because save() only upserts, those rows used to survive forever; delete
        // them here, inside the same transaction as the upserts.
        const gone = deletes[c];
        if (gone?.length) {
          const del = conn.prepare(`DELETE FROM ${TABLE[c]} WHERE key = ?`);
          for (const key of gone) del.run(String(key));
        }
        const upsert = conn.prepare(
          `INSERT INTO ${TABLE[c]} (key, data) VALUES (?, ?)
           ON CONFLICT(key) DO UPDATE SET data = excluded.data`,
        );
        for (const rec of Array.isArray(data?.[c]) ? data[c] : []) {
          upsert.run(String(keyFor(c, rec)), JSON.stringify(rec));
        }
      }
      conn.exec("COMMIT");
    } catch (err) {
      // BEGIN itself may have failed, in which case there is no transaction.
      try { conn.exec("ROLLBACK"); } catch { /* no active transaction */ }
      throw err;
    }
  });
  return data;
}

// Explicit removal for the few delete endpoints. Never inferred from a
// standalone save(); withDb() supplies its own key list for capped arrays.
export function removeRecord(collection, key) {
  if (!TABLE[collection]) return false;
  const conn = open();
  const result = withWriteRetry(() =>
    conn.prepare(`DELETE FROM ${TABLE[collection]} WHERE key = ?`).run(String(key)));
  return result.changes > 0;
}

function keysFor(collection, arr) {
  return new Set((Array.isArray(arr) ? arr : []).map((rec) => String(keyFor(collection, rec))));
}

// Serialize load → modify → save: a snapshot loaded before another request
// writes must never be written back over that newer state. Registration reuses
// this same lock for its email check + insert (its callback ignores the loaded
// snapshot, so the trailing save leaves the collections unchanged). save()
// only upserts the six collection tables; auth tables are never bulk-replaced.
// Keys present in the freshly loaded snapshot but gone after the callback were
// explicitly evicted (a `.slice()` cap, a `splice`, ...) and are deleted in the
// same transaction as the upserts. This is safe under concurrency because the
// snapshot is taken inside the lock: a newer record written by another request
// has a key this snapshot never saw and is therefore never deleted.
let writeChain = Promise.resolve();
export function withDb(fn) {
  const result = writeChain.then(async () => {
    const data = load();
    const before = {};
    for (const c of COLLECTIONS) before[c] = keysFor(c, data[c]);
    const value = await fn(data);
    const deletes = {};
    for (const c of COLLECTIONS) {
      const after = keysFor(c, data[c]);
      const gone = [...before[c]].filter((key) => !after.has(key));
      if (gone.length) deletes[c] = gone;
    }
    save(data, deletes);
    return value;
  });
  // One failed request must not leave every later request stuck behind it.
  writeChain = result.then(() => undefined, () => undefined);
  return result;
}

// Pairing codes: web -> standalone Watch (no phone required).
// These helpers only mutate `data`; withDb() owns the save so the write stays
// inside the lock.
export function createPairingCode(data, { userId, email }) {
  const code = String(Math.floor(100000 + Math.random() * 900000));
  const rec = { code, userId, email, createdAt: Date.now(), expiresAt: Date.now() + 10 * 60 * 1000, claimedBy: null };
  data.pairingCodes = [...(data.pairingCodes || []), rec].slice(-50);
  return rec;
}

export function claimPairingCode(data, code, watchDeviceId) {
  const rec = (data.pairingCodes || []).find((c) => c.code === String(code).trim());
  // A code is single-use: once claimed it cannot be replayed from a second
  // device. withDb() wraps this check-and-write so two claims cannot both pass.
  if (!rec || rec.claimedBy || rec.claimedAt) return { error: "Invalid or expired pairing code." };
  if (Date.now() > rec.expiresAt) return { error: "Pairing code expired." };
  const claimedAt = new Date().toISOString();
  rec.claimedBy = watchDeviceId;
  rec.claimedAt = claimedAt;
  data.devices = data.devices || [];
  const existing = data.devices.find((d) => d.deviceId === watchDeviceId);
  if (existing) {
    // Already paired: keep the original owner (static backend does the same),
    // and report the account this watch is actually linked to.
    existing.pairedAt = claimedAt;
    return { userId: existing.userId, email: existing.email };
  }
  data.devices.push({ deviceId: watchDeviceId, userId: rec.userId, email: rec.email, pairedAt: claimedAt, platform: "watchOS-standalone" });
  return { userId: rec.userId, email: rec.email };
}

export function userIdForDevice(data, deviceId) {
  const d = (data.devices || []).find((x) => x.deviceId === deviceId);
  return d ? { userId: d.userId, email: d.email } : null;
}

// ---------- Real auth (SQLite) ----------
export function createUser({ id, email, passwordHash, name }) {
  const conn = open();
  withWriteRetry(() => conn.prepare("INSERT INTO users (id, email, password_hash, name, created_at) VALUES (?, ?, ?, ?, ?)")
    .run(id, email.toLowerCase(), passwordHash, name || null, new Date().toISOString()));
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
  withWriteRetry(() => conn.prepare("INSERT INTO sessions (token, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)")
    .run(token, userId, new Date().toISOString(), expiresAt.toISOString()));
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
    withWriteRetry(() => conn.prepare("DELETE FROM sessions WHERE token = ?").run(token));
    return null;
  }
  return { id: row.id, email: row.email, name: row.name, createdAt: row.created_at, provider: "local", demo: false };
}

export function deleteSession(token) {
  if (!token) return;
  const conn = open();
  withWriteRetry(() => conn.prepare("DELETE FROM sessions WHERE token = ?").run(token));
}
