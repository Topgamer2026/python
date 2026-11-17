# SwimPlan

SwimPlan is a chat-style, web-only swimming workout planner. Ask for a pool
workout in plain language, review the plan in the conversation, and download
an individual Apple `.workout` file for each session.

## Workout files

- Each chat reply includes a download action for every swim session.
- Files use a random `swim-XXXXXXXXXX.workout` filename.
- After downloading, use the file link in the reply to open or download it again.
- The `.workout` format is experimental and community reverse-engineered. It is
  not an official Apple web-import format and Apple may change its behavior.
- To try importing one, transfer the file to iPhone and open it in Fitness.
  A browser cannot automatically launch a local app on the computer.

The web planner does not require a companion Watch app, Bluetooth pairing, or
an iCloud password. Google/Apple sign-in is handled by managed Clerk; demo mode
is available for local testing.

## Run it

```bash
npm install
npm --prefix web install
npm --prefix web run build
npm start
```

Open `http://localhost:5000`, sign in or choose demo mode, describe a swim, and
download the `.workout` file from the generated chat response.

## API

- `POST /api/agent/generate` `{ prompt, profile }` → swimming workout
- `GET /api/workouts` → saved swimming plans for the signed-in user
- `POST /api/workout-file` `{ session }` → experimental Apple `.workout` bytes

## Format credits

The `.workout` byte format follows a community reverse-engineered schema and
is calibrated against real captured swim files in `fixtures/workout-captures/`.