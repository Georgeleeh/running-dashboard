# AGENTS.md

Run Log is one person's running and gym dashboard: Flask with plain JavaScript, fed by Garmin Connect. It runs in Docker on a Raspberry Pi, and that is the only live copy. Read the README section for the feature you are changing: it says how each one works and why.

Claude Code ignores this file when a `CLAUDE.md` exists, so `CLAUDE.md` must contain the line `@AGENTS.md`.

## Setup and tests
- Set up: `python3 -m venv .venv && .venv/bin/pip install -r requirements.txt`. The live container uses Python 3.12 (`Dockerfile`), so don't rely on anything newer.
- Run tests: `.venv/bin/python -m unittest discover tests`. Run them before every commit. There is no linter.
- Run it: `.venv/bin/python app.py` (port 5050). Add `--demo` for sample data that needs no Garmin account. Restart it after changing Python or templates.
- A test imports `tmpdata` before any app module, which points the app at a temporary folder. Never let a test read or write `data/`.
- To try something against real data, copy `data/` and the root settings JSONs to a temporary folder and set `RUNLOG_DATA` to it. Delete the copy afterwards.
- Check changes to the page in a browser at 402×874 (the phone it is mostly used on), in light and dark, as well as at desktop size.

## Code style
- Follow the file you are editing. Don't reformat code you have not changed.
- No build step, framework or CDN: `static/dashboard.js` is one plain script (with the badge artwork beside it in `static/badges.js`) and `static/style.css` one stylesheet. Add no libraries without asking.
- Wording in the app is plain British English, in short sentences.
- Update the README when behaviour changes, and add finished features to Done in `ROADMAP.md`.

## How it is put together
- State is JSON files, with no database. `config.DATA_DIR` holds the data and `config.SETTINGS_DIR` the settings. They are the same folder in Docker, but settings sit in the repo root when running locally.
- Write data files to a temporary file, then rename it, as `garmin_sync._write` does. Page loads read them during a sync.
- gunicorn must keep one worker: locks and caches live in memory.
- A sync answers with runs and the plan, and does slower work afterwards in `app._finish_sync`. Put new Garmin requests there, capped per sync.
- Garmin requests nobody pressed a button for must respect the back-off in `app._hold`.
- A failed Garmin request must never be saved as "nothing there" or replace good data. Leave it for the next sync, and stop on a rate limit or sign-in error.
- `static/sw.js` keeps copies of `/api/` replies and the page for offline use. Exclude any large or one-off download from it, as `/backup/download` is.
- Settings files added outside `DATA_DIR` must be listed in `backup.SETTINGS` and `.gitignore`. New files holding keys or tokens must be listed in `backup.PRIVATE`.

## Commits
- Commit and push only when asked. Work goes straight to `main`, with no pull requests.
- Write the subject as `Area: what changed`, e.g. `Sync: don't lose maps when Garmin can't be reached`. Explain why in the body.
- Commit with the GitHub noreply address already in the history, not a work or personal one.
- Don't force-push or rewrite history on `main`.

## Deployment
- **Pushing to `main` deploys.** The Pi runs `deploy.sh` every 5 minutes: it builds new commits, runs the tests, backs up, switches over, and goes back if the page or data don't load. Say so when asking for a yes to push.
- So check page changes in a browser before asking to push: the tests don't cover how pages look.
- A flaky test blocks deploys. Fix it rather than rerunning.
- Changing `deploy.sh`: try it on a throwaway clone with its own image, container name and port, including an update that fails. The Pi uses the old copy to install the new one.
- The Pi's own settings, password included, are in `docker-compose.override.yml` there, which git ignores. Never tell George to edit `docker-compose.yml` on the Pi: it makes `git pull` clash.
- To roll back, George runs `./deploy.sh back` on the Pi, or push a revert.
- Agents never connect to the Pi. Give George the commands to run.

## Boundaries
- Agents may edit code, run the tests and run the app locally without asking.
- Garmin is read-only: the app's saved sign-in may be used to fetch data, never to change anything in the account. Keep requests few.
- Never commit, print or share personal data or secrets: `data/`, the root settings JSONs, `runlog-data/`, tokens, `secret_key`, `vapid.pem` or backup zips. Keep personal dates and places out of the README and commit messages.
- Gym logs, goals, run notes, shoes, photos, badges and past plan weeks can't be fetched again. Never delete or overwrite them. A change to how they are stored must still read the old format.
- Never send locations or routes to a new outside service without asking.

## Product decisions
These look like mistakes but are deliberate:
- Two-dumbbell exercises log the combined weight, so a 2 kg step in each hand is 4 kg in the log.
- Year in review totals run from the anniversary of the first run, while its monthly charts show the calendar year.
