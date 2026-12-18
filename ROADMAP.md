# Roadmap

Ideas to build next, roughly in the order we're likely to get to them. Tick them off as they land.

## Up next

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

## Done

- [x] **Marathon pace check**: a card on Plan's carousel with your goal time against the prediction, recent long runs,
  faster sessions and what the goal needs; the goal is set in its pop-up.
- [x] **Year in review**: each year counted from your first run, as full-screen pages like Spotify Wrapped, each
  shareable as a 1080×1920 picture, with a notification on the anniversary (Web Push to the Home Screen app).
  Still to come: a map of everywhere you ran.
- [x] **Goals**: one after another (16 km, then a marathon, then a marathon under 4:30), the current one on Plan's
  carousel, ticked off by the run that hits it (with a notification), and a page for each in the year in review.
- [x] **Photos on runs and strength sessions, like Strava**: cards, pop-ups, full-screen viewer, uploads from the
  phone, and import from a Strava export.
