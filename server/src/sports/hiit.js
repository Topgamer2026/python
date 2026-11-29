// HIIT / conditioning sport module — imported into the shared sports catalog.

export default {
  id: "hiit",
  label: "HIIT",
  icon: "⚡",
  tagline: "Interval training, conditioning & fat loss",
  hk: { hkActivityType: "highIntensityIntervalTraining", hkActivityValue: 74, watchIcon: "flame" },
  activity: "highIntensityIntervalTraining",
  location: "indoor",
  fit: { sport: "training", subSport: "hiit" },
  equipment: ["bodyweight", "dumbbell", "none"],
  keywords: [
    "hiit", "interval training", "tabata", "crossfit", "cross training",
    "conditioning", "metcon", "burpee", "burpees", "mountain climbers",
    "jumping jacks", "circuit", "fat loss", "cardio",
  ],
  samplePrompts: [
    "3 hiit days, interval conditioning, 30 min",
    "2 hiit days, tabata intervals, 20 min",
    "4 hiit days, bodyweight circuits for fat loss, 45 min",
  ],
  splits: {
    1: ["HIIT Basics"],
    2: ["HIIT Basics", "Tabata Intervals"],
    3: ["HIIT Basics", "Tabata Intervals", "Core Burner"],
    4: ["HIIT Basics", "Bodyweight Circuit", "Tabata Intervals", "Core Burner"],
    5: ["HIIT Basics", "Bodyweight Circuit", "Tabata Intervals", "Kettlebell Conditioning", "Core Burner"],
    6: ["HIIT Basics", "Bodyweight Circuit", "Tabata Intervals", "Kettlebell Conditioning", "Mixed Intervals", "Core Burner"],
  },
  warmup: "5 min dynamic warm-up + mobility",
  cooldown: "5 min easy walk + light stretch",
  blocks: [
    { name: "Tabata Intervals", focus: "interval", equipment: ["bodyweight"], reps: { beginner: "4 × 20s", intermediate: "6 × 30s", advanced: "8 × 40s" }, restSec: 10, met: 10, note: "20s hard, brief rest, repeat" },
    { name: "Sprint Intervals", focus: "interval", equipment: ["bodyweight"], reps: { beginner: "4 × 30s", intermediate: "6 × 40s", advanced: "8 × 45s" }, restSec: 30, met: 11, note: "All-out effort, full recovery" },
    { name: "Burpee Ladder", focus: "speed", equipment: ["bodyweight"], reps: { beginner: "3 × 8", intermediate: "4 × 10", advanced: "5 × 12" }, restSec: 45, met: 10, note: "Explosive reps, hips low" },
    { name: "Dumbbell Complex", focus: "strength", equipment: ["dumbbell"], reps: { beginner: "3 × 8", intermediate: "4 × 10", advanced: "5 × 12" }, restSec: 60, met: 8, note: "Flow between moves without rest" },
    { name: "Kettlebell Swings", focus: "strength", equipment: ["kettlebell"], reps: { beginner: "3 × 12", intermediate: "4 × 15", advanced: "5 × 20" }, restSec: 60, met: 9, note: "Hinge at the hips, drive with glutes" },
    { name: "Core Finisher", focus: "core", equipment: ["bodyweight"], reps: { beginner: "3 × 30s", intermediate: "3 × 45s", advanced: "3 × 60s" }, restSec: 30, met: 7, note: "Brace the core through plank and crunch" },
    { name: "Recovery Flow", focus: "recovery", equipment: ["bodyweight"], reps: { beginner: "2 × 8", intermediate: "3 × 8", advanced: "3 × 10" }, restSec: 30, met: 6, note: "Slow, light movement to flush the body" },
    { name: "Bodyweight Circuit", focus: "mixed", equipment: ["bodyweight"], reps: { beginner: "3 × 40s", intermediate: "4 × 45s", advanced: "5 × 60s" }, restSec: 60, met: 9, note: "Cycle burpees, jacks and mountain climbers" },
  ],
};
