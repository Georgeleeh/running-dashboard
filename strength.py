"""Strength sessions: your Hevy workouts (exercises, sets, reps, weights) joined up with the
Garmin "Strength" activity you record alongside (time, heart rate, effort).

Hevy has no free API, so its data comes from the CSV export (Hevy → Profile → Settings →
Export & Import Data → Export Workouts), imported from the Strength page or with:

    python hevy_import.py ~/Downloads/workout_data.csv

Matching, like Strava runs: a Hevy workout and a Garmin activity are the same session when
their times overlap. Garmin activities come in two kinds:
  - strength_training: what your watch records. Has heart rate.
  - fitness_equipment: the copy Hevy itself posts to Garmin. Same title and times, no heart rate.
A session can have either or both; one with neither Hevy sets nor heart rate still counts.
"""

from __future__ import annotations

import csv
import io
import json
import re
from datetime import datetime, timedelta

import config

HEVY_FILE = config.DATA_DIR / "hevy.json"
DATE_FORMATS = ["%d %b %Y, %H:%M", "%b %d, %Y, %H:%M", "%d %b %Y, %I:%M %p", "%b %d, %Y, %I:%M %p",
                "%Y-%m-%d %H:%M:%S", "%Y-%m-%dT%H:%M:%S", "%Y-%m-%d %H:%M"]

# Muscle group for each exercise, from words in its Hevy name (first match wins).
GROUPS = [
    ("Cardio", r"elliptical|treadmill|bike|cycling|rowing machine|row erg|ski erg|stair ?master|jump rope|walking\b(?! lunge)"),
    ("Calves", r"calf|tibialis"),
    ("Core", r"plank|pallof|crunch|sit ?up|ab |abs|core|dead bug|bird dog|hollow|russian twist|leg raise|wood ?chop|balance"),
    ("Hamstrings & glutes", r"romanian|rdl|deadlift|leg curl|hip thrust|glute|good morning|hamstring|kettlebell swing|band walk|abduct"),
    ("Quads", r"squat|leg press|lunge|step ?up|step ?down|leg extension|split squat|thruster|wall sit|pistol"),
    ("Back", r"row|pulldown|pull ?up|chin ?up|lat |face pull|shrug|back extension"),
    ("Chest", r"bench|chest|push ?up|fly|dip"),
    ("Shoulders", r"shoulder|overhead press|military|lateral raise|front raise|arnold|rear delt"),
    ("Arms", r"curl|tricep|skull|pushdown|hammer"),
]


def muscle_group(name: str) -> str:
    n = name.lower()
    return next((g for g, rx in GROUPS if re.search(rx, n)), "Other")


def _parse_time(s: str) -> datetime | None:
    s = " ".join((s or "").replace(" ", " ").split())
    for fmt in DATE_FORMATS:
        try:
            return datetime.strptime(s, fmt)
        except ValueError:
            continue
    return None


def _num(s) -> float | None:
    try:
        return float(str(s).replace(",", "")) if str(s).strip() else None
    except ValueError:
        return None


def parse_hevy_csv(text: str) -> tuple[list[dict], list[str]]:
    """Hevy's workout_data.csv -> workouts with their exercises and sets. Returns (workouts, bad dates)."""
    rows = list(csv.DictReader(io.StringIO(text)))
    if rows and not {"title", "start_time", "exercise_title"} <= set(rows[0]):
        raise ValueError("That doesn't look like Hevy's workout export (no title / start_time / exercise_title columns).")
    workouts: dict[tuple, dict] = {}
    bad = []
    for r in rows:
        start, end = _parse_time(r.get("start_time")), _parse_time(r.get("end_time"))
        if not start:
            bad.append(r.get("start_time") or "")
            continue
        key = (r["start_time"], r.get("title"))
        w = workouts.get(key)
        if not w:
            w = workouts[key] = {
                "id": "hevy-" + start.strftime("%Y%m%d%H%M"),
                "title": (r.get("title") or "Workout").strip(),
                "description": (r.get("description") or "").strip(),
                "start": start.strftime("%Y-%m-%d %H:%M:%S"),
                "end": (end or start).strftime("%Y-%m-%d %H:%M:%S"),
                "exercises": [],
            }
        name = (r.get("exercise_title") or "Exercise").strip()
        ex = w["exercises"][-1] if w["exercises"] and w["exercises"][-1]["name"] == name else None
        if not ex:
            ex = {"name": name, "group": muscle_group(name), "notes": (r.get("exercise_notes") or "").strip(),
                  "superset": (r.get("superset_id") or "").strip() or None, "sets": []}
            w["exercises"].append(ex)
        st = {"type": (r.get("set_type") or "normal").strip() or "normal"}
        for k, col in (("kg", "weight_kg"), ("reps", "reps"), ("km", "distance_km"), ("s", "duration_seconds"), ("rpe", "rpe")):
            v = _num(r.get(col))
            if v is not None:
                st[k] = v
        ex["sets"].append(st)
    return sorted(workouts.values(), key=lambda w: w["start"]), bad


