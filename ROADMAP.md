# Roadmap

Ideas to build next, roughly in the order we're likely to get to them. Tick them off as they land.

## Up next

- [ ] **Marathon pace check**
  A card comparing recent long runs and tempo sessions with goal marathon pace for Paris (4 Apr 2027), saying
  whether you're on track, ahead or behind. Builds on the VDOT and race predictions already there. Things to settle:
  where the goal pace comes from (a target time you set, or the current prediction), and which runs count (long
  runs and key sessions from the Coach plan, over the last 4–6 weeks).

- [ ] **Progress nudges in the logger**
  When every working set of an exercise hit its reps last time, suggest a bit more weight, shown in that set's
  placeholder (with a small "↑" so it's clear it's a suggestion, not last time's number).
  - Steps depend on the equipment in the name: barbell and machine +2.5 kg; **dumbbells +2 kg per dumbbell**;
    kettlebells to the next common size.
  - **Dumbbell weights are logged as the combined weight when using two** (2 × 14 kg is logged as 28 kg), so a
    two-dumbbell move goes up 4 kg (2 kg each) and a single-dumbbell move 2 kg. We'll need a way to tell which an
    exercise is: single-arm or single-leg names (e.g. "Single Leg Romanian Deadlift") are one dumbbell; otherwise
    assume two, with a per-exercise setting to correct it.
  - Only nudge on ordinary working sets (not warm-ups or drop sets), and not after a set marked as failure.
  - Related fix: the session pop-up and README say "dumbbell moves count one dumbbell, as Hevy logs them", which
    isn't how you log them; volume and 1-rep max wording should say the logged (combined) weight is used.

- [ ] **Shareable overlays, like Strava**
  Make an image to share from a run or session: the stats (distance, time, pace, or exercises, volume), the route
  line, over a photo from the session or a plain/transparent background for Instagram stories. Shared with the iPhone
  share sheet (Web Share API with a file), or downloaded. Can use the run's photos (now in Run Log) for the "over a photo"
  version; the transparent sticker version can come first.

- [ ] **Year in review**
  A Strava-style look back at the year: distance, time, runs and gym sessions, biggest weeks and months, PBs set,
  most-run routes, favourite routine and lifts that went up most, streaks, a map of everywhere you ran. Swipeable
  cards on the phone, each one shareable (reuses the overlay work).

## Done

- [x] **Photos on runs and strength sessions, like Strava**: cards, pop-ups, full-screen viewer, uploads from the
  phone, and import from a Strava export.
