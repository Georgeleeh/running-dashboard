"""Gym workouts recorded in Run Log itself, the way Hevy does it: routines you follow, and the workouts you log
from them (or from scratch), set by set.

Kept in data/gym.json:
  routines          [{id, name, notes, exercises: [{name, group, kind, rest_s, notes, superset, sets: [...]}]}]
  workouts          [{id, title, description, start, end, routine_id, exercises: [...]}]   (same shape as Hevy's)
  custom_exercises  [{name, group, kind}]

A set is {type: normal | warmup | drop | failure, kg, reps, s, km, rpe}; in a routine those are the targets.
An exercise's kind says what you log for it: weight (kg × reps), reps (bodyweight), time (a hold) or cardio
(distance and time).

The first time it's read, your four main Hevy routines are made from the last session of each (their titles).
Logged workouts join your Hevy ones on the Strength page (strength.payload), matched to your watch the same way.
"""

from __future__ import annotations

import json
import re
import threading
import uuid
from datetime import datetime

import config
import strength

GYM_FILE = config.DATA_DIR / "gym.json"
SEED_TITLES = ("More Double Leg", "Gap Filling & Upper", "More Single Leg", "Mostly Upper")
SET_TYPES = {"normal", "warmup", "drop", "failure"}
KINDS = {"weight", "reps", "time", "cardio"}
GROUPS = [g for g, _ in strength.GROUPS] + ["Other"]
_lock = threading.Lock()

# A starting library, named the way Hevy names them so your history lines up. Anything you've logged before
# (in Hevy or here) and anything you add yourself joins it.
LIBRARY = """
Bench Press (Barbell); Bench Press (Dumbbell); Incline Bench Press (Barbell); Incline Bench Press (Dumbbell);
Decline Bench Press (Barbell); Chest Press (Machine); Chest Fly (Dumbbell); Cable Fly Crossovers; Butterfly (Pec Deck);
Push Up; Dip; Chest Dip;
Deadlift (Barbell); Romanian Deadlift (Barbell); Romanian Deadlift (Dumbbell); Single Leg Romanian Deadlift (Dumbbell);
Bent Over Row (Barbell); Bent Over Row (Dumbbell); Dumbbell Row; Seated Cable Row - Bar Grip; Seated Cable Row - V Grip;
Lat Pulldown (Cable); Lat Pulldown - Close Grip (Cable); Pull Up; Chin Up; Assisted Pull Up; T Bar Row; Face Pull;
Shrug (Dumbbell); Shrug (Barbell); Back Extension (Hyperextension); Back Extension (Machine);
Overhead Press (Barbell); Shoulder Press (Dumbbell); Shoulder Press (Machine); Arnold Press (Dumbbell);
Lateral Raise (Dumbbell); Lateral Raise (Cable); Front Raise (Dumbbell); Rear Delt Reverse Fly (Dumbbell);
Rear Delt Reverse Fly (Machine);
Bicep Curl (Dumbbell); Bicep Curl (Barbell); Bicep Curl (Cable); Hammer Curl (Dumbbell); Preacher Curl (Barbell);
Triceps Pushdown; Triceps Rope Pushdown; Overhead Triceps Extension (Cable); Skullcrusher (Barbell);
Triceps Extension (Dumbbell);
Squat (Barbell); Front Squat (Barbell); Goblet Squat; Hack Squat (Machine); Leg Press (Machine); Bulgarian Split Squat;
Split Squat (Dumbbell); Lunge (Dumbbell); Walking Lunge (Dumbbell); Reverse Lunge (Dumbbell); Step Up (Dumbbell);
Step Downs (Dumbbell); Leg Extension (Machine); Wall Sit; Pistol Squat; Thruster (Kettlebell);
Lying Leg Curl (Machine); Seated Leg Curl (Machine); Hip Thrust (Barbell); Hip Thrust (Dumbbell); Hip Thrust (Machine);
Glute Bridge; Kettlebell Swing; Good Morning (Barbell); Hip Abduction (Machine); Hip Adduction (Machine);
Lateral Band Walks; Nordic Hamstring Curl;
Standing Calf Raise (Dumbbell); Standing Calf Raise (Machine); Seated Calf Raise; Single Leg Standing Calf Raise;
Seated Tibialis Raises;
Plank; Side Plank; Dead Bug; Bird Dog; Hanging Leg Raise; Lying Leg Raise; Crunch; Cable Crunch; Russian Twist;
Pallof Press; Ab Wheel; Hollow Body Hold; Dead Hang; Farmers Walk;
Elliptical Trainer; Treadmill; Cycling; Rowing Machine; Stair Machine; Jump Rope
"""
_BODYWEIGHT = re.compile(r"push ?up|pull ?up|chin ?up|\bdip\b|crunch|sit ?up|leg raise|dead bug|bird dog|pistol|"
                         r"glute bridge|nordic|band walk|ab wheel|burpee|tibialis", re.I)
