"""Import your Hevy workouts from its CSV export (no Hevy Pro needed).

Get the export in the Hevy app: Profile → Settings → Export & Import Data → Export Data →
Export Workouts. Then either upload it on the dashboard's Strength page, or run:

    python hevy_import.py ~/Downloads/workout_data.csv

Hevy exports your whole history, so each import replaces the last one.
"""

from __future__ import annotations

import sys
from pathlib import Path

import strength


def main() -> int:
    if len(sys.argv) != 2:
        print(__doc__)
        return 1
    path = Path(sys.argv[1]).expanduser()
    if not path.exists():
        print(f"Can't find {path}")
        return 1
    try:
        got = strength.import_text(path.read_text(encoding="utf-8-sig"), path.name)
    except ValueError as e:
        print(e)
        return 1
    print(f"Imported {got['workouts']} Hevy workouts ({got['from']} to {got['to']}).")
    if got["skipped"]:
        print(f"Skipped {got['skipped']} rows with a date format I don't recognise. Let Claude know so it can add it.")
    import garmin_sync
    cache = garmin_sync.load_cache() or {}
    if "strength" in cache:
        p = strength.payload(cache["strength"])
        print(f"{p['hevy']['matched']} of them line up with a Strength activity from your watch (heart rate).")
    else:
        print("Press Sync on the dashboard to bring in your Garmin strength sessions and match them up.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
