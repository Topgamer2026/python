// Auth: Replit-managed Clerk for browser Google/Apple sign-in.
// - Web: Clerk owns the browser session cookie.
// - Backend: server/src/index.js reads the authenticated Clerk session.
// - Watch: paired devices continue using their x-watch-device-id header.
import jwt from "jsonwebtoken";

export const authConfigured = Boolean(process.env.CLERK_SECRET_KEY);

// Keep bearer support for existing clients and local demo headers for development.
const JWT_SECRET = process.env.SUPABASE_JWT_SECRET || "";

export function authMiddleware(db) {
  return (req, res, next) => {
    const deviceId = req.header("x-watch-device-id");
    if (deviceId) req.watchDeviceId = deviceId;
    next();
  };
}

export function userFromRequest(req, db) {
  // Legacy bearer token support for existing clients.
  const h = req.header("authorization") || "";
  const m = h.match(/^Bearer (.+)$/);
  if (m) {
    try {
      const payload = JWT_SECRET ? jwt.verify(m[1], JWT_SECRET) : jwt.decode(m[1]);
      if (payload && (payload.sub || payload.user_id || payload.email)) {
        return {
          id: payload.sub || payload.user_id || "legacy-user",
          email: payload.email || "legacy@user",
          provider: payload.app_metadata?.provider || payload.provider || "legacy",
          demo: !JWT_SECRET,
        };
      }
    } catch {
      // Continue to watch-pairing or demo authentication.
    }
  }

  // Watch device header -> paired user.
  const deviceId = req.header("x-watch-device-id");
  if (deviceId && db) {
    const found = (db.devices || []).find((d) => d.deviceId === deviceId);
    if (found) {
      return {
        id: found.userId,
        email: found.email,
        provider: "watch-pairing",
        demo: false,
        watchDeviceId: deviceId,
      };
    }
  }

  // Demo fallback header for local development.
  const demoEmail = req.header("x-demo-email") || req.query.demoEmail;
  if (demoEmail) {
    return {
      id: "demo-user",
      email: demoEmail.toString(),
      provider: "demo",
      demo: true,
    };
  }
  return null;
}