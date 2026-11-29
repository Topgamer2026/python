// Local real authentication: scrypt password hashes + random session tokens.
// No external identity provider, no demo identities.
import crypto from "node:crypto";
import { promisify } from "node:util";
import { getSessionUser, deleteSession } from "./store.js";

const scrypt = promisify(crypto.scrypt);
export const SESSION_COOKIE = "swimplan_session";
export const SESSION_DAYS = 7;

export function hashPassword(password) {
  return (async () => {
    const salt = crypto.randomBytes(16).toString("hex");
    const derived = await scrypt(String(password), salt, 64);
    return `scrypt$${salt}$${derived.toString("hex")}`;
  })();
}

export function verifyPassword(password, stored) {
  return (async () => {
    try {
      const [scheme, salt, hash] = String(stored || "").split("$");
      if (scheme !== "scrypt" || !salt || !hash) return false;
      const expected = Buffer.from(hash, "hex");
      const derived = await scrypt(String(password), salt, expected.length);
      return expected.length === derived.length && crypto.timingSafeEqual(expected, derived);
    } catch {
      return false;
    }
  })();
}

export function newSessionToken() {
  return crypto.randomBytes(32).toString("base64url");
}

export function sessionExpiry() {
  return new Date(Date.now() + SESSION_DAYS * 24 * 60 * 60 * 1000);
}

function parseCookies(header = "") {
  const out = {};
  for (const part of header.split(";")) {
    const i = part.indexOf("=");
    if (i < 0) continue;
    out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

export function tokenFromRequest(req) {
  const cookie = parseCookies(req.headers.cookie)[SESSION_COOKIE];
  if (cookie) return cookie;
  const auth = req.headers.authorization || "";
  const m = auth.match(/^Bearer\s+(.+)$/i);
  return m ? m[1] : null;
}

export function userFromRequest(req) {
  return getSessionUser(tokenFromRequest(req));
}

export function clearSession(req) {
  deleteSession(tokenFromRequest(req));
}

function secureCookie(req) {
  // Behind a trusted HTTPS proxy, X-Forwarded-Proto tells us the browser is
  // on HTTPS even though Express sees plain HTTP internally.
  if (process.env.NODE_ENV === "production" && process.env.COOKIE_SECURE === "1") return true;
  return Boolean(req?.secure);
}

export function sessionCookie(token, expires, req) {
  const parts = [
    `${SESSION_COOKIE}=${encodeURIComponent(token)}`,
    "HttpOnly",
    "SameSite=Lax",
    "Path=/",
    `Max-Age=${Math.floor((expires.getTime() - Date.now()) / 1000)}`,
  ];
  if (secureCookie(req)) parts.push("Secure");
  return parts.join("; ");
}

export function expiredCookie(req) {
  const parts = [`${SESSION_COOKIE}=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0`];
  if (secureCookie(req)) parts.push("Secure");
  return parts.join("; ");
}

export const authConfigured = true;
