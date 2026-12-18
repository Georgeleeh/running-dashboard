"""Import run titles + descriptions from a Strava data export (no API needed).

Get the export: strava.com → Settings → My Account → "Download or Delete Your Account"
→ "Request your archive". Strava emails you a zip (can take a few hours).

Then run either:
    python strava_import.py ~/Downloads/export_12345678.zip
    python strava_import.py path/to/activities.csv

Only activities.csv is read from the zip. Re-run it with a newer export any time.
"""

from __future__ import annotations

import csv
import io
import sys
import zipfile
from datetime import datetime, timezone
from pathlib import Path

import efforts
import strava_sync

RUN_TYPES = {"run", "trail run", "virtual run", "trailrun", "virtualrun"}
WALK_KEYS = {"walk": "walking", "hike": "hiking"}    # kept apart from runs, for the Walks page
TYPE_KEYS = {"trail run": "trail_running", "trailrun": "trail_running",
             "virtual run": "virtual_run", "virtualrun": "virtual_run"}  # else "running"
# Strava writes "Activity Date" in UTC; the wording depends on account language/locale.
DATE_FORMATS = [
    "%b %d, %Y, %I:%M:%S %p",   # May 25, 2026, 5:35:53 PM
    "%d %b %Y, %H:%M:%S",       # 25 May 2026, 17:35:53
    "%b %d, %Y, %H:%M:%S",
    "%d %b %Y, %I:%M:%S %p",
    "%Y-%m-%d %H:%M:%S",
    "%Y-%m-%dT%H:%M:%SZ",
]


def _activity_files(path: Path) -> dict[str, bytes] | None:
    """Return a reader for activity files inside the export zip (by their CSV Filename)."""
    if path.suffix.lower() != ".zip":
        return None
    z = zipfile.ZipFile(path)
    by_tail = {n.split("/", 1)[-1] if n.count("/") > 1 else n: n for n in z.namelist()}
    def read(fname: str) -> tuple[str, bytes] | None:
        full = by_tail.get(fname) or next((n for n in z.namelist() if n.endswith("/" + fname)), None)
        return (full, z.read(full)) if full else None
    return read


def _read_csv_text(path: Path) -> str:
    if path.suffix.lower() == ".zip":
        with zipfile.ZipFile(path) as z:
            name = next((n for n in z.namelist() if n.rsplit("/", 1)[-1] == "activities.csv"), None)
            if not name:
                raise SystemExit("No activities.csv found in that zip. Is it a Strava export?")
            return z.read(name).decode("utf-8-sig")
    return path.read_text(encoding="utf-8-sig")


def _parse_date(s: str) -> datetime | None:
    s = " ".join(s.replace(" ", " ").split())  # normalise odd spaces some exports use
    for fmt in DATE_FORMATS:
        try:
            return datetime.strptime(s, fmt)
        except ValueError:
            continue
    return None


def _num(s: str) -> float | None:
    try:
        return float(s.replace(",", ""))
    except (ValueError, AttributeError):
        return None