def load_hevy() -> dict:
    return json.loads(HEVY_FILE.read_text()) if HEVY_FILE.exists() else {"workouts": []}


def save_hevy(workouts: list[dict], source: str) -> dict:
    """Hevy exports your whole history, so an import replaces what was there."""
    data = {"workouts": workouts, "file": source, "imported_at": datetime.now().isoformat(timespec="seconds")}
    HEVY_FILE.parent.mkdir(parents=True, exist_ok=True)
    tmp = HEVY_FILE.with_suffix(".tmp")
    tmp.write_text(json.dumps(data, indent=1))
    tmp.replace(HEVY_FILE)
    return data


def import_text(text: str, source: str) -> dict:
    workouts, bad = parse_hevy_csv(text)
    if not workouts:
        raise ValueError("No workouts found in that file." + (f" Unrecognised dates like {bad[0]!r}." if bad else ""))
    save_hevy(workouts, source)
    return {"workouts": len(workouts), "skipped": len(bad),
            "from": workouts[0]["start"][:10], "to": workouts[-1]["start"][:10]}


# ---------- joining Hevy and Garmin ----------
def _span(start: str, seconds: float) -> tuple[datetime, datetime]:
    s = datetime.fromisoformat(start)
    return s, s + timedelta(seconds=max(seconds or 0, 60))


def _overlap(a: tuple, b: tuple) -> float:
    """How much two (start, end) spans overlap, as a share of the shorter one (0..1)."""
    inter = (min(a[1], b[1]) - max(a[0], b[0])).total_seconds()
    shorter = min((a[1] - a[0]).total_seconds(), (b[1] - b[0]).total_seconds()) or 1
    return max(0.0, inter / shorter)


def _pair(hevy: list[dict], garmin: list[dict]) -> dict[str, dict]:
    """Best Garmin activity for each Hevy workout (each used once): overlapping times, or starting within 20 min."""
    cands = []
    for w in hevy:
        ws = (datetime.fromisoformat(w["start"]), datetime.fromisoformat(w["end"]))
        for g in garmin:
            gs = _span(g["start"], g["duration_s"])
            ov = _overlap(ws, gs)
            gap = abs((ws[0] - gs[0]).total_seconds())
            if ov >= 0.3 or gap <= 20 * 60:
                cands.append((ov - gap / 86400, w["id"], g))
    out, used = {}, set()
    for _, wid, g in sorted(cands, key=lambda c: -c[0]):
        if wid not in out and g["id"] not in used:
            out[wid] = g
            used.add(g["id"])
    return out


def _garmin_fields(g: dict) -> dict:
    return {k: g.get(k) for k in ("avg_hr", "max_hr", "calories", "te_aerobic", "te_anaerobic", "zones_s", "intensity_min")}


def _totals(exercises: list[dict]) -> dict:
    sets = [st for ex in exercises if ex["group"] != "Cardio" for st in ex["sets"] if st.get("type") != "warmup"]
    return {"sets": len(sets), "reps": int(sum(st.get("reps") or 0 for st in sets)),
            "volume_kg": round(sum((st.get("kg") or 0) * (st.get("reps") or 0) for st in sets), 1)}


def build_sessions(garmin: list[dict], hevy: list[dict]) -> list[dict]:
    """One entry per gym session, oldest first."""
    watch = [g for g in garmin if g.get("type") != "fitness_equipment"]
    echo = [g for g in garmin if g.get("type") == "fitness_equipment"]
    by_watch, by_echo = _pair(hevy, watch), _pair(hevy, echo)
    sessions, matched = [], set()
    for w in hevy:
        g, e = by_watch.get(w["id"]), by_echo.get(w["id"])
        matched |= {x["id"] for x in (g, e) if x}
        start, end = datetime.fromisoformat(w["start"]), datetime.fromisoformat(w["end"])
        sessions.append({
            "id": w["id"], "title": w["title"], "description": w["description"], "start": w["start"],
            "duration_s": (end - start).total_seconds() or (g or {}).get("duration_s") or 0,
            "hevy": True, "source": w.get("source", "hevy"), "routine_id": w.get("routine_id"), "garmin_id": g and g["id"], "hevy_garmin_id": e and e["id"],
            **(_garmin_fields(g) if g else {}),
            "exercises": w["exercises"], **_totals(w["exercises"]),
        })
    for g in garmin:
        if g["id"] in matched:
            continue
        posted_by_hevy = g.get("type") == "fitness_equipment"
        sessions.append({
            "id": f"garmin-{g['id']}", "title": g["name"], "description": "", "start": g["start"],
            "duration_s": g["duration_s"], "hevy": False,
            "garmin_id": None if posted_by_hevy else g["id"], "hevy_garmin_id": g["id"] if posted_by_hevy else None,
            **_garmin_fields(g), "exercises": [], "sets": 0, "reps": 0, "volume_kg": 0,   # the watch's own set count is a guess
        })
    return sorted(sessions, key=lambda s: s["start"])