_HOLD = re.compile(r"plank|wall sit|hold|dead hang|farmers walk", re.I)


def guess_kind(name: str) -> str:
    if strength.muscle_group(name) == "Cardio":
        return "cardio"
    if _HOLD.search(name):
        return "time"
    return fix_kind(name, "reps" if _BODYWEIGHT.search(name) else "weight")


# equipment in the name means there's a weight to log, even when Hevy has a set at 0 kg (an empty machine or a
# warm-up), which would otherwise make it look like a bodyweight move
_EQUIPMENT = re.compile(r"\((machine|barbell|dumbbell|cable|kettlebell|smith machine|ez bar|trap bar|plate|weighted)\)|"
                        r"\bmachine\b|\bcable\b|\bweighted\b", re.I)


def fix_kind(name: str, kind: str | None) -> str | None:
    return "weight" if kind == "reps" and _EQUIPMENT.search(name or "") else kind


def _kind_from_sets(sets: list[dict]) -> str | None:
    """What you actually logged for it: weight if any set had weight, and so on."""
    if any(s.get("km") for s in sets):
        return "cardio"
    if any(s.get("kg") for s in sets):
        return "weight"
    if any(s.get("reps") for s in sets):
        return "reps"
    if any(s.get("s") for s in sets):
        return "time"
    return None


# ---------- reading and writing ----------
def _read() -> dict:
    data = json.loads(GYM_FILE.read_text()) if GYM_FILE.exists() else {}
    for k in ("routines", "workouts", "custom_exercises"):
        data.setdefault(k, [])
    return data


def _write(data: dict) -> None:
    GYM_FILE.parent.mkdir(parents=True, exist_ok=True)
    tmp = GYM_FILE.with_suffix(".tmp")
    tmp.write_text(json.dumps(data, indent=1))
    tmp.replace(GYM_FILE)


def load() -> dict:
    """Your routines, workouts and own exercises; the first time, with routines made from your Hevy sessions."""
    with _lock:
        data = _read()
        if not data.get("seeded"):
            data["routines"] += _seed_routines()
            data["seeded"] = True
            _write(data)
        return data


def _seed_routines() -> list[dict]:
    hevy = strength.load_hevy().get("workouts", [])
    out = []
    for title in SEED_TITLES:
        last = [w for w in hevy if w.get("title") == title]
        if not last:
            continue
        w = last[-1]
        out.append(clean_routine({"name": title, "notes": w.get("description") or "", "exercises": [
            {**e, "rest_s": 0 if strength.muscle_group(e["name"]) == "Cardio" else 90} for e in w["exercises"]]}))
    return out


# ---------- tidying what the app sends ----------
def _num(v, hi: float) -> float | None:
    return float(v) if isinstance(v, (int, float)) and not isinstance(v, bool) and 0 <= v <= hi else None


def _text(v, n: int) -> str:
    return v.strip()[:n] if isinstance(v, str) else ""


def clean_set(s: dict) -> dict:
    out = {"type": s.get("type") if s.get("type") in SET_TYPES else "normal"}
    for k, hi in (("kg", 1000), ("reps", 1000), ("s", 86400), ("km", 500), ("rpe", 10)):
        v = _num(s.get(k), hi)
        if v is not None:
            out[k] = v
    return out


def clean_exercise(e: dict) -> dict | None:
    name = _text(e.get("name"), 100)
    if not name:
        return None
    sets = [clean_set(s) for s in (e.get("sets") or [])[:50] if isinstance(s, dict)]
    return {"name": name, "group": e.get("group") if e.get("group") in GROUPS else strength.muscle_group(name),
            "kind": fix_kind(name, e.get("kind") if e.get("kind") in KINDS else (_kind_from_sets(sets) or guess_kind(name))),
            "rest_s": int(_num(e.get("rest_s"), 900) or 0), "notes": _text(e.get("notes"), 500),
            "superset": e.get("superset") if isinstance(e.get("superset"), (int, str)) else None, "sets": sets}


def _exercises(lst) -> list[dict]:
    return [x for x in (clean_exercise(e) for e in (lst or [])[:60] if isinstance(e, dict)) if x]


def clean_routine(r: dict) -> dict:
    rid = r.get("id") if isinstance(r.get("id"), str) and re.fullmatch(r"r-[\w-]{4,40}", r.get("id") or "") else None
    return {"id": rid or f"r-{uuid.uuid4().hex[:10]}", "name": _text(r.get("name"), 100) or "Routine",
            "notes": _text(r.get("notes"), 1000), "exercises": _exercises(r.get("exercises")),
            "updated_at": datetime.now().isoformat(timespec="seconds")}


