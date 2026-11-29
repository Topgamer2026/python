// Social workout sharing: public share links with account-owned comments and
// stars. The share record already exists for the Watch web view, so this adds
// two optional fields to it (comments[], stars[]) instead of a new collection.
//
// This module has no Node-only imports: web/src/lib/sharing.js is a
// byte-identical copy used by the static (localStorage) backend. Keep in sync.

export const MAX_COMMENTS = 200;
export const MAX_COMMENT_LENGTH = 500;

export function displayName(user, fallback = "Swimmer") {
  if (!user) return fallback;
  const name = String(user.name || "").trim();
  if (name) return name.slice(0, 80);
  const email = String(user.email || "").split("@")[0].trim();
  return email ? email.slice(0, 80) : fallback;
}

function findShare(db, code) {
  const clean = String(code || "").toUpperCase().trim();
  if (!clean) return null;
  return (db.shares || []).find((s) => s.code === clean) || null;
}

function findWorkout(db, id) {
  return (db.workouts || []).find((w) => w.id === id) || null;
}

// Create (or reuse the Watch code for) a public share of one of the user's
// saved plans. `makeCode(db)` is injected so tests are deterministic.
export function createShare(db, { workoutId, user, makeCode, now }) {
  const workout = findWorkout(db, workoutId);
  if (!workout) return { error: "Workout not found", status: 404 };
  if (!user || !(workout.ownerId === user.id || workout.ownerEmail === user.email)) {
    return { error: "That plan belongs to a different account.", status: 403 };
  }
  db.shares = db.shares || [];
  let share = db.shares.find((s) => s.workoutId === workout.id);
  const reused = Boolean(share);
  if (!share) {
    share = {
      code: makeCode(db),
      workoutId: workout.id,
      ownerId: user.id,
      ownerEmail: user.email,
      createdAt: now || new Date().toISOString(),
    };
    db.shares.unshift(share);
    db.shares = db.shares.slice(0, 200);
  }
  share.comments ||= [];
  share.stars ||= [];
  return { share, workout, reused };
}

// Public read: the plan, its comments, the star count and the viewer's state.
// `lookupUser(id)` resolves display names; it is optional for localStorage.
export function shareDetail(db, code, viewer, lookupUser) {
  const share = findShare(db, code);
  if (!share) return { error: "Share link not found. Ask for a fresh link.", status: 404 };
  const workout = findWorkout(db, share.workoutId);
  if (!workout) return { error: "That workout is no longer available.", status: 404 };
  share.comments ||= [];
  share.stars ||= [];
  const ownerRecord = typeof lookupUser === "function" ? lookupUser(share.ownerId) : null;
  const comments = share.comments.map((c) => ({
    id: c.id,
    authorId: c.authorId,
    authorName: c.authorName || displayName(
      typeof lookupUser === "function" ? lookupUser(c.authorId) : null,
    ),
    text: String(c.text || ""),
    createdAt: c.createdAt || null,
  }));
  return {
    ok: true,
    code: share.code,
    workout,
    owner: displayName(ownerRecord || { name: share.ownerName, email: share.ownerEmail }),
    createdAt: share.createdAt || null,
    comments,
    stars: share.stars.length,
    starredByMe: Boolean(viewer && share.stars.includes(viewer.id)),
  };
}

export function addComment(db, code, user, rawText, { now, makeId } = {}) {
  const share = findShare(db, code);
  if (!share || !findWorkout(db, share.workoutId)) {
    return { error: "Share link not found.", status: 404 };
  }
  const text = String(rawText || "").trim().slice(0, MAX_COMMENT_LENGTH);
  if (!text) return { error: "Write a comment first.", status: 400 };
  share.comments ||= [];
  const comment = {
    id: makeId ? makeId() : `c_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`,
    authorId: user.id,
    authorName: displayName(user),
    text,
    createdAt: now || new Date().toISOString(),
  };
  share.comments.push(comment);
  share.comments = share.comments.slice(-MAX_COMMENTS);
  return { comment };
}

// One endpoint toggles, so the link can be starred and unstarred by the same
// account without the UI having to track whether it is currently starred.
export function toggleStar(db, code, user) {
  const share = findShare(db, code);
  if (!share || !findWorkout(db, share.workoutId)) {
    return { error: "Share link not found.", status: 404 };
  }
  share.stars ||= [];
  const index = share.stars.indexOf(user.id);
  const starred = index < 0;
  if (starred) share.stars.push(user.id);
  else share.stars.splice(index, 1);
  return { starred, stars: share.stars.length };
}
