"""Where the app keeps its state, and other settings from environment variables.

Running locally, nothing needs setting: data goes in ./data, settings files sit next to the
code and tokens in your home folder. In Docker, set RUNLOG_DATA (e.g. /data) and everything
the app writes goes under that one folder, so a single volume keeps it all.

    RUNLOG_DATA        folder for cached runs, plan, fitness, races.json, pace_exclude.json
    GARMINTOKENS       Garmin token folder        (default ~/.garminconnect, or $RUNLOG_DATA/garmin-tokens)
    STRAVA_TOKENS      Strava token file           (default ~/.strava/tokens.json, or $RUNLOG_DATA/strava-tokens.json)
    RUNLOG_DEMO        1 = sample data, no Garmin account
    RUNLOG_PASSWORD    if set, the dashboard asks for this password (user name: RUNLOG_USER, default "runner")
    SYNC_EVERY_HOURS   if set, sync from Garmin in the background this often (e.g. 6)
"""

from __future__ import annotations

import os
from pathlib import Path

ROOT = Path(__file__).parent
_data = os.getenv("RUNLOG_DATA")

DATA_DIR = Path(_data).expanduser() if _data else ROOT / "data"
SETTINGS_DIR = DATA_DIR if _data else ROOT          # races.json, pace_exclude.json
GARMIN_TOKENS = Path(os.getenv("GARMINTOKENS") or (DATA_DIR / "garmin-tokens" if _data else "~/.garminconnect")).expanduser()
STRAVA_TOKENS = Path(os.getenv("STRAVA_TOKENS") or (DATA_DIR / "strava-tokens.json" if _data else "~/.strava/tokens.json")).expanduser()

DEMO = os.getenv("RUNLOG_DEMO", "").lower() in ("1", "true", "yes")
PASSWORD = os.getenv("RUNLOG_PASSWORD") or None
USER = os.getenv("RUNLOG_USER") or "runner"
SYNC_EVERY_HOURS = float(os.getenv("SYNC_EVERY_HOURS") or 0)