def payload(garmin: list[dict]) -> dict:
    """Your gym sessions: Hevy's and the ones logged in Run Log (gym.py), each with its watch activity if there is
    one. A Hevy workout that overlaps one logged here is the same session twice, so only the Run Log one is kept."""
    import gym
    h = load_hevy()
    logged = gym.workouts()
    spans = [(datetime.fromisoformat(w["start"]), datetime.fromisoformat(w["end"])) for w in logged]
    hevy = [w for w in h.get("workouts", [])
            if not any(_overlap((datetime.fromisoformat(w["start"]), datetime.fromisoformat(w["end"])), s) >= 0.5 for s in spans)]
    sessions = build_sessions(garmin or [], sorted(hevy + logged, key=lambda w: w["start"]))
    return {"sessions": sessions,
            "hevy": {"imported_at": h.get("imported_at"), "file": h.get("file"), "workouts": len(h.get("workouts", [])),
                     "matched": sum(1 for s in sessions if s["hevy"] and s["garmin_id"])}}


# ---------- demo ----------
_DEMO_DAYS = {
    "Upper": [("Bench Press (Barbell)", 50, 8), ("Seated Cable Row - Bar Grip", 45, 10),
              ("Shoulder Press (Dumbbell)", 16, 10), ("Bicep Curl (Dumbbell)", 12, 12), ("Plank", 0, 0)],
    "Legs": [("Squat (Barbell)", 60, 6), ("Romanian Deadlift (Barbell)", 55, 8), ("Walking Lunge (Dumbbell)", 14, 10),
             ("Standing Calf Raise (Dumbbell)", 20, 12), ("Hanging Leg Raise", 0, 10)],
}


def demo_payload(weeks: int = 14, seed: int = 11) -> dict:
    """Two gym sessions a week for the demo, getting slowly stronger; most with watch heart rate."""
    import random
    from datetime import date, timedelta
    rng = random.Random(seed)
    today = date.today()
    monday = today - timedelta(days=today.weekday())
    workouts, garmin = [], []
    for w in range(weeks, -1, -1):
        for dow, kind in ((1, "Legs"), (4, "Upper")):
            d = monday - timedelta(weeks=w) + timedelta(days=dow)
            if d > today or rng.random() < 0.12:
                continue
            grow = 1 + 0.18 * (weeks - w) / weeks
            start = datetime.combine(d, datetime.min.time()).replace(hour=rng.choice([7, 12, 18]), minute=rng.randint(0, 50))
            mins = rng.randint(40, 65)
            exercises = []
            for name, kg, reps in _DEMO_DAYS[kind]:
                sets = []
                for _ in range(3):
                    if name == "Plank":
                        sets.append({"type": "normal", "s": float(rng.choice([45, 60, 75]))})
                    else:
                        sets.append({"type": "normal", **({"kg": round(kg * grow / 2.5) * 2.5} if kg else {}),
                                     "reps": float(max(1, reps + rng.randint(-2, 1)))})
                exercises.append({"name": name, "group": muscle_group(name), "notes": "", "superset": None, "sets": sets})
            hid = "hevy-" + start.strftime("%Y%m%d%H%M")
            workouts.append({"id": hid, "title": f"{kind} day", "description": "", "exercises": exercises,
                             "start": start.strftime("%Y-%m-%d %H:%M:%S"),
                             "end": (start + timedelta(minutes=mins)).strftime("%Y-%m-%d %H:%M:%S")})
            if rng.random() < 0.75:
                hr = rng.randint(98, 120)
                z = [rng.randint(900, 1500), rng.randint(500, 900), rng.randint(60, 300), rng.randint(0, 60), 0]
                garmin.append({"id": 9_000_000 + len(garmin), "name": "Strength", "type": "strength_training",
                               "start": (start - timedelta(minutes=1)).strftime("%Y-%m-%d %H:%M:%S"),
                               "duration_s": mins * 60 + 90, "avg_hr": hr, "max_hr": hr + rng.randint(25, 45),
                               "calories": mins * 5, "te_aerobic": round(rng.uniform(0.5, 1.8), 1),
                               "te_anaerobic": round(rng.uniform(0, 1.2), 1), "zones_s": z})
    sessions = build_sessions(garmin, workouts)
    return {"sessions": sessions, "hevy": {"imported_at": datetime.now().isoformat(timespec="seconds"), "file": "sample data",
                                           "workouts": len(workouts), "matched": sum(1 for s in sessions if s["hevy"] and s["garmin_id"])}}