def parse_export(text: str, read_file=None, walks: bool = False) -> tuple[dict, list[str]]:
    """Runs from activities.csv (with best efforts and routes from their files), or with walks=True walks and hikes
    (routes only)."""
    rows = list(csv.reader(io.StringIO(text)))
    if not rows:
        raise SystemExit("activities.csv is empty.")
    header = [h.strip() for h in rows[0]]
    col = lambda name: header.index(name) if name in header else None
    i_id, i_date, i_name = col("Activity ID"), col("Activity Date"), col("Activity Name")
    i_type, i_desc, i_file = col("Activity Type"), col("Activity Description"), col("Filename")
    i_gear = col("Activity Gear")   # the shoe, e.g. "ASICS Gel-Nimbus 28 Comfies"
    i_tag = col("Tag")   # Strava's run type: "running|race", "workout", "long_run", "running|recovery"
    if None in (i_id, i_date, i_name, i_type):
        raise SystemExit(f"Unexpected activities.csv columns: {header[:8]}…")
    # "Distance" appears twice: first in your display units (km or mi), later in metres.
    dist_cols = [i for i, h in enumerate(header) if h == "Distance"]
    # Several other names repeat too; the later copy is the precise (decimal) one.
    last = lambda name: max((i for i, h in enumerate(header) if h == name), default=None)
    i_moving, i_elapsed, i_elev = last("Moving Time"), last("Elapsed Time"), last("Elevation Gain")
    i_avg_hr, i_max_hr, i_cal, i_cad = last("Average Heart Rate"), last("Max Heart Rate"), last("Calories"), last("Average Cadence")
    cell = lambda row, i: _num(row[i]) if i is not None and len(row) > i and row[i].strip() else None

    acts, bad_dates = {}, []
    for row in rows[1:]:
        if len(row) <= max(i_id, i_date, i_name, i_type):
            continue
        if row[i_type].strip().lower() not in (WALK_KEYS if walks else RUN_TYPES):
            continue
        when = _parse_date(row[i_date])
        if not when:
            bad_dates.append(row[i_date])
            continue
        metres = _num(row[dist_cols[-1]]) if len(dist_cols) > 1 and len(row) > dist_cols[-1] else None
        if metres is None and dist_cols:
            km = _num(row[dist_cols[0]])
            metres = km * 1000 if km is not None else None
        # The export only has UTC; convert to this computer's time zone for display.
        local = when.replace(tzinfo=timezone.utc).astimezone().replace(tzinfo=None)
        cad = cell(row, i_cad)
        acts[row[i_id]] = {
            "id": int(row[i_id]) if row[i_id].isdigit() else row[i_id],
            "name": row[i_name].strip(),
            "description": (row[i_desc].strip() if i_desc is not None and len(row) > i_desc else ""),
            "start_utc": when.strftime("%Y-%m-%dT%H:%M:%SZ"),
            "start_local": local.strftime("%Y-%m-%dT%H:%M:%S"),
            "distance_m": metres or 0.0,
            "has_description": True,
            # full stats, used for runs that exist only on Strava
            "type": WALK_KEYS[row[i_type].strip().lower()] if walks else TYPE_KEYS.get(row[i_type].strip().lower(), "running"),
            "moving_s": cell(row, i_moving) or cell(row, i_elapsed) or 0.0,
            "elevation_m": cell(row, i_elev) or 0.0,
            "avg_hr": cell(row, i_avg_hr),
            "max_hr": cell(row, i_max_hr),
            "calories": cell(row, i_cal),
            "cadence": cad * 2 if cad else None,   # Strava counts one foot; Garmin counts both
            "efforts": {},
            "tags": strava_sync.clean_tags(row[i_tag]) if i_tag is not None and len(row) > i_tag else [],
            "gear": (row[i_gear].strip() if i_gear is not None and len(row) > i_gear else "") or None,
        }
        if read_file and i_file is not None and len(row) > i_file and row[i_file].strip():
            got = read_file(row[i_file].strip())
            if got:
                if not walks:
                    acts[row[i_id]]["efforts"] = efforts.efforts_from_file(got[0], got[1], metres)
                import garmin_sync   # routes for the map, kept as tracks/strava-<id>.json
                garmin_sync.save_track(f"strava-{row[i_id]}", efforts.track_from_file(got[0], got[1]))
                if not walks:
                    print(f"\r  best efforts: {len(acts)} runs", end="", flush=True)
    return acts, bad_dates


def import_walks(path: Path) -> int:
    """Walks and hikes from a Strava export into the Strava cache (for the Walks page). Returns how many."""
    walks, _ = parse_export(_read_csv_text(path), _activity_files(path), walks=True)
    cache = strava_sync.load_cache()
    cache.setdefault("walks", {}).update({str(k): v for k, v in walks.items()})
    strava_sync._save_cache(cache)
    return len(walks)


def _read_shoes(path: Path) -> list[dict]:
    """Rows of shoes.csv from the export zip (empty if there isn't one)."""
    if path.suffix.lower() != ".zip":
        return []
    with zipfile.ZipFile(path) as z:
        name = next((n for n in z.namelist() if n.rsplit("/", 1)[-1] == "shoes.csv"), None)
        return list(csv.DictReader(io.StringIO(z.read(name).decode("utf-8-sig")))) if name else []


def main() -> int:
    if len(sys.argv) != 2:
        print(__doc__)
        return 1
    path = Path(sys.argv[1]).expanduser()
    if not path.exists():
        print(f"Can't find {path}")
        return 1

    print("Reading the export (working out best efforts from each run's file takes ~30 s)…")
    acts, bad = parse_export(_read_csv_text(path), _activity_files(path))
    print()
    cache = strava_sync.load_cache()
    cache["activities"].update({str(k): v for k, v in acts.items()})
    cache.setdefault("walks", {}).update({str(k): v for k, v in parse_export(_read_csv_text(path), _activity_files(path), walks=True)[0].items()})
    cache["source"] = "export"
    cache["export_file"] = path.name
    cache["synced_at"] = datetime.now().isoformat(timespec="seconds")
    strava_sync._save_cache(cache)

    import run_notes
    new_shoes = run_notes.import_strava_shoes(_read_shoes(path))
    if new_shoes:
        print(f"Added {new_shoes} shoes from your Strava gear. Manage them on the dashboard's Runs page.")

    described = sum(1 for a in acts.values() if a["description"])
    print(f"Imported {len(acts)} Strava runs ({described} with descriptions) from {path.name}.")
    if bad:
        print(f"Skipped {len(bad)} runs with an unrecognised date format, e.g. {bad[0]!r}. "
              "Let Claude know so it can add that format.")

    # Show how many line up with Garmin right away.
    import garmin_sync
    g = garmin_sync.load_cache()
    if g:
        n = strava_sync.merge_into(g["runs"], cache)
        extra = strava_sync.strava_only_runs(g["runs"], cache)
        print(f"Matched {n} of {len(g['runs'])} Garmin runs, and added {len(extra)} runs that are only on Strava.")
        print("Reload the dashboard to see them.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
