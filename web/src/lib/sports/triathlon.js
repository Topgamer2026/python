// Triathlon sport module — brick / multi-discipline sessions, imported into the shared sports catalog.

export default {
  id: "triathlon",
  label: "Triathlon",
  icon: "🏅",
  tagline: "Swim-bike-run bricks, transitions & race preparation",
  hk: { hkActivityType: "multisport", hkActivityValue: 18, watchIcon: "figure.cross.training" },
  activity: "crossTraining",
  location: "outdoor",
  fit: { sport: "multisport", subSport: "brick" },
  equipment: ["pool", "bike", "none"],
  keywords: [
    "triathlon", "tri", "brick", "duathlon", "sprint tri", "olympic tri",
    "ironman", "swim bike run", "transition",
  ],
  samplePrompts: [
    "3 triathlon days, brick workouts, 60 min",
    "2 triathlon days, transition practice, 45 min",
    "4 triathlon days, sprint tri race prep, 75 min",
  ],
  splits: {
    1: ["Sprint Tri Brick"],
    2: ["Open-Water Swim + Brick", "Transition Practice"],
    3: ["Open-Water Swim", "Brick: Bike → Run", "Transition Practice"],
    4: ["Open-Water Swim", "Brick: Bike → Run", "Transition Practice", "Race-Pace Brick"],
    5: ["Recovery Multisport", "Open-Water Swim", "Brick: Bike → Run", "Transition Practice", "Race-Pace Brick"],
    6: ["Recovery Multisport", "Open-Water Swim", "Technique Swim + Brick", "Brick: Bike → Run", "Transition Practice", "Long Brick: Bike → Run"],
  },
  warmup: "5 min easy spin + 4 × 25m relaxed swim",
  cooldown: "5 min easy jog or spin + light stretch",
  blocks: [
    { name: "Brick: Bike → Run", focus: "endurance", reps: { beginner: "15 min bike + 10 min run", intermediate: "25 min bike + 15 min run", advanced: "40 min bike + 20 min run" }, restSec: 0, met: 8, note: "Head straight into the run off the bike" },
    { name: "Race-Pace Brick", focus: "tempo", reps: { beginner: "15 min bike + 8 min run", intermediate: "25 min bike + 12 min run", advanced: "35 min bike + 18 min run" }, restSec: 120, met: 9, note: "Sustain goal race effort through the transition" },
    { name: "Transition Practice", focus: "technique", reps: { beginner: "3 × 5 min", intermediate: "4 × 6 min", advanced: "5 × 8 min" }, restSec: 60, met: 7, note: "Rehearse T1 and T2, keep the helmet and shoes simple" },
    { name: "Open-Water Swim", focus: "endurance", reps: { beginner: "10 min steady", intermediate: "20 min steady", advanced: "30 min steady" }, restSec: 0, met: 7.5, note: "Sight often and swim straight between buoys" },
    { name: "Brick Intervals", focus: "interval", reps: { beginner: "3 × 5min bike + 2min run", intermediate: "4 × 8min bike + 3min run", advanced: "5 × 10min bike + 4min run" }, restSec: 120, met: 10, note: "Hard controlled bike, quick transition, fast run" },
    { name: "Sprint Tri Simulation", focus: "speed", reps: { beginner: "400m swim + 10 min bike + 3 min run", intermediate: "800m swim + 20 min bike + 5 min run", advanced: "1000m swim + 30 min bike + 8 min run" }, restSec: 180, met: 9, note: "Race-day sequencing at goal effort" },
    { name: "Recovery Multisport", focus: "recovery", reps: { beginner: "10 min easy", intermediate: "15 min easy", advanced: "20 min easy" }, restSec: 0, met: 5, note: "Light spin or relaxed swim to flush the legs" },
    { name: "Duathlon Brick", focus: "mixed", reps: { beginner: "5 min run + 15 min bike + 5 min run", intermediate: "10 min run + 25 min bike + 8 min run", advanced: "15 min run + 40 min bike + 10 min run" }, restSec: 120, met: 9, note: "Run-bike-run sequencing for duathlon prep" },
  ],
};
