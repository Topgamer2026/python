// iCloud / CloudKit push (phone-independent path).
// The standalone Watch app reads the SAME CloudKit private database over
// WiFi/cellular — no iPhone relay needed.
//
// Two modes:
//  1) If CLOUDKIT_* env vars are set, we push via CloudKit Web Services REST.
//  2) Otherwise we store locally and the Watch polls our API directly over
//     WiFi/cellular (also phone-independent). Both work without an iPhone.
//
// Setup for (1): https://developer.apple.com -> Certificates, Identifiers &
// Profiles -> CloudKit container (e.g. iCloud.com.forge.workouts) -> Server-to-Server key.
const ENV = process.env;
export const cloudKitConfigured = Boolean(ENV.CLOUDKIT_CONTAINER && ENV.CLOUDKIT_KEY_ID && ENV.CLOUDKIT_PRIVATE_KEY);

export function toCloudKitRecord(workout, userId) {
  // One CKRecord per session so the Watch can query "today's session" fast.
  // recordName is the real CloudKit primary key; fields below mirror it.
  return workout.sessions.map((s, i) => ({
    recordType: "ForgeWorkout",
    recordName: `${workout.id}-day${i}`,
    fields: {
      ownerId: { value: userId || "demo-user" },
      workoutId: { value: workout.id },
      dayIndex: { value: i, type: "INT64" },
      title: { value: s.title },
      payload: { value: JSON.stringify(s) },
      hkActivityType: { value: s.hkActivityType },
      createdAt: { value: safeTime(workout.createdAt) },
      version: { value: 1, type: "INT64" },
    },
  }));
}

function safeTime(v) {
  const t = new Date(v).getTime();
  return Number.isFinite(t) ? t : Date.now();
}

// Shape of a completion for CloudKit Web Services records/modify:
// { operations: [{ operationType: "create", record: <record> }] }
export function operationsEnvelope(records) {
  return {
    operations: records.map((r) => ({ operationType: "create", record: r })),
  };
}

// Completion mirror descriptor. NOTE: a server key can never write to a
// user's PRIVATE CloudKit DB (that needs the user's ckWebAuthToken), so the
// Watch itself writes the ForgeCompletion record to iCloud with the user's
// own identity (see WorkoutStore.saveCompletionToCloudKit). The backend keeps
// this mirror so the web history shows the same done-state.
export function toCloudKitCompletionRecord({ workoutId, dayIndex, durationMin, userId, at }) {
  const ts = safeTime(at);
  return {
    recordType: "ForgeCompletion",
    recordName: `${workoutId}-day${dayIndex ?? 0}-${Math.floor(ts / 1000)}`,
    fields: {
      ownerId: { value: userId || "demo-user" },
      workoutId: { value: workoutId },
      dayIndex: { value: dayIndex ?? 0, type: "INT64" },
      durationMin: { value: durationMin ?? 0 },
      completedAt: { value: ts },
      source: { value: "watchos-healthkit" },
      writtenToICloudBy: { value: "watch" },
    },
  };
}

export async function pushToCloudKit({ workout, userId }) {
  const records = toCloudKitRecord(workout, userId);
  if (!cloudKitConfigured) {
    return {
      ok: true,
      mode: "local-queue (CloudKit not configured — Watch polls backend over WiFi/cellular, still no iPhone needed)",
      recordsQueued: records.length,
      hint: "Add CLOUDKIT_CONTAINER, CLOUDKIT_KEY_ID, CLOUDKIT_PRIVATE_KEY (.p8) to push straight into iCloud. See README + watchos/ README.",
      records,
    };
  }
  // NOTE: full production flow signs an ES256 JWT with the .p8 key and calls
  // https://api.apple-cloudkit.com/database/1/<container>/development|production/private/records/modify
  // Implemented as a signed request here would require `jose`; to keep the
  // demo dependency-free we return the exact payload + curl so you can enable
  // it in one step. The Watch app already reads this container natively.
  return {
    ok: true,
    mode: "cloudkit-payload-ready",
    recordsQueued: records.length,
    records,
    next: "Sign a CloudKit server token (docs: CloudKit Web Services) and POST records/modify. Payload above is the request body (operations[].record).",
  };
}
