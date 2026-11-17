# Calibration: reference-app `.workout` captures

Method: headless Chromium (system build, Playwright-core, `--no-sandbox`) drove the
reference Workout-generator web app. No login needed for AI generation. The script
filled the "Describe your workout" chat, waited for the Download button, and saved
via the download event. Scripts kept in `/tmp/opencode/pw/` (probe/interact/chat/
clickables/capture/wiredump `.mjs`); re-runnable.

## Captures

| File | Prompt | Suggested name | Size |
|---|---|---|---|
| `swim-8x50m.workout` | warm 200m easy, 8×50m free +20s rest, cool 100m, beginner 30min | `Beginner_700m_Pool_Swim.workout` | 251 B |
| `run-4x400m.workout` | warm 5min, 4×400m fast +90s walk, cool 5min | `400m_Fast_Intervals.workout` | 216 B |

(AI split the 8×50 into 7+1 blocks; totals still 700 m. Each capture has a
`.preview.txt` with the exact on-screen workout text for input↔byte alignment.)

## Wire findings (schema-less protobuf dump, both files)

Envelope: `field 9` = uppercase UUID string, `field 11` = CustomWorkout body,
trailing `field 1000 = 1`, `field 1002 = 5`. Matches the published schema.

| Element | Encoding (observed) |
|---|---|
| Activity | swimming **46** / running **37** (varint, field 1) |
| Location | indoor **2** / outdoor **3** (varint, field 2) |
| Step name | field 3 string ("Freestyle", "Rest", "400m Fast", …) |
| Purpose | work **1** / recovery **2** (field 1 of IntervalStep) |
| Iterations | varint (field 2 of Block): 7, 1, 4 observed |
| **Distance goal** | `Goal{ type=3, field4=Measure{unit=1, amount=meters} }` — 200 / 50 / 100 m (swim) AND 400 m (run) |
| **Time goal** | `Goal{ type=1, field2=Measure{unit, amount} }`, unit **1**=seconds (20 s, 90 s), **2**=minutes (5 min) |
| Open goal | Goal field absent |
| Cooldown/warmup | same Step encoding as work steps |

## Correction to the published reverse-engineering

`matjic/ios-workout-generator` infers distance as `type=2 / unit=5 (meters)` — but that
was never wire-verified (their golden file is time-goals-only). Both captured files
use **`type=3 / field 4 / unit=1`** for every distance step, run and swim alike. So
`type=3 + field 4` looks like the true generic distance encoding, and the reference
app's files (which it claims import into Fitness) are the stronger evidence. Our
encoder must use type 3/field 4, **not** type 2/unit 5.

## Still unknown (not needed for SwimPlan v1)

- Non-meter distance units (all samples are meters; generator is meters-only).
- `poolSwimDistanceWithTime` code — the reference app doesn't use it; plain distance
  goals are its whole swim story.
- End-to-end acceptance: AirDrop → Fitness → Add → Pool Swim tile behaves. Requires
  Apple hardware; pending user test.

## Next build step

Vendor a dependency-free encoder with the table above, golden-test byte output against
these two fixtures (mask field 9 UUID before comparing), then the download endpoint.
