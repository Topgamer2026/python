// Browser-only persistence for the static (GitHub Pages) build.
// Mirrors the shape of the server's SQLite store so the same React UI and the
// same /api/* surface keep working without a backend. Data lives in this
// browser's localStorage; accounts use PBKDF2 via Web Crypto.

const DB_KEY = "swimplan-static-db-v1";
const SESSION_KEY = "swimplan-static-session-v1";
const ITERATIONS = 120000;

function readDb() {
  try {
    const raw = localStorage.getItem(DB_KEY);
    const parsed = raw ? JSON.parse(raw) : null;
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

function writeDb(db) {
  try { localStorage.setItem(DB_KEY, JSON.stringify(db)); }
  catch (err) { console.warn("SwimPlan storage is full or unavailable:", err); }
}

export function getDb() { return readDb(); }
export function saveDb(db) { writeDb(db); }

function collection(name) {
  const db = readDb();
  if (!Array.isArray(db[name])) db[name] = [];
  return { db, list: db[name] };
}

// ---------- sessions (kept outside the DB blob so `save(db)` can't clobber them) ----------
export function currentToken() {
  try { return localStorage.getItem(SESSION_KEY) || ""; } catch { return ""; }
}
export function setCurrentToken(token) {
  try {
    if (token) localStorage.setItem(SESSION_KEY, token);
    else localStorage.removeItem(SESSION_KEY);
  } catch { /* storage may be disabled */ }
}

export function newSessionToken() {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, b => b.toString(16).padStart(2, "0")).join("");
}

export function sessionExpiry() {
  return new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);
}

// ---------- password hashing ----------
function toHex(bytes) {
  return Array.from(new Uint8Array(bytes), b => b.toString(16).padStart(2, "0")).join("");
}
function fromHex(hex) {
  const out = new Uint8Array(Math.floor(String(hex).length / 2));
  for (let i = 0; i < out.length; i++) out[i] = parseInt(String(hex).slice(i * 2, i * 2 + 2), 16);
  return out;
}

async function derive(password, salt, length = 64) {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey("raw", enc.encode(String(password)), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits(
    { name: "PBKDF2", salt: enc.encode(String(salt)), iterations: ITERATIONS, hash: "SHA-256" },
    key, length * 8,
  );
  return new Uint8Array(bits);
}

export async function hashPassword(password) {
  const saltBytes = new Uint8Array(16);
  crypto.getRandomValues(saltBytes);
  const salt = toHex(saltBytes);
  const derived = await derive(password, salt);
  return `pbkdf2$${salt}$${toHex(derived)}`;
}

export async function verifyPassword(password, stored) {
  try {
    const [scheme, salt, hash] = String(stored || "").split("$");
    if (scheme !== "pbkdf2" || !salt || !hash) return false;
    const expected = fromHex(hash);
    const actual = await derive(password, salt, expected.length);
    if (actual.length !== expected.length) return false;
    let diff = 0;
    for (let i = 0; i < actual.length; i++) diff |= actual[i] ^ expected[i];
    return diff === 0;
  } catch { return false; }
}

// ---------- users / sessions ----------
export function getUserByEmail(email) {
  const { list } = collection("users");
  const clean = String(email || "").trim().toLowerCase();
  return list.find(u => u.email === clean) || null;
}
export function getUserById(id) {
  const { list } = collection("users");
  return list.find(u => u.id === id) || null;
}
export function createUser(rec) {
  const { db, list } = collection("users");
  list.push(rec);
  writeDb(db);
  return rec;
}
export function createSession(token, userId, expires) {
  const { db, list } = collection("sessions");
  list.push({ token, userId, expires: new Date(expires).toISOString() });
  writeDb(db);
}
export function getSessionUser(token) {
  if (!token) return null;
  const db = readDb();
  const session = (db.sessions || []).find(s => s.token === token);
  if (!session) return null;
  if (session.expires && new Date(session.expires).getTime() < Date.now()) return null;
  const user = (db.users || []).find(u => u.id === session.userId);
  return user ? { id: user.id, email: user.email, name: user.name } : null;
}
export function deleteSession(token) {
  const { db, list } = collection("sessions");
  db.sessions = list.filter(s => s.token !== token);
  writeDb(db);
}
