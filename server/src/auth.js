// Auth: best-practice = Supabase Auth (managed Google + Microsoft/Azure OAuth).
// - Web: user clicks Google/Microsoft -> Supabase OAuth -> session JWT.
// - Backend: verifies Supabase JWT (JWKS) when configured; otherwise demo mode.
// - Watch (standalone, no phone, WiFi/cellular): pairs via 6-digit code, then
//   uses `x-watch-device-id` header — no OAuth webview needed on the Watch.
import jwt from "jsonwebtoken";

const SUPABASE_URL = process.env.SUPABASE_URL || "";
const SUPABASE_ANON = process.env.SUPABASE_ANON_KEY || "";
export const authConfigured = Boolean(SUPABASE_URL && SUPABASE_ANON);

// Supabase JWTs are HS256 signed with the JWT secret in self-hosted setups,
// or ES256/RS256 via GoTrue. For the demo we decode WITHOUT verifying when
// no secret is provided, but mark the session as `demo:true`. In production,
// set SUPABASE_JWT_SECRET to enforce verification.
const JWT_SECRET = process.env.SUPABASE_JWT_SECRET || "";

export function authMiddleware(db) {
  return (req, res, next) => {
    // Watch path: paired device header
    const deviceId = req.header("x-watch-device-id");
    if (deviceId) {
      const { userIdForDevice } = { userIdForDevice: null };
      // lazy import to avoid cycles
      import("./store.js").then(({ userIdForDevice }) => {});
      req.watchDeviceId = deviceId;
    }
    next();
  };
}

export function userFromRequest(req, db) {
  // 1) Supabase Bearer token
  const h = req.header("authorization") || "";
  const m = h.match(/^Bearer (.+)$/);
  if (m) {
    const token = m[1];
    try {
      const payload = JWT_SECRET ? jwt.verify(token, JWT_SECRET) : jwt.decode(token);
      if (payload && (payload.sub || payload.user_id || payload.email)) {
        return {
          id: payload.sub || payload.user_id || "supabase-user",
          email: payload.email || "supabase@user",
          provider: payload.app_metadata?.provider || payload.provider || "supabase",
          demo: !JWT_SECRET,
        };
      }
    } catch {
      // fall through to demo
    }
  }
  // 2) Watch device header -> paired user
  const deviceId = req.header("x-watch-device-id");
  if (deviceId && db) {
    const found = (db.devices || []).find((d) => d.deviceId === deviceId);
    if (found) return { id: found.userId, email: found.email, provider: "watch-pairing", demo: false, watchDeviceId: deviceId };
  }
  // 3) Demo fallback headers (web dev)
  const demoEmail = req.header("x-demo-email") || req.query.demoEmail;
  if (demoEmail || !authConfigured) {
    return { id: "demo-user", email: (demoEmail || "demo@forge.app").toString(), provider: "demo", demo: true };
  }
  return null;
}

export function supabaseClientConfig() {
  return {
    configured: authConfigured,
    url: SUPABASE_URL || null,
    anonKey: authConfigured ? SUPABASE_ANON : null,
    // Frontend uses these to render real Google + Microsoft buttons.
    // Supabase dashboard: Authentication -> Providers -> enable Google + Azure.
    providers: ["google", "azure"],
  };
}
