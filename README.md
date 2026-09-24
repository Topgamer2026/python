# SwimPlan — web-only swimming workouts

SwimPlan creates swimming-only plans in a browser. It does not require a
companion Watch app, laptop pairing, Bluetooth setup, or an iCloud password.

## What it does

- **Swimming-only generator**: plain-English requests become pool swim sessions
  with technique drills, distances, rest, warm-up, and cool-down.
- **Apple Workout-friendly output**: copy the generated intervals and enter them
  in the preinstalled Apple Workout app under **Pool Swim → Custom**.
- **Google or Apple sign-in**: Replit-managed Clerk handles browser sessions.
  Demo-email mode remains available for local testing.

Apple does not provide a web or iCloud import into its built-in Workout app.
Automatic import requires a native app using Apple's WorkoutKit framework, so
SwimPlan intentionally uses the no-app, copy-and-enter workflow.

## Run it

```bash
npm install
npm --prefix web install
npm --prefix web run build
npm start
```

Open `http://localhost:5000`, sign in or use demo mode, describe the swim, then
copy the generated intervals into Apple Workout.

## API

- `POST /api/agent/generate` `{ prompt, profile }` → swimming workout
- `GET /api/workouts` → saved swimming plans for the signed-in user