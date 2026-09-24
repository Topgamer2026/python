// Forge — own exercise database. No external LLM required.
// Each exercise carries metadata the agent uses for planning.
export const EXERCISES = [
  // ---- Strength / dumbbell / barbell ----
  { id: "goblet-squat", name: "Goblet Squat", muscles: ["quads", "glutes"], equipment: ["dumbbell", "kettlebell"], level: ["beginner", "intermediate"], type: "strength", met: 5.5 },
  { id: "dumbbell-press", name: "Dumbbell Bench Press", muscles: ["chest", "triceps", "shoulders"], equipment: ["dumbbell", "bench"], level: ["beginner", "intermediate", "advanced"], type: "strength", met: 5.0 },
  { id: "one-arm-row", name: "One-Arm Dumbbell Row", muscles: ["back", "biceps"], equipment: ["dumbbell"], level: ["beginner", "intermediate", "advanced"], type: "strength", met: 5.0 },
  { id: "rdl", name: "Dumbbell Romanian Deadlift", muscles: ["hamstrings", "glutes", "back"], equipment: ["dumbbell"], level: ["intermediate", "advanced"], type: "strength", met: 6.0 },
  { id: "shoulder-press", name: "Standing Shoulder Press", muscles: ["shoulders", "triceps"], equipment: ["dumbbell"], level: ["beginner", "intermediate", "advanced"], type: "strength", met: 5.5 },
  { id: "lunges", name: "Walking Lunges", muscles: ["quads", "glutes"], equipment: ["bodyweight", "dumbbell"], level: ["beginner", "intermediate"], type: "strength", met: 6.5 },
  { id: "hip-thrust", name: "Hip Thrust", muscles: ["glutes", "hamstrings"], equipment: ["bench", "barbell", "dumbbell", "bodyweight"], level: ["beginner", "intermediate", "advanced"], type: "strength", met: 5.0 },
  { id: "barbell-squat", name: "Barbell Back Squat", muscles: ["quads", "glutes"], equipment: ["barbell", "rack"], level: ["intermediate", "advanced"], type: "strength", met: 7.0 },
  { id: "bench", name: "Barbell Bench Press", muscles: ["chest", "triceps"], equipment: ["barbell", "bench", "rack"], level: ["intermediate", "advanced"], type: "strength", met: 6.0 },
  { id: "deadlift", name: "Conventional Deadlift", muscles: ["back", "glutes", "hamstrings"], equipment: ["barbell"], level: ["advanced"], type: "strength", met: 8.0 },
  { id: "ohp-barbell", name: "Overhead Press", muscles: ["shoulders", "triceps"], equipment: ["barbell", "rack"], level: ["intermediate", "advanced"], type: "strength", met: 6.5 },
  { id: "pullup", name: "Pull-Up / Assisted Pull-Up", muscles: ["back", "biceps"], equipment: ["pullup-bar", "band"], level: ["intermediate", "advanced"], type: "strength", met: 7.5 },
  // ---- Bodyweight / no equipment ----
  { id: "pushup", name: "Push-Up", muscles: ["chest", "triceps", "core"], equipment: ["bodyweight"], level: ["beginner", "intermediate"], type: "strength", met: 6.0 },
  { id: "air-squat", name: "Air Squat", muscles: ["quads", "glutes"], equipment: ["bodyweight"], level: ["beginner"], type: "strength", met: 5.0 },
  { id: "split-squat", name: "Bulgarian Split Squat", muscles: ["quads", "glutes"], equipment: ["bodyweight", "dumbbell", "bench"], level: ["intermediate", "advanced"], type: "strength", met: 6.5 },
  { id: "plank", name: "Plank", muscles: ["core"], equipment: ["bodyweight"], level: ["beginner", "intermediate"], type: "core", met: 3.5 },
  { id: "dead-bug", name: "Dead Bug", muscles: ["core"], equipment: ["bodyweight"], level: ["beginner"], type: "core", met: 3.0 },
  { id: "mountain", name: "Mountain Climbers", muscles: ["core", "shoulders"], equipment: ["bodyweight"], level: ["beginner", "intermediate"], type: "hiit", met: 8.0 },
  { id: "burpee", name: "Burpees", muscles: ["full-body"], equipment: ["bodyweight"], level: ["intermediate", "advanced"], type: "hiit", met: 10.0 },
  { id: "jumping-jack", name: "Jumping Jacks", muscles: ["full-body"], equipment: ["bodyweight"], level: ["beginner"], type: "hiit", met: 7.0 },
  { id: "high-knees", name: "High Knees", muscles: ["legs", "core"], equipment: ["bodyweight"], level: ["beginner", "intermediate"], type: "hiit", met: 8.5 },
  { id: "superman", name: "Superman Hold", muscles: ["back", "glutes"], equipment: ["bodyweight"], level: ["beginner"], type: "core", met: 3.0 },
  { id: "glute-bridge", name: "Glute Bridge", muscles: ["glutes"], equipment: ["bodyweight"], level: ["beginner"], type: "strength", met: 4.0 },
  { id: "tricep-dip", name: "Chair Tricep Dips", muscles: ["triceps"], equipment: ["bodyweight", "chair"], level: ["beginner", "intermediate"], type: "strength", met: 5.0 },
  // ---- Bands / kettlebell ----
  { id: "band-row", name: "Resistance Band Row", muscles: ["back", "biceps"], equipment: ["band"], level: ["beginner", "intermediate"], type: "strength", met: 4.5 },
  { id: "band-press", name: "Band Chest Press", muscles: ["chest", "triceps"], equipment: ["band"], level: ["beginner", "intermediate"], type: "strength", met: 4.5 },
  { id: "kb-swing", name: "Kettlebell Swing", muscles: ["glutes", "hamstrings", "back"], equipment: ["kettlebell"], level: ["intermediate", "advanced"], type: "hiit", met: 9.0 },
  { id: "kb-goblet", name: "Kettlebell Goblet Squat", muscles: ["quads", "glutes"], equipment: ["kettlebell"], level: ["beginner", "intermediate"], type: "strength", met: 6.0 },
  // ---- Cardio / conditioning ----
  { id: "run-interval", name: "Run Intervals 400m", muscles: ["legs"], equipment: ["none", "outdoor"], level: ["intermediate", "advanced"], type: "cardio", met: 10.0 },
  { id: "easy-run", name: "Easy Zone-2 Run", muscles: ["legs"], equipment: ["none", "outdoor"], level: ["beginner", "intermediate", "advanced"], type: "cardio", met: 8.0 },
  { id: "cycle", name: "Stationary Bike", muscles: ["legs"], equipment: ["bike"], level: ["beginner", "intermediate", "advanced"], type: "cardio", met: 7.5 },
  { id: "rower", name: "Rowing Machine", muscles: ["full-body"], equipment: ["rower"], level: ["beginner", "intermediate", "advanced"], type: "cardio", met: 8.5 },
  { id: "jump-rope", name: "Jump Rope", muscles: ["calves", "shoulders"], equipment: ["rope"], level: ["beginner", "intermediate", "advanced"], type: "cardio", met: 9.5 },
  { id: "incline-walk", name: "Incline Treadmill Walk", muscles: ["legs", "glutes"], equipment: ["treadmill"], level: ["beginner"], type: "cardio", met: 6.0 },
  // ---- Mobility ----
  { id: "worlds-greatest", name: "World's Greatest Stretch", muscles: ["full-body"], equipment: ["bodyweight"], level: ["beginner", "intermediate", "advanced"], type: "mobility", met: 2.5 },
  { id: "hip-flexor", name: "Half-Kneeling Hip Flexor", muscles: ["hips"], equipment: ["bodyweight"], level: ["beginner"], type: "mobility", met: 2.0 },
  { id: "cat-cow", name: "Cat-Cow", muscles: ["spine"], equipment: ["bodyweight"], level: ["beginner"], type: "mobility", met: 2.0 },
  { id: "down-dog", name: "Downward Dog to Cobra", muscles: ["full-body"], equipment: ["bodyweight"], level: ["beginner"], type: "mobility", met: 2.5 },
  // ---- Swimming-only sessions ----
  { id: "swim-freestyle-easy", name: "Easy Freestyle", muscles: ["full-body", "shoulders"], equipment: ["pool"], level: ["beginner", "intermediate", "advanced"], type: "swimming", met: 7.0 },
  { id: "swim-freestyle-tempo", name: "Freestyle Tempo", muscles: ["full-body", "shoulders"], equipment: ["pool"], level: ["intermediate", "advanced"], type: "swimming", met: 9.0 },
  { id: "swim-kickboard", name: "Kickboard Freestyle", muscles: ["legs", "core"], equipment: ["pool"], level: ["beginner", "intermediate", "advanced"], type: "swimming", met: 7.5 },
  { id: "swim-pull-buoy", name: "Pull Buoy Freestyle", muscles: ["back", "shoulders"], equipment: ["pool"], level: ["intermediate", "advanced"], type: "swimming", met: 8.0 },
  { id: "swim-backstroke", name: "Backstroke", muscles: ["back", "shoulders"], equipment: ["pool"], level: ["beginner", "intermediate", "advanced"], type: "swimming", met: 7.5 },
  { id: "swim-breaststroke", name: "Breaststroke", muscles: ["chest", "legs"], equipment: ["pool"], level: ["beginner", "intermediate", "advanced"], type: "swimming", met: 8.0 },
  { id: "swim-drill", name: "Freestyle Technique Drill", muscles: ["shoulders", "core"], equipment: ["pool"], level: ["beginner", "intermediate", "advanced"], type: "swimming", met: 5.5 },
];

export const EQUIPMENT_ALIASES = {
  "no equipment": ["bodyweight"],
  "home": ["bodyweight", "dumbbell", "band", "chair", "bench"],
  "gym": ["barbell", "dumbbell", "rack", "bench", "bike", "rower", "treadmill", "pullup-bar", "kettlebell", "cable"],
  "hotel": ["bodyweight", "band"],
  "park": ["bodyweight", "outdoor", "pullup-bar"],
  "none": ["bodyweight"],
};