def _when(v) -> str | None:
    try:
        return datetime.fromisoformat(str(v)).strftime("%Y-%m-%d %H:%M:%S")
    except ValueError:
        return None


def clean_workout(w: dict) -> dict:
    start, end = _when(w.get("start")), _when(w.get("end"))
    if not start:
        raise ValueError("a workout needs a start time")
    if not end or end < start:
        end = start
    wid = w.get("id") if re.fullmatch(r"gym-[\w-]{4,40}", str(w.get("id") or "")) else None
    exercises = [e for e in _exercises(w.get("exercises")) if e["sets"]]   # only what you did
    return {"id": wid or "gym-" + datetime.fromisoformat(start).strftime("%Y%m%d%H%M%S"),
            "title": _text(w.get("title"), 100) or "Workout", "description": _text(w.get("description"), 2000),
            "start": start, "end": end, "routine_id": w.get("routine_id") if isinstance(w.get("routine_id"), str) else None,
            "exercises": exercises, "source": "app"}


# ---------- changes ----------
def _upsert(lst: list[dict], item: dict) -> None:
    i = next((i for i, x in enumerate(lst) if x["id"] == item["id"]), None)
    if i is None:
        lst.append(item)
    else:
        lst[i] = item


def apply(op: str, body: dict) -> dict:
    """One change from the app: save-routine, delete-routine, save-workout, delete-workout, save-exercise, set-dumbbells."""
    with _lock:
        data = _read()
        out: dict = {}
        if op == "save-routine":
            r = clean_routine(body)
            _upsert(data["routines"], r)
            out = {"routine": r}
        elif op == "delete-routine":
            data["routines"] = [r for r in data["routines"] if r["id"] != body.get("id")]
        elif op == "save-workout":
            w = clean_workout(body)
            if not w["exercises"]:
                raise ValueError("there's nothing logged in that workout")
            _upsert(data["workouts"], w)
            data["workouts"].sort(key=lambda x: x["start"])
            out = {"workout": w}
        elif op == "delete-workout":
            data["workouts"] = [w for w in data["workouts"] if w["id"] != body.get("id")]
        elif op == "set-dumbbells":                   # a dumbbell move done with one dumbbell or two (for the weight to add)
            name, n = _text(body.get("name"), 100), body.get("n")
            if not name or n not in (1, 2):
                raise ValueError("say one dumbbell or two")
            data.setdefault("dumbbells", {})[name.lower()] = n
            out = {"dumbbells": data["dumbbells"]}
        elif op == "save-exercise":
            name = _text(body.get("name"), 100)
            if not name:
                raise ValueError("give the exercise a name")
            e = {"name": name, "group": body.get("group") if body.get("group") in GROUPS else strength.muscle_group(name),
                 "kind": body.get("kind") if body.get("kind") in KINDS else guess_kind(name)}
            data["custom_exercises"] = [x for x in data["custom_exercises"] if x["name"].lower() != name.lower()] + [e]
            out = {"exercise": e}
        else:
            raise ValueError(f"unknown change {op!r}")
        _write(data)
        return out


# ---------- what the app reads ----------
def library(data: dict) -> list[dict]:
    """Every exercise you can pick: the starting list, everything you've logged or planned, and your own."""
    seen: dict[str, dict] = {}
    for name in (n.strip() for n in re.split(r"[;\n]", LIBRARY)):
        if name:
            seen[name.lower()] = {"name": name, "group": strength.muscle_group(name), "kind": guess_kind(name)}
    logged = [e for w in strength.load_hevy().get("workouts", []) + data["workouts"] for e in w["exercises"]]
    for e in logged + [e for r in data["routines"] for e in r["exercises"]]:
        k = fix_kind(e["name"], _kind_from_sets(e.get("sets") or []) or e.get("kind") or guess_kind(e["name"]))
        seen[e["name"].lower()] = {"name": e["name"], "group": e.get("group") or strength.muscle_group(e["name"]), "kind": k}
    for e in data["custom_exercises"]:
        seen[e["name"].lower()] = {**e, "custom": True}
    return sorted(seen.values(), key=lambda e: e["name"].lower())


def payload() -> dict:
    data = load()
    for r in data["routines"]:              # routines saved before an exercise's kind was put right
        for e in r["exercises"]:
            e["kind"] = fix_kind(e["name"], e.get("kind"))
    return {"routines": data["routines"], "exercises": library(data), "groups": GROUPS, "dumbbells": data.get("dumbbells", {})}


def workouts() -> list[dict]:
    """Workouts logged here, for the Strength page."""
    return load()["workouts"]
