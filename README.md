# Run Log: a Garmin running dashboard

A small Flask app that pulls your runs from Garmin Connect and shows them on a dashboard:
headline stats, weekly distance, pace trend with a 10-run average, personal bests,
a calendar heatmap of the year, and a table of recent runs. It has km/mi and date-range toggles.

## Pages

| Page | Address | What's on it |
|---|---|---|
| Overview | `#/` | Headline stats, fitness (VDOT, VO₂max, resting HR, HRV, fitness age, training load), weekly distance, pace trend, highlights, consistency calendar (uses the date range) |
| Workout Schedule | `#/schedule` | Your Garmin Coach plan: phases, this week's total and training load, workouts and their steps. Click a workout to mark it as one you'll skip |
| All-time PBs | `#/pbs` | Fastest 1 km, mile, 5 km, 10 km, half and marathon, each with your top 5 efforts |
| Predictions | `#/predictions` | Race predictions for 5 km to marathon, how they've changed, easy-pace outlook, training paces, and how close the formulas came on your past races |
| Runs | `#/runs` | After a sync finds new runs (or walks), a **How did it go?** pop-up asks for each one's title, description, tags and shoe (pre-filled from the planned workout; a walk has just title and description), with photos to add. Your shoes and their mileage, then every run in the selected date range, newest first, filterable by tag. Click a run for its details, its route on a map, to edit its title, description, tags and shoe, for the all-out switch, and for **Run analysis** (pace, heart rate, hills, splits and intervals: see [Run analysis](#run-analysis)) |
| Year in review | `#/review` | A look back at each year of your running, counted from your first run: distance, time, climb, month by month, fastest efforts and PBs, races, habits, the gym, walks, shoes and photos (see "Year in review") |
| Routes | `#/routes` | Route ideas for a run of the distance you pick, built from the roads you've run, on a map of every path you run |
| Places | `#/places` | The countries, cities, towns and villages your runs and walks have been to, and the landmarks, viewpoints and nature reserves they passed (see [Places](#places)) |
| Badges | `#/badges` | A bag of patches for places you've walked and a wall of medals for places you've run (see [Badges](#badges)) |
| Workout | `#/workout` | Log a gym workout as you do it, like Hevy: your routines, a blank workout, and routines to create and edit (see "Logging workouts") |
| Strength | `#/strength` | Gym sessions from Hevy matched to your watch's Strength activities: sessions, time, volume and sets, gym time per week, progress on any exercise (estimated 1-rep max), sets per muscle group, personal records and every session. Click a session for its sets, the muscles it worked, heart rate and zones. Upload your Hevy export here (see "Strength workouts") |

The date-range buttons only show on the pages they affect. Units (km or mi) apply everywhere; weights follow them (kg with km, lb with mi).
Strength sessions also show on the Overview (a purple dot per session above the weekly distance bars, a ring on the
consistency calendar) and the Workout Schedule (a **Strength** tag on the day, and the week's sessions in the total).
Training load and the run stats stay distance-based, so gym sessions don't change them.

## Quick start

```bash
python3 -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt

python app.py --demo      # try it with sample data → http://127.0.0.1:5050
```

## Running it on a server with Docker (e.g. a Raspberry Pi)

The repo includes a `Dockerfile` and `docker-compose.yml`. The container runs the app under gunicorn and keeps
everything it writes (cached runs, plan, settings, and your Garmin and Strava tokens) in one folder,
`./runlog-data`, mounted at `/data`.

### Before you start

On the Pi, run `uname -m`. It should say **`aarch64`** (64-bit Raspberry Pi OS). On a 32-bit OS (`armv7l`) the
Garmin library's `curl_cffi` dependency has no ready-made package and is impractical to build.

### Set up

```bash
git clone git@github.com:Georgeleeh/running-dashboard.git
cd running-dashboard
mkdir -p runlog-data          # create it yourself so it's owned by you (uid 1000), not root
docker compose build
```

**Sign in to Garmin**, either:
- in the container (asks for your email, password and 2FA code):
  ```bash
  docker compose run --rm -it runlog python login.py
  ```
- or copy the tokens from a computer where you've already run `login.py`:
  ```bash
  mkdir -p runlog-data/garmin-tokens
  scp ~/.garminconnect/garmin_tokens.json pi@<pi>:running-dashboard/runlog-data/garmin-tokens/
  ```

**Optional: bring your existing data across** so the first start doesn't re-download everything, and you keep the
best efforts from your Strava export, your all-out settings and pace exclusions:
```bash
scp data/*.json *.json pi@<pi>:running-dashboard/runlog-data/   # races, pace_exclude, skipped, run_notes, shoes
```

**Strava:**
- Export: copy the zip to the Pi, then
  `docker compose run --rm -v ~/export_12345678.zip:/import/export.zip:ro runlog python strava_import.py /import/export.zip`
- API: `strava_login.py` needs a browser on the same machine, so run it on your computer and copy
  `~/.strava/tokens.json` to `runlog-data/strava-tokens.json`.

**Start it:**
```bash
docker compose up -d
```
Open `http://<pi>:5050`. To update by hand: `git pull && docker compose up -d --build`, or see
[Updating by itself](#updating-by-itself).
Logs: `docker compose logs -f runlog`.

### Updating by itself

`deploy.sh` keeps the server up to date with `main` on GitHub. Turn it on once, in the repo folder on the server:

```bash
./deploy.sh install
```

Every 5 minutes it checks for new commits. When there are some, it:

1. builds the new version from a separate copy of the code, while the one you have keeps running
2. runs the tests in it, on made-up data with no network
3. makes a backup
4. switches over, which takes a few seconds
5. checks the page and your data load; if they don't within 90 seconds, it goes back to the version before

Your phone gets a notification when it updates or doesn't (if they're on: see "Year in review"). A version that fails isn't
tried again until there's a newer commit. A failed build gets 3 tries, as that may only be the network. Nothing on GitHub
can reach the server: the server does the asking. But anything pushed to `main` goes live, so keep that account secure.

| Command | What it does |
|---|---|
| `./deploy.sh status` | What's running, and the latest from its log |
| `./deploy.sh` | Update now, without waiting for the next check |
| `./deploy.sh pause` | Stop updating for now |
| `./deploy.sh resume` | Carry on, and try again a version that failed |
| `./deploy.sh back` | Go back to the version before, and stay there until there's a newer commit |
| `./deploy.sh uninstall` | Stop for good |

Going back changes the app, not your data: that's what the backup is for. It won't update over files changed on the server, so keep
your settings in `docker-compose.override.yml`. The log, and the full output of the last update, are in `.deploy/`.

### Settings

Settings are environment variables. Put yours in a file called `docker-compose.override.yml`, next to `docker-compose.yml`.
Docker reads both, and yours wins. Git ignores it, so it's never committed and `git pull` can't clash with it, which it
can if you edit `docker-compose.yml` itself. For example, to set a password:

```yaml
services:
  runlog:
    environment:
      RUNLOG_PASSWORD: "choose-something"   # write any $ in it as $$
      RUNLOG_USER: "runner"
```

Run `chmod 600 docker-compose.override.yml` so only you can read it, then `docker compose up -d` to use the new settings.
It isn't in the nightly backups, so keep your password somewhere else too.

| Variable | Default | What it does |
|---|---|---|
| `TZ` | `Europe/London` | Your time zone. Run times, "today" and the plan's Done/Missed depend on it |
| `SYNC_EVERY_HOURS` | `1` in the compose file | Sync from Garmin in the background this often. Without it, syncs happen when you open the app or press the button. Much less than an hour risks Garmin limiting your account |
| `RUNLOG_PASSWORD` | off | Ask for a password on a sign-in page. Each browser stays signed in (see below) |
| `RUNLOG_SESSION_DAYS` | `90` | How long a browser stays signed in after its last visit. Every visit restarts the count |
| `RUNLOG_SECRET_KEY` | generated | Signs the sign-in cookie. By default a random key is made once and kept in `secret_key` in the data folder |
| `RUNLOG_DATA` | `/data` in the image | Where everything is stored |
| `RUNLOG_BACKUPS` | `backups` in the data folder | Where nightly backups go (see [Backups](#backups)). Best on another disk |
| `RUNLOG_DEMO` | off | `1` shows sample data |

**Security:** the dashboard shows your runs, heart rate and HRV, and lets people press Sync. On your home network or
over Tailscale/a VPN that's fine as it is. If you expose it to the internet through a reverse proxy, set
`RUNLOG_PASSWORD` or use your proxy's login, and serve it over HTTPS. `/healthz` is always open, for Docker's health check.

Signing in: the dashboard remembers each browser with a signed, HttpOnly cookie, marked Secure when the page comes
over HTTPS (it trusts the proxy's `X-Forwarded-Proto`). Signing in again isn't needed for `RUNLOG_SESSION_DAYS` after
the last visit, or until you press **Sign out**. Changing `RUNLOG_PASSWORD` signs every browser out, and so does
deleting `secret_key`. Scripts can still use HTTP Basic auth (user `runner`, or `RUNLOG_USER`).

### Backups

Runs can be fetched from Garmin again; gym logs, goals, run notes, shoes, photos and past plan weeks can't. So each night
after 3 am (or when the app is next running) it writes `runlog-data/backups/runlog-<date>.zip` with every data file and
route map. The last 14 are kept, plus the first of each month for a year. Photos and videos are copied once to
`backups/media/`, so expect that folder to take as much room as your photos do. A photo you delete from Run Log stays
there until the last backup that mentions it goes, which can be a year.

**More → Backups** says when the last one was made, or why it failed (it's tried again every hour). **Download** gives you
one zip of everything as it is now, photos included.

**Keep a copy somewhere else.** By default the backups are on the same disk as the app: they cover a mistake or a damaged
file, but not a dead SD card. Either download one now and then, or put them on a USB drive or network share. Mount it
on the Pi, make a folder there that you own (uid 1000), and add both of these to `docker-compose.override.yml` (see
[Settings](#settings)), under the same `runlog:` as any settings already there. With only the second, backups fail:

```yaml
services:
  runlog:
    volumes:
      - /mnt/usb/runlog:/backups
    environment:
      RUNLOG_BACKUPS: /backups
```

**To restore**, put the zip in `runlog-data` if it isn't one of the nightly ones, then:
```bash
docker compose stop
docker compose run --rm runlog python backup.py restore /data/backups/runlog-2026-12-23.zip
docker compose up -d
```
It checks the zip first, and saves how things were as `backups/runlog-before-restore-….zip` so you can go back. Files the
backup doesn't have are left alone. `python backup.py` makes a backup now and `python backup.py list` shows what's kept.

Garmin and Strava sign-ins and the notification and sign-in keys are never in a backup. On a new server, sign in to Garmin
again and turn notifications back on. The zip does have your routes, heart rate and photos in it, so keep it private.

### Speed

- **You rarely need to press Sync.** The server syncs with Garmin every hour, and when you open the app if the last sync was
  over 10 minutes ago. That one runs in the background: you see what's saved at once, and new runs appear when it's done.
  These syncs only fetch the training plan when there's a new run or it's over 3 hours old. If one fails, the server leaves
  Garmin alone for 10 minutes, or for 1 hour, then 2, 4 and up to 8 when Garmin says there have been too many requests. The
  button always tries.
- **Sync** answers as soon as it has your runs, walks, gym sessions and plan: about 1.5 seconds. It signs in once and
  asks for the last 30 days of activities in one request (the whole year again once a week, to catch anything edited or
  deleted on Garmin since), alongside the plan.
- **The slower part carries on in the background:** fitness data, and each new run's file for its best efforts, map and
  analysis. The page checks every 2 seconds and fills them in when they're ready. A new run's file is decoded once and
  used for all three. A goal it hits is only spotted once this part is done.
- **When Garmin can't be reached** part way through, nothing saved is lost. A run whose file didn't download is tried
  again on the next sync, and any fitness data that couldn't be fetched keeps its last value and is tried again after an hour.
- **Opening the app** never waits on Garmin, and draws the copy of your data saved on the device at once (runs, plan,
  predictions, goals and year in review), then the fresh one when it comes. The server gzips its responses and keeps
  worked-out data until a data file changes, and works it out again straight after each sync, so it's ready before you open the app.
- **Updates still show straight away:** the page itself is always fetched first, its JS and CSS addresses change
  with each update (`?v=`), and data saved on the device is only drawn when it's from the same version of the app.

Running without Docker on another machine: `python app.py --host 0.0.0.0` listens on your network instead of just this computer.

## Connecting your Garmin account

### Why this doesn't use Garmin's "official" API

Garmin's official APIs (the **Garmin Connect Developer Program**: Health API, Activity API, etc.)
are only for **businesses**. You apply at <https://developer.garmin.com/gc-developer-program/>
with a company and a product description, Garmin reviews it (usually over several weeks), and then
you build an OAuth flow and receive data by webhook. There's no self-serve "personal API key".

For a personal dashboard, this app uses the open-source
[`garminconnect`](https://github.com/cyberjunky/python-garminconnect) library instead. It signs in
the same way the Garmin Connect website does. The trade-offs:

- It's **unofficial**. Garmin can change things and break it until the library is updated
  (`pip install -U garminconnect` usually fixes it).
- Your **password is used once**, in your own terminal, to get OAuth tokens. Only the tokens are saved
  (in `~/.garminconnect`, readable only by you). The app never sees or stores your password.
- Use it for your own account only, and don't sync too often. Garmin rate-limits logins.

### Step by step

1. **Check that you can log in at <https://connect.garmin.com>** and that your runs show up there.
   If you signed up with Google or Apple, first set a Garmin password under
   *Account Settings → Account Information → Change Password* (or use "Forgot password").
2. **Run the sign-in script in your own terminal:**
   ```bash
   python login.py
   ```
   Enter your Garmin email and password (the password stays hidden as you type).
3. **If you have two-step verification turned on**, Garmin emails you a code (or it's in your
   authenticator app). Type it in when the script asks.
4. You'll see `Signed in as <your name>. Tokens saved`.
5. **Start the dashboard:**
   ```bash
   python app.py
   ```
   Open <http://127.0.0.1:5050>. The first load pulls the last 12 months of runs, which can take
   a few seconds, and caches them in `data/runs.json`. Click **Sync** to fetch new runs.

### Revoking access / signing out

- Delete the tokens: `rm -rf ~/.garminconnect`
- To revoke them on Garmin's side as well, change your Garmin password. That invalidates any saved session.

### Troubleshooting

| Problem | Fix |
|---|---|
| "Not signed in yet" | Run `python login.py` first. |
| "Too many login attempts" | Garmin is rate-limiting you. Wait 15–30 minutes. |
| 401 / authentication failed | Check your password at connect.garmin.com, then run `login.py` again. |
| Worked before, now fails | `pip install -U garminconnect`, then run `login.py` again. |
| Old `oauth1_token.json` files | These are from an older library version. Run `login.py` again to create new tokens. |

## Adding Strava titles and descriptions (optional)

All the numbers come from Garmin. Strava only supplies the title and description you wrote there.
Each run is matched to its Garmin twin by start time (within 3 minutes) and distance (within 15%).

### Option A: Strava data export (free, recommended)

1. On strava.com go to **Settings → My Account → Download or Delete Your Account → Get Started →
   Request Your Archive**. Strava emails you a link to a zip, usually within a few hours.
2. Import it (pass the zip as is; there's no need to unzip it):
   ```bash
   python strava_import.py ~/Downloads/export_12345678.zip
   ```
   It reports how many runs were imported and how many matched your Garmin runs.
3. Reload the dashboard. The header shows `Strava export: N matched`.

Runs that are on Strava but not on Garmin (for example from before you had the watch) are added too,
using Strava's moving time, distance, elevation and calories. They have no heart rate, so they're left
out of the heart-rate average. The table marks them "from Strava". Times are shown in this computer's time zone.

The run type you set in Strava (Race, Long run, Workout, plus Recovery in the export) becomes a tag: the Runs page
can filter by it, and Race tags decide which runs count as all-out for race predictions.
With the Strava API, the run type comes through too (Race, Long run, Workout).

Only `activities.csv` is read from the zip. The export doesn't update itself, so to pick up titles
and descriptions for newer runs, request a fresh export and run the import again. Older runs are kept.

### Option B: Strava API (automatic, needs a Strava subscription)

Since mid-2026 Strava marks API apps **Inactive** (HTTP 403) unless the account that owns the app has
an active Strava subscription. If you have one:

1. Create an app at <https://www.strava.com/settings/api>. Set **Website** to `http://localhost`
   and **Authorization Callback Domain** to `localhost`, and add any icon. Reactivate it there if it shows as inactive.
2. Run `python strava_login.py`, paste the Client ID and Secret, and click **Authorize** in the browser.
3. Click **Sync**. Descriptions cost one request per run, and Strava allows about 100 every 15 minutes,
   so a long history can take a couple of syncs.

Sync skips the API once you've imported an export. To switch back to the API, delete `data/strava.json`.
To disconnect the API, delete `~/.strava/tokens.json` and revoke the app at <https://www.strava.com/settings/apps>.

## Training plan (Garmin Coach)

If you have an active running plan in Garmin Connect, such as a Garmin Coach plan, a panel at the top shows:
- the plan's name, current phase, week number and a countdown to race day
- a timeline of the plan's phases (Base, Build, Peak, Taper) with a marker for today
- this calendar week and next (Monday to Sunday), one tile per day:
  - **Done:** what you actually ran (distance, time, pace) with the workout that was planned. Click it to open the run.
    A day also counts as done if Garmin says the workout is complete.
  - **Missed:** past planned workouts you didn't run are crossed out.
  - **Today and ahead:** Coach's workouts: name, target (e.g. 3×8:00 @ 5:45/km), estimated duration, and Key and Long-run flags.
  - Coach only lists today onwards, so this week's earlier days use what it had planned on earlier syncs (`plan_history.json`).
    Days past the end of Coach's 7-day plan show "Not planned yet".

Above the days, **This week** (Monday to Sunday) adds up the distance you've already run this week (every run, plan or not)
and the estimated distance of the workouts still to come, including today's if you haven't run yet.
It also shows the total time, last week's distance for comparison, and how many workouts you missed.
**Training load** shows the acute:chronic ratio you'd reach by Sunday if you do the rest of the week's workouts:
this week's total (done + planned) ÷ the average of this week and the 3 weeks before. A coloured bar marks it, and today's value,
against the ranges (under 0.8 lighter than usual, 0.8–1.3 productive, 1.3–1.5 ramping quickly, over 1.5 a sharp jump).
A second line, **Next 7 days**, works the same way for today and the 6 days after as Coach has planned them:
today's run (or today's workout if you haven't run yet) plus the planned workouts ÷ the average of those 7 days and the 21 before.
Hover over either for the working.

Click (or press Enter on) a workout to see its steps, like Garmin Connect's workout page: an effort
profile, then each step with its duration or distance, pace target, and an estimated distance. Repeats are grouped.
Distances are estimated from each step's time at the middle of its pace range (Garmin doesn't provide one).
Steps without a pace target (e.g. heart-rate targets) use your average pace over the last 4 weeks, marked with \*.
As in Garmin's own totals, the recovery after the final rep is left out.

Garmin Coach adapts each week to how your training went, so Garmin only publishes the current
Monday–Sunday week. Next week's workouts appear once it starts. The plan refreshes on Sync, and in the background
when the dashboard opens if the saved copy is more than 3 hours old or from yesterday (the page shows the saved
copy meanwhile, and swaps in the new one when it arrives).

### Goals

Goals come one after another: say, run 16 km, then finish a marathon, then a marathon in under 4:30. The second card
on Plan's carousel shows the current goal (the earliest one not yet hit) and how you're doing: for a distance, your
longest run since you set it; for a time, the prediction for that distance and your best time since. A trophy's cup
fills with gold as you get closer, with the percentage beside it: for a distance, how far your longest run got; for a
time, empty when the prediction is 10% slower than the goal and full once it's inside it. It sparkles for two weeks
after you hit a goal. Tap it for
**Goals**, to add one (a distance, an optional time to beat, and the date runs count from: today, a date in the past,
or **When I hit my last goal**), change or remove one, and see when and on which run each was hit.

A goal is hit by the first run after its date that goes the distance (98% of it, as GPS measures a little short) and,
for a time goal, does it in under the time: the whole run, or your best stretch of that distance in a longer one.
The run is worked out again each time, so changing a goal's date or target finds the right one. When a sync finds a
run that has just hit your goal, your phone gets a notification (if they're on: see "Year in review"). Goals are kept
in `goals.json`.

### Marathon pace check

When one of your goals is a marathon under a time, the last card on Plan's carousel compares that time with the current
prediction (Garmin's, as on the Marathon prediction card) and says **Ahead of goal**, **On track** or **Behind goal**.
Fitness usually keeps improving through a build, so a gap of up to 0.3% of your goal for each week left to race day
(at most 4%) counts as on track. Tap the card to change the goal time and for the detail:
- the goal, the prediction and the weeks to race day
- your long runs in the last 6 weeks (tagged long run, "long" in the title, or 16 km and over) and how their pace compares
  with goal pace. Long runs are usually 10–20% slower than marathon pace. It also shows your longest run in 6 weeks, against
  the 29–32 km most plans build to
- your faster sessions in the last 6 weeks (tagged workout or race, all-out, or tempo, intervals, threshold and the like
  in the title), with the fastest 5 km (or mile) in each, against goal pace and the goal's threshold pace
- what the goal needs at 5 km, 10 km and the half (Daniels' tables), against your fastest stretch of each in 6 weeks

## Year in review

A look back at each year of your running, like Spotify Wrapped: full-screen pages, one after another. Years are
counted from your first run (one that started on 9 January runs to 8 January the next year). Until a year ends,
**Year in review** (in More) shows that year so far. On the anniversary the year is ready: the Pi checks once an hour,
and from 9am that day it sends a notification to each phone that has them turned on. Tapping it (or the
**Your year one in review** chip on Plan, there for 4 weeks) opens the pages straight away.

The page shows each page of the year as a thumbnail; **Watch** or a thumbnail opens them full screen. Tap the right
of the screen for the next page, the left to go back, and hold to pause; each page moves on by itself after 7 seconds.
Each page animates as it opens: words fade and slide in one after another, numbers count up, the months' bars grow,
and a goal's route draws itself from start to finish (none of this if your phone is set to reduce motion).
**Share** sends the page you're on as a picture (1080×1920, the size Instagram Stories uses) through your phone's
share sheet: Instagram Stories, WhatsApp, Messages and the rest. It's always the finished page, even mid-animation. Where a browser can't share pictures it saves one. The pages:
- the year, then distance, runs, time and climb
- your whole year, if you also walked or went to the gym: days with a run, walk or gym session, and the time spent on each
- for year one, your first run against your longest since
- distance month by month, the biggest month and the biggest week
- everywhere you ran: your routes drawing themselves month by month, the place you run most in a big box (the roads you
  run most end up brightest) and everywhere else in a small box each. Runs starting within 8 km of each other are one
  place, named from the town Garmin puts in a run's name, else the run's title or date; nothing is looked up online
- your [badges](#badges) from that year: medals dropping onto the wall and patches pressed onto the bag, for the places you
  first ran or walked in that year. Those you said no to are left out
- your goals that year as a row of trophies that fill with gold one after another (with sparkles for each goal hit, and
  the one you're still on filled as far as you've got), then a page for each goal hit: when, on which run, its distance
  and time, and its route
- your fastest 1 km, mile, 5 km, 10 km, half and marathon that year (PBs marked), and your races
- habits: the time of day you usually run, favourite day, and the longest streak of weeks with a run or gym session
- the gym: sessions (in all and by month), sets, time, weight lifted and the biggest gains in estimated 1-rep max
- walks and hikes: distance, time, climb and steps, the one with the most climb, and the longest with its route
- distance on each pair of shoes, 6 of the year's photos, and the year in numbers

**Notifications:** in More, **Notifications → Turn on**. On an iPhone this only works in the Run Log app on your
Home Screen (iOS 16.4 or later), not in Safari: add it first (see "On your phone"), open it from there, then turn
them on and allow them. **Send a test** checks it works. The Pi signs each message with its own key
(`data/vapid.pem`, made the first time) and sends it through your phone's push service (Apple's, for an iPhone).
That service only sees the site's address and the message.

## All-time PBs

The **All-time PBs** panel shows your fastest 1 km, mile, 5 km, 10 km, half marathon and marathon
*within* any run (for example, the quickest 5 km inside a 10 km race), plus your next-best effort. They're worked out
from each run's original recording:

- **Runs in your Strava export:** read from the FIT, GPX or TCX files in the zip when you run `strava_import.py`.
- **Newer runs:** on **Sync**, the original file is downloaded from Garmin. This is capped at 40 per sync.

Paused time doesn't count. Treadmill runs you've calibrated afterwards are scaled to the corrected distance.
Results match Garmin's own PBs to within about a second (a calibrated treadmill run can differ by a few seconds).
Runs recorded on a phone (GPX) depend on phone GPS, which is less precise than a watch.
Runs listed in `pace_exclude.json` are ignored.

## Fitness panel

The **Fitness** panel on Overview shows where you are now, with a trend line and the change over the selected date range:

| Measure | Where it comes from |
|---|---|
| **VDOT** | Worked out here from your best effort of a mile or more in the 12 weeks before each week (see Pace predictions) |
| **VO₂max** | Garmin's estimate, from heart rate against pace on your runs |
| **Resting HR** | Garmin, 7-day average (lower is generally fitter; a jump can mean fatigue or illness) |
| **HRV** | Garmin's 7-night average and status, with your usual range shaded |
| **Fitness age** | Garmin, from VO₂max, resting HR, BMI and vigorous activity |
| **Training load** | Worked out here: last 7 days' distance ÷ your average week over the last 28 days. 0.8–1.3 (shaded) is the usual productive range; above 1.5 is a sharp jump |

**VDOT vs VO₂max:** VO₂max is your aerobic engine size (Garmin estimates it from heart rate). VDOT is worked out
from how fast you've actually run, so it also reflects running economy and how hard you've raced. It's usually lower
than VO₂max, and it's what the VDOT race predictions use. Garmin data (VO₂max, resting HR, HRV, fitness age) refreshes
on a Sync that finds a new run (or 6 hours since it last did), and in the background when the page opens if the
saved copy is more than 12 hours old. Garmin's training status, lactate threshold and
endurance score aren't shown because Garmin returns nothing for them for this watch.

## Pace predictions

The **Predictions** page predicts what you'd run all-out *today* at 5 km, 10 km, half and marathon.

Three well-known measures, side by side:

1. **Garmin's** race predictor, from your VO₂max and recent training. It's the main figure at every distance, and the one
   the goals and marathon pace check use. If Garmin has none, VDOT takes its place.
2. **VDOT.** Your strongest effort of a mile or more in the last 12 weeks (from the best-effort data above) gives a fitness
   score using Jack Daniels' and Jimmy Gilbert's formulas, and that gives an equivalent time at every distance.
3. **Riegel's** classic formula (`T₂ = T₁ × (D₂/D₁)^1.06`), from the same effort.

VDOT and Riegel assume you're as well trained for long races as short ones, so they're often too fast for a half or a marathon
until you've built the long runs. At the bottom of the page each past race is predicted with them using only the runs before
it, and compared with your actual time (Garmin only keeps monthly figures, so it isn't checked).

**Which runs count as all-out efforts:**
1. Anything you've set with the **All-out effort** switch (click a run on the Runs page). Saved in `races.json`.
2. Otherwise, runs whose Strava run type is **Race**.
3. Runs that aren't in your Strava data at all (e.g. newer than your last export) are guessed from the title
   ("10k", "Half", "parkrun"…).

Short races run well below your fitness (a jogged parkrun) are left out of the average miss, unless you switched them on yourself.

**Easy-pace outlook.** On Overview, switch the pace chart to **Easy runs**. It shows your easy runs, a
robust trend line (Theil–Sen, which odd runs don't throw off) through the last 16 weeks, and a dashed projection with a
shaded likely range (80%) up to race day, or 12 weeks ahead if there's no plan. Improvement slows over time, so the projection
follows the trend for at most 12 weeks and then holds level. A run counts as easy if it's tagged Easy run, Recovery or
Long run (and not if it's tagged Workout or Race); otherwise if its title says easy, base, recovery, long run or jog; otherwise
if its average heart rate is at or below your zone 4 floor from Garmin.

## Photos and videos

Runs and gym sessions can have photos and videos, as on Strava. On a phone, a run's card shows its route with the
first photo beside it (a session's card shows its photos); tap a photo to see them all full screen and swipe between
them. A run or session's own page lists every photo, with **Add** to upload more from your phone (photos or videos,
several at once), and **How did it go?** has the same Photos section, so you can add them as you name a new run or
walk. In the full-screen view, ⋯ can make a photo the one shown on the card, pin it on the map, or delete it from Run
Log.

**On the map:** a run or walk's map shows each pinned photo as a small round picture where it was taken; tap it to see
it full screen. A photo uploaded from your phone pins itself: by the place it was taken, if the photo says (within
1 km of the route), or else by the time it was taken, matched to that moment of the run (up to 10 minutes before the
start or after the finish counts as the start or finish). Routes saved before routes kept their times are fetched
again from Garmin the first time this is needed. Strava's export strips both, so its photos are pinned by hand: ⋯ →
**Pin it on the map**, then tap the route where you took it (**Move it on the map** and **Take it off the map**
change it later). To find them, the **Unpinned photos** filter on Runs and on Walks lists every run or walk with
a map and photos not on it yet, across all dates (the date range doesn't apply), and says how many photos are left.

**Photos from Strava** (in **More**) takes the `export_….zip` Strava emails you (see "Option A" above for how to ask
for it) and puts every photo and video in it onto the run, walk or gym session it belongs to: runs and walks by their Strava
ID, gym sessions by start time (within the hour). It also brings in the export's walks and hikes (with their routes), so
those only on Strava show on **Walks** too. Anything else Run Log doesn't track is left out. Upload a
newer export any time: photos already there aren't added twice. On a computer the page is at `/#/photos`.

Photos are kept on the server in `data/media/`, as a phone-sized copy (1600 px) and a thumbnail, turned the way
the camera was held; the full-size original isn't kept. Videos are kept as they are. Thumbnails stay on your phone
for offline use. Photos picked offline (or when the Pi can't be reached) are kept on the phone, shown with
*Waiting to upload*, and upload when you're back online; ⋯ → **Don't upload it** drops one. Deleting, pinning or
reordering photos needs a connection.

If uploads fail with "too big" behind a reverse proxy, raise its upload limit (in nginx, `client_max_body_size`).

## Sharing a run, walk or gym session

The share button (the box with an arrow, next to ✕) at the top of a run, walk or gym session makes a picture to post,
like Strava's. Pick a **layout** and a **background** under the preview, in any combination; the layout thumbnails
show each one on the background you've picked.

Layouts:
- **Stacked**: the name and date, the route, then distance, pace and time large, one under another.
- **Along the bottom**: small, with the numbers in a row, so a photo shows.
- **Big number**: the distance (or the weight lifted) huge, with pace and time in one line under it.
- **Route** (runs and walks): the route large, with a line of numbers under it.
- **Card**: everything in a rounded card, with the route in a panel and the numbers side by side.

A gym session shows the top set of its first few exercises, and the time, volume and sets, in place of the route.

Backgrounds:
- **None**: see-through, cropped to the words and route, to go on a photo of your own. **Copy** it, then in an
  Instagram story tap the text tool and **Paste**; or **Share** it to save it to Photos.
- **Colour**: orange, blue, green or charcoal, as a full 1080×1920 picture, Instagram Stories size.
- **Photo 1, 2…**: one of the photos on it, darkened a little where the words go.

**Share** opens the phone's share sheet (Instagram Stories, WhatsApp, Messages, Save Image); where a browser can't share
files it downloads the picture instead.

## Files

- `login.py`: one-time interactive sign-in that saves tokens
- `garmin_sync.py`: fetches running activities, keeps the fields the dashboard uses, caches them, and generates demo data
- `pace_exclude.json` (optional, not committed): Garmin activity IDs to leave out of pace stats (bad GPS, hand-entered runs),
  as `{"ids": [12345678901]}`. They still count toward distance and time. Reload the page after editing it.
- `strava_import.py`: imports titles, descriptions, tags and shoes (gear) from a Strava export zip or `activities.csv`
- `run_notes.py`: your own run titles, descriptions, tags and shoes, edited on the dashboard
- `strength.py`: reads Hevy's workout export, matches each workout to your watch's Strength activity, and builds the Strength page's sessions
- `gym.py`: routines, the exercise list and workouts logged on the Workout tab
- `data/gym.json` (created by the app, not committed): your routines, custom exercises and logged workouts
- `hevy_import.py`: imports a Hevy export from the command line (the Strength page's upload button does the same)
- `data/hevy.json` (created by the app, not committed): your last Hevy import. Each import replaces it
- `strava_login.py`: one-time Strava connection (OAuth in your browser)
- `strava_sync.py`: Strava token refresh, title and description sync, and matching Strava runs to Garmin runs
- `predictions.py`: VDOT and Riegel race predictions, and the easy-pace trend
- `races.json` (created by the app, not committed): runs you've marked all-out or not with the switch on the Runs page (`add` / `remove` lists of activity IDs)
- `skipped.json` (created by the app, not committed): planned workouts you've switched to **I'm skipping this one** on the Workout Schedule. They're left out of the week's distance estimate and training load. Entries are `date|workout name` and are forgotten after 4 weeks
- `run_notes.json` (created by the app, not committed): titles, descriptions, tags and shoes you've set on a run's pop-up. They win over Strava and Garmin; **Undo my edits** removes them
- `new_runs.json` (created by the app, not committed): runs a sync found that you haven't looked at yet, each with the planned workout it was for. They pop up one at a time (**How did it go?**) so you can set the title, description, tags and shoe; the description and tags are filled in from the workout. **Keep it as it is** or saving takes a run off the list; ✕ asks again next visit. Only runs from the day you first open this version onwards are queued
- `shoes.json` (created by the app, not committed): your shoes, their retirement distance and the default pair. A run's shoe is the one you picked, else its gear in your Strava export, else the default (for runs from the day it became the default)
- `efforts.py`: reads FIT, GPX and TCX recordings and works out best efforts for standard distances, and the GPS route for the map
- `streams.py`: a run in detail for Run analysis: pace, heart rate, height, gradient, cadence, laps and workout steps
- `data/hr_source.json` (created by the app, not committed): whether each activity's heart rate came from a chest strap or the watch
- `data/home_routes.json` (created by the app, not committed): route ideas saved ahead from your usual start
- `data/media/` and `data/media.json` (created by the app, not committed): photos and videos on runs and gym sessions
- `goals.py`: your running goals, the run that hit each one, and the notification when a run does
- `goals.json` (created by the app, not committed): your goals, in the order you set them
- `review.py`: works out your years of running from your first run, and marks each ready (and notifies) on its anniversary
- `push.py`: notifications on your phone (Web Push): the signing key, the phones that turned them on, and sending
- `data/vapid.pem`, `data/push.json`, `data/reviews.json` (created by the app, not committed): the notification signing key (private),
  the phones that turned notifications on, and which years in review are ready
- `planner.py`: suggests routes of a given distance from the paths you run, for the Routes page
- `paths.py`: merges your runs' GPS into a network of the paths you run, for the Your paths map
- `osm.py`: fetches footpaths and streets near you from OpenStreetMap, for route ideas where you haven't run
- `badges.py`: keeps where you've put your badges, and those you said no to. The artwork is in `static/badges.js`
- `data/badges.json` (created by the app, not committed): the same, saved. It can't be worked out again
- `places.py`: looks up the towns, countries and points of interest on your routes, for the Places page
- `data/osm/` (created by the app, not committed): what OpenStreetMap said about each map square, fetched again if deleted (so not in backups)
- `backup.py`: nightly backups, the download in More, and restoring one
- `data/backups/` (created by the app, not committed): the nightly backups and a copy of your photos
- `tests/`: checks of what a sync does when Garmin fails, of syncs in the background, of backing up and restoring, of matching routes to places, and of saving badges, on made-up data. Run them with `python -m unittest discover tests`
- `app.py`: Flask server: localhost only unless `--host` is given (`--demo`, `--port`, `--host`); optional password and background sync
- `config.py`: where data and tokens are stored, and the environment-variable settings
- `Dockerfile`, `docker-compose.yml`: container setup (see "Running it on a server with Docker")
- `deploy.sh`: updates the server by itself when there are new commits (see "Updating by itself")
- `docker-compose.override.yml` (created by you, not committed): your own Docker settings, such as the password
- `templates/index.html`, `static/`: the dashboard (vanilla JS and SVG, no CDN dependencies)
- `static/sw.js`: the service worker that keeps a copy for offline use (served at `/sw.js`)
- `static/icons/`: the home-screen icon (`icon.svg` is the source; the PNGs are made from it)

## On your phone (add to home screen)

The dashboard works as a home-screen app: its own icon, full screen with no browser bars, and it opens where you left off.

**iPhone:** open the dashboard's address in **Safari** (it has to be Safari), tap **Share** (the square with an arrow),
scroll down and tap **Add to Home Screen**, then **Add**. Open it from the new **Run Log** icon and sign in once:
the home-screen app keeps its own sign-in, separate from Safari's, for 90 days after you last open it.

**Android:** in Chrome, open the menu (⋮) and tap **Add to Home screen** (or **Install app**).

Add it from your HTTPS address if you have one. When you come back to the
app after a few minutes, it reloads the latest data, so runs the background sync (`SYNC_EVERY_HOURS`) has picked up
appear. Tap **Sync** to fetch from Garmin straight away.

### The phone layout

On a phone (or any screen up to 700 px wide) the page tabs give way to a floating, see-through tab bar at the bottom
with six sections; the web version keeps its usual tabs along the top.

- **Plan** (home) and **Runs** both start with the same chips: your next workout, runs waiting for a title (tap it
  to name them one after another, in place of the **How did it go?** pop-up, which the web version still shows) and
  days to race day. Under them is a row of swipeable cards, all the same size on every tab.
- **Plan**'s cards are your streak (weeks in a row with a run or gym session, with a flame once this week has one, and
  each day's planned distance in its circle), training load now and over the next 7 days, VO₂max on a gauge in
  Garmin's five ratings for your age, and your marathon prediction (Garmin's, with VDOT's beside it); then the
  plan's phases, race day and this week's total, and the days of this week and next, one per line.
- **Runs**' cards are distance a week over the last 12 weeks (tap a week for its distance, time and climb), calories
  burned running each week (Garmin's figure for each run; gym sessions don't count), your race predictions for 5 km to
  the marathon, and your shoes in use with how worn each pair is (tap it for **Shoes**, to add, edit, retire or pick
  the default pair). Then your runs as a feed like Strava's, each with a picture of its route's map. The search bar looks through all your runs (titles, notes, tags, shoe, dates); the tag
  filters are behind the button beside it.
- **Walks** is your walks and hikes, as Runs is your runs: Garmin's walking and hiking activities (their routes
  fetched with the sync, steps and time stopped included), with titles, descriptions and photos from Strava, plus any
  only on Strava (from its export). The chips are your last walk, walks this month and distance this year; the cards
  are distance a month over the last 12 months, this year's totals (walks, hikes, time, climb and steps) and your three
  longest walks. Below them, search, an All / Walks / Hikes filter and the walks as a feed with their maps and photos;
  tap one for its stats (moving and total time, pace, climb, steps, heart rate), map and photos, and to edit its title
  and description (kept in `run_notes.json` with the runs' edits, and editable offline). New walks join the runs in
  **How did it go?** (a **walks to name** chip on Walks too). On the web page the
  cards sit in a row and the feed is a grid.
- **Workout** logs a gym session as you do it (see "Logging workouts"). While one is going, a bar above the tab bar
  shows its time and rest timer; tap it to go back.
- **Strength** is about the gym alone. Its chips are your last session (tap to open it), sessions this week and any
  watch sessions still waiting for their Hevy sets (tap to go to Hevy import). Its cards are a gym streak (weeks in a
  row with a gym session), gym time a week over the last 12 weeks (tap a week for its sessions, time and volume),
  **Next session** and **Muscles you're missing** (only when there are some). Then
  your sessions as a feed of cards: time, exercises, volume, muscle groups and the first few exercises with their
  sets; tap one for every set and your heart rate.

  **Next session** suggests one of your routines. It gives each muscle a weekly target of working sets that suits a
  runner (6 for glutes, hamstrings, quads and calves, 4 for abs, 2–3 for hips, shins, lower back and the upper body,
  which also counts for less), then works out how due each one is: how far short of its target it is over the last
  7 days, and how long since you last worked it. A muscle with 2 or more sets in the last 48 hours is left to
  recover. Each routine scores for the due muscles it covers, a little more if you haven't done it in a while, and
  much less if it's mostly legs and Coach has a key or long run tomorrow: the usual advice is to lift legs on hard
  days (after the run) or well before one, and keep the day before a hard run easy. The card says what it covers,
  when you last did it and how it fits your runs; **Start** opens it in the logger and **Another idea** shows the
  next best.

  **Muscles you're missing** looks at the muscles that matter most for running (glutes, hamstrings, quads, calves,
  abs, obliques, shins, inner thighs and lower back). It lists any that none of your routines covers, and any you've
  skipped for 14 days or more while still going to the gym (a break from the gym altogether doesn't count), with an
  exercise that would cover it and why it helps. It shows up to three and is hidden when there's nothing to flag.
- **More**: Fitness and stats, PBs, Predictions, Route ideas and Strength progress (lifts over time, muscle groups and
  records) and Hevy import (where you upload Hevy's export; its row says when you last did and flags sessions
  waiting for sets), plus units and sign-out.

VO₂max ratings use men's or women's norms: the sync reads which from your Garmin profile, and until then you can
choose in **More**.

### Offline

Once you've opened the dashboard with a connection, it keeps a copy of the page and your latest data on the device, so
it still opens with no signal (or when the Pi is off). A bar at the top says you're offline and when the data is from.
It asks twice before saying so, as a phone's first request after waking up often goes missing: until then the bar says
**Connecting…** over your saved data, for up to 15 seconds.

- **Works offline:** everything you can look at, plus editing a run's title, description, tags and shoe (or a walk's
  title and description), the all-out switch, **How did it go?**, adding photos, marking a planned workout as skipped, and logging, editing or deleting a gym
  workout. A workout in progress is kept on the phone, so closing the app or losing signal doesn't lose it; it's saved
  to the server when you finish (or when you're next online). Edits show straight away, marked
  *waiting to sync*.
- **Needs a connection:** Sync, adding or changing shoes, uploading a Hevy export, **Undo my edits**, and signing out.
  They're greyed out while offline. Map backgrounds don't load, but routes you've opened before still draw.
- **Back online:** the page notices (it retries after 3 seconds, then less often, down to every 30, and whenever you come back to the app) and sends
  what's waiting. Each run is checked field by field against the server: anything nobody else changed is saved; a
  field that was also changed somewhere else in the meantime (another device, a Strava import) is a **sync conflict**.
  A pop-up shows a merged version to check: tags from both, both descriptions one after the other, and this
  device's title, shoe and all-out setting. Each field has a switch for **Both**, **This device** or **Elsewhere**;
  **Looks good** saves it. ✕ leaves it for later; **Sort it out** in the bar brings it back.

Edits waiting to sync live in that browser's storage. Signing out deletes them and the saved copy, after a warning
if anything hasn't synced. In demo mode (`--demo`), the bar under the header has **Pretend I'm offline** and
**Try a sync conflict**, so you can try both without a server.

## Strength workouts (Hevy)

Log your sets in Hevy as usual, and start a **Strength** activity on your watch at the same time for heart rate. Hevy's
API needs Hevy Pro, so the sets come from its free export instead:

1. In Hevy: **Profile → Settings → Export & Import Data → Export Data → Export Workouts**. Save `workout_data.csv`.
2. On the dashboard's **Strength** page, click **Upload Hevy export** and pick the file. Or from a terminal:
   ```bash
   python hevy_import.py ~/Downloads/workout_data.csv
   ```
   In Docker: `docker compose run --rm -v ~/workout_data.csv:/import/w.csv:ro runlog python hevy_import.py /import/w.csv`

Hevy exports your whole history every time, so each upload replaces the last. Garmin's strength activities come in with
the normal Sync. A Hevy workout is matched to a watch activity when their times overlap (or start within 20 minutes),
the same way Strava runs are matched to Garmin runs. A matched session gets the watch's heart rate, zones, training
effect and calories; one that isn't still shows, marked **Hevy only** or **Watch only**. If Hevy is connected to
Garmin Connect it also posts its own copy of each workout there (no heart rate); those copies are recognised and
folded into the same session rather than counted twice.

Volume is weight × reps over working sets (warm-ups and gym cardio like the elliptical don't count), using the weight
as you logged it: if you log the pair of dumbbells' combined weight (2 × 14 kg as 28 kg), that's what counts. The estimated 1-rep max uses the Epley formula on sets of 12 reps or fewer.

A session with sets also shows **Muscles worked**: a front and back body map, shaded deeper for the muscles that
got more sets, with the most-worked ones listed. Each exercise's muscles come from its name (a Romanian deadlift
works hamstrings fully and glutes and lower back in part, a lat pulldown works lats and some biceps), so a working
set counts as one set for the main muscle and part of a set for the helpers. Warm-ups, cardio and balance work
don't count.
Muscle groups come from each exercise's name. Body-weight moves track your best reps, and holds like planks your
longest hold.

## Logging workouts

The **Workout** tab records gym sessions in Run Log itself, so you don't need Hevy (Hevy imports still work alongside).

- **Routines**: the first time it opens, it makes routines from your last Hevy workout of *More Double Leg*,
  *Gap Filling & Upper*, *More Single Leg* and *Mostly Upper*, with their sets as targets. **+ New routine** makes
  another; ⋯ on a routine edits, duplicates or deletes it. In a routine you add exercises, sets with target weights
  and reps, set types (warm-up, drop, failure), notes, a rest timer per exercise and supersets.
- **Start routine** (or **Start empty workout**) opens the logger. Each set shows what you did last time, and its
  boxes are filled in with the routine's targets (or last time's) as grey hints. Tick ✓ to log a set: an empty box takes
  its hint. Ticking starts the exercise's rest timer (beeps and buzzes at the end; ±15 s or skip). Tap the set number
  for its type or to remove it, *Previous* to copy last time, ⋯ on an exercise to reorder, replace, superset or
  remove it, and **+ Add exercise** to pick from the list (search, filter by muscle, or create your own). ⌄ minimises
  it while you look at something else.
- **Progress nudges** (double progression): you stay at a weight until every working set gets its target reps,
  then go up a step.
  - The target is the routine's reps, or the reps you were getting before you last went up, whichever is more. So
    after 24 kg × 10, a first go at 28 kg × 8 aims for 10 at 28 kg next time: the boxes show 28 kg and 10 reps, with
    a line saying so (even if the routine still says 24 kg, or you updated it to 28 × 8).
  - When every working set got its target and none was taken to failure, the weight boxes suggest the next step up,
    in blue with an ↑, with a line under the name saying how much. Tick ✓ on an empty box to use what it shows, or
    type your own.
  The steps go by the equipment in the exercise's name:
  - **Dumbbell**: 2 kg (5 lb) per dumbbell. Two-dumbbell moves go up 4 kg, because you log the pair's combined
    weight; moves done with one (single-arm or single-leg names, goblet squats, pullovers) go up 2 kg. If it's got one
    wrong, ⋯ on the exercise has **I use one dumbbell for this** (or two), which is saved for that exercise.
  - **Kettlebell**: the next common size (16 → 20 kg).
  - **Barbell, machine, cable and anything else**: 2.5 kg (5 lb).
  - Assisted machines, bands and bodyweight moves get no nudge. Warm-ups keep last time's weight, and a weight a
    routine sets is used when it's already heavier than the suggestion.
- To reorder exercises, as in Hevy, hold an exercise's name for a moment: the exercises fold to one line each, drag
  the one you're holding to where it goes and let go. **Reorder exercises** in its ⋯ menu shows the same list to
  drag at leisure, then **Done**. The same works when editing a routine or a saved workout.
- **Finish** offers **Finish and save** or **Discard workout**. Saving keeps only the sets you ticked off (any
  unticked ones are left out), with a title and note. If you changed the
  routine's exercises or sets, it offers to update the routine. The session then shows on **Strength** like a Hevy one,
  matched to your watch's Strength activity in the same way. Tap it there to **Edit workout**, **Delete workout** or
  **Save as routine** (any session, Hevy ones too).

If you log a workout here and also in Hevy, the one logged here wins and the Hevy copy is left out.

## Routes

The **Routes** page suggests routes for a run of the distance you pick (5, 8, 10 or 15 km or a half marathon; or
3, 5, 6.2 or 10 miles), from roads you've already run where you can, and near where you are.

**Your paths** (`paths.py`): all your runs' GPS is merged into one network of the paths you run, so the same road, run on
either side or in either direction, becomes a single line, split into segments at the junctions where your paths branch.
The map shows it under the suggestions: the thicker and brighter a line, the more runs have used it; tap one for its
length, how often you've run it and when you last did.

**Where they start.** The page asks your browser where you are (it asks your permission the first time; **Update my
location** asks again after you've moved). Your runs' starts are grouped into places (starts within 200 m of each other):
- Near places you've started from (within 1.2 km), ideas start from up to three of them, nearest first: so at the top
  or the bottom of a hill you usually start from, either can be used.
- Elsewhere you've run plenty (3 km or more of your paths within 1.5 km), they start from where you are, on your roads.
- Somewhere you haven't run, they start from where you are, on footpaths and streets from OpenStreetMap (`osm.py`),
  preferring footpaths, parks and quiet streets to busy roads. The streets are fetched from OpenStreetMap's public
  Overpass service: only a box around your position rounded to ~100 m is sent. This often takes a minute or two the
  first time for an area (it's then kept for 6 hours, and a bigger area also answers for shorter runs there), longer
  than a proxy in front of the dashboard will usually wait, so the server fetches in the background and the page asks
  again every few seconds, saying it's fetching. It still fails now and then when the service is busy; try again later.
- Where you've run a little but not enough for three ideas, yours show straight away and OpenStreetMap fills in the rest.
- If your browser won't say where you are, ideas start where you usually start (the place most of your runs begin).

**Route ideas** (`planner.py`): thousands of
candidates are tried by walking out along your paths, picking roads you run often more readily and tending to keep
going the same way, and either turning back
the same way at half the distance (an out-and-back, only if the way out is fairly direct) or coming home the most familiar
way (a loop; a "lollipop" if much of it is the same road out and back). They're scored on how much is on roads you run
often and how close they are to the distance, and the best three that share no more than half their roads with each
other are shown, with at least one loop and one out-and-back where there are any. Each says which way it heads, how much
is on roads you run often, and whether you've run it before (runs sharing at least 70% of its roads). Pick one to see it
on the map; **Show other ideas** gives three more that avoid the roads of those you've seen.

The same ideas appear when you open a workout on the **Workout Schedule** that's still to do: three routes of about
the workout's estimated distance (rounded to 100 m), with a map of the one you pick. They sit behind a
**Route ideas** row that you tap to open or close, so looking at your week away from home doesn't plan routes for
wherever you are. It always starts closed. Its second line says where they'd come from (*3 saved from home*, or
*Plan from where you are*). The route on that map is coloured
by the workout's steps: effort in blue, warm-up and cool-down in light blue, recovery in grey, with each step's
estimated distance stretched to fit the route, so you can see roughly where each rep falls. Each direction is drawn on
its own side of the road, so on an out-and-back the way back doesn't hide the way out. A run with one kind of step all
the way (an easy run) keeps a plain line.

Your paths and ideas on them are worked out on the server from your saved routes. Your location goes only to your
own server, and on to OpenStreetMap (rounded) only when you're somewhere you haven't run enough.

**Saved ideas from your usual start.** Planning ideas takes a few seconds on a Pi, so the server works them out ahead
from the place you start most runs, for each planned run still to come this week and each of the Routes page's
distances, and saves them (`data/home_routes.json`). Within 2 km of that start (or when the phone won't say where you
are), the Routes page and workout pop-ups show them straight away; further away, ideas are planned from where you are
as before. **Show other ideas** is always planned fresh. They're brought up to date in the background after each Sync
and whenever Garmin Coach changes the plan (it often re-plans after a skipped day): only distances that are new to the
plan are planned again, unless your runs have changed, which redoes them all. Planning the full set takes a minute or
so (longer on a Pi), mostly fetching OpenStreetMap streets to fill out the longest distances.

## Places

The towns, countries and points of interest you've been to, worked out from the routes of your runs and walks. Tap a place
for the runs and walks that went there. Filter by runs or walks, and sort by most visited or newest. Each run's and
walk's pop-up lists its places too, marking those you went to for the first time.

- **Towns:** you've been to one when a route comes within 1.5 km of its centre (2.5 km for a city, 600 m for a village).
  Where two overlap, each part of the route counts for the one it's closest to for its size, so passing a town on the far
  side of a harbour usually doesn't count.
- **Points of interest:** a route passes within 75 m, or goes inside. Landmarks are castles, forts, cathedrals, monuments,
  ruins, ancient sites, piers, windmills, lighthouses, airports (within 200 m) and tourist attractions; nature is national
  parks, hilltops, beaches, waterfalls, viewpoints and nature reserves. Only those with a name on OpenStreetMap count, and not
  ticket offices, car parks and the like.
- **Countries:** that of the nearest town. England, Scotland, Wales and Northern Ireland count separately.

**What's sent:** the names come from OpenStreetMap's public Overpass service. The map is split into squares about 11 km
across, and it's asked once about each square your routes touch. It learns which squares those are (your home's among
them), but never a route, a date or which places you passed: the matching is done on your own server.
The first time takes several minutes, as the service limits how fast it can be asked. After that it's only asked when you go
somewhere new. If it can't be reached, the app leaves it half an hour and then tries again after the next sync, or when
you next open the app.

## Badges

Going somewhere of note for the first time earns a badge: a patch for your bag if you walked there, a medal for your wall if you
ran (or one of each). Countries, cities, national parks, airports, and landmarks and nature spots with a Wikipedia page
count. For anywhere else you've been, open it on the Places page and choose **Make a patch** or **Make a medal**.

- A chip on Plan and Runs says when there's a new one. Tap it to put the badge up, choose where it goes, or say no thanks. When
  there are more than five, it opens the Badges page instead, where you can put them all up at once.
- On the Badges page, drag new ones into place from the row at the top. To move one that's already up, drag it with a mouse,
  or tap **Rearrange** first on a phone. Dropping a medal on another swaps them.
- Tap a badge to see when you were first there, or to take it down. Those you've said no to are at the bottom of the page, and can be
  put up from there.

The artwork is in `static/badges.js`, as code rather than image files, so it stays sharp at any size and nothing is
looked up. Countries get their flag, on a rounded rectangle (or the flag's own shape, for the few
that aren't). Some places have a drawing of their own. Anywhere else gets a picture for its kind (a castle, a beach, a pier), in one of
a few colours, and changes by itself if a drawing is added later. To add one, see the note at the top of that file.

Badges work offline: what you change is sent when you're back.

## Run analysis

**Run analysis** in a run's pop-up opens charts of its pace, heart rate, height, gradient and cadence, by distance or time.
Slide along any of them to read every number at that moment. Below are the splits for each km or mile, time in each heart rate
zone (your Garmin zones as they are now), and pace and heart rate uphill, on the flat and downhill.

If the run was a workout sent to the watch, its steps are shaded behind every chart, with each step's target pace boxed on
the pace chart, and a table compares each rep with its target. The steps come from the watch's own recording, so they sit
exactly where you ran them. **Show intervals** turns the shading off.

It's read from the original watch file and kept slimmed down (about 900 points a run, 20-40 KB) in `data/streams/`. New runs are saved
as they sync; an older run's file is downloaded from Garmin the first time you open its analysis. Pace is averaged over 12
seconds or more and gradient over 100 m, and pauses are left out. Runs that are only on Strava, or typed in by hand, don't have it.

**Chest strap or wrist:** under a run or walk's average heart rate it says what measured it, **Chest strap** or **Wrist** (or
**HR sensor** for one that isn't a Garmin HRM), and so does the heart rate chart. It comes from the list of sensors Garmin
keeps with each activity, looked up once for each during a sync (up to 60 a sync, newest first, so older ones fill in over
the first few). It means the strap was connected: if it dropped out part way, the watch may have filled in from the wrist.

## Route maps

A run's pop-up shows its route in orange on a quiet map coloured to match the dashboard (light or dark, following your
device), with the start (green), finish (chequered flag) and a marker at each km or mile. Routes come from the same original watch files that best efforts are read from: Sync downloads them from Garmin
(up to 60 runs per sync, newest first, so a fresh install fills in over a couple of syncs), and `strava_import.py`
saves the ones in your Strava export. They're kept slimmed down (a point every ~8 m, a few KB each) in
`data/tracks/` (or `runlog-data/tracks/` in Docker). Treadmill runs have no GPS, so they have no map.

The buttons under a run's map colour its route by **pace** (four parts, about a quarter of the run each, evened out over
about 100 m), **heart rate** (your Garmin zones) or **gradient** (blue downhill, grey flat, orange uphill), with a key below. They use the same
detail as [Run analysis](#run-analysis), so runs that are only on Strava don't have them. Where you ran the same road twice, the later pass is on top.

The map is [OpenFreeMap](https://openfreemap.org)'s OpenStreetMap data (free, no account or key), drawn in your browser
by [MapLibre](https://maplibre.org) (5.24.1, BSD licence, kept in `static/vendor/maplibre/`). If the map data can't be reached,
the map falls back to plain openstreetmap.org tiles. Nothing about your runs is sent to them beyond which part of the map to show.

