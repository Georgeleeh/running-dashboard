"""Your own run details and shoes, edited in the dashboard (no Strava needed).

run_notes.json   {run id: {"title", "description", "tags", "shoe"}}; only the fields you've set.
                 A field you set wins over Strava and Garmin. "shoe": "" means "no shoe".
shoes.json       {"shoes": [...], "default": shoe id, "default_since": "YYYY-MM-DD"}

Which shoe a run used: the one you picked for it, else its gear in your Strava export, else the
default shoe (only for runs on or after the day it became the default, so old runs stay as they were).
"""

from __future__ import annotations

import json
import os
import re
import threading
from datetime import date

import config

NOTES_FILE = config.SETTINGS_DIR / "run_notes.json"
SHOES_FILE = config.SETTINGS_DIR / "shoes.json"
NEW_RUNS_FILE = config.SETTINGS_DIR / "new_runs.json"   # runs a sync found that you haven't looked at yet
FIELDS = ("title", "description", "tags", "shoe")
DEFAULT_LIMIT_KM = 700


def _read(path, empty):
    return json.loads(path.read_text()) if path.exists() else empty


_lock = threading.RLock()     # the app serves requests on several threads


def _locked(fn):
    """Run a read-change-write of the settings files one request at a time."""
    def wrapper(*a, **kw):
        with _lock:
            return fn(*a, **kw)
    wrapper.__name__, wrapper.__doc__ = fn.__name__, fn.__doc__
    return wrapper


def _write(path, data) -> None:
    """Write via a temporary file, so another request never reads a half-written file."""
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(f".{path.name}.{os.getpid()}.{threading.get_ident()}.tmp")
    tmp.write_text(json.dumps(data, indent=1, ensure_ascii=False) + "\n")
    os.replace(tmp, path)


def load_notes() -> dict:
    return _read(NOTES_FILE, {})


def load_shoes() -> dict:
    return _read(SHOES_FILE, {"shoes": [], "default": None, "default_since": None})


def slug(name: str) -> str:
    return re.sub(r"[^a-z0-9]+", "-", name.lower()).strip("-") or "shoe"


@_locked
def save_note(run_id: str, changes: dict) -> dict:
    """Set fields for one run. A value of None removes your edit (back to Strava/Garmin)."""
    notes = load_notes()
    note = notes.get(run_id, {})
    for k, v in changes.items():
        if k not in FIELDS:
            continue
        if v is None:
            note.pop(k, None)
        else:
            note[k] = v
    if note:
        notes[run_id] = note
    else:
        notes.pop(run_id, None)
    _write(NOTES_FILE, notes)
    return note


def _shoe_for_gear(shoes: list[dict], gear: str | None) -> str | None:
    if not gear:
        return None
    g = gear.strip().lower()
    for s in shoes:
        if g in {(s.get("strava_name") or "").lower(), s["name"].lower()}:
            return s["id"]
    return None


def apply(runs: list[dict], with_shoes: bool = True) -> None:
    """Put your edits and each run's shoe onto the runs (in place). Walks (with_shoes=False) take titles and
    descriptions only."""
    notes, data = load_notes(), load_shoes()
    shoes = data["shoes"]
    ids = {s["id"] for s in shoes}
    defaults = _default_history(data)
    for r in runs:
        n = notes.get(str(r.get("id")), {})
        edited = []
        if n.get("title"):
            r["title"] = n["title"]; edited.append("title")
        if "description" in n:
            r["description"] = n["description"]; edited.append("description")
        if not with_shoes:
            if edited:
                r["edited"] = edited
            continue
        if "tags" in n:
            r["tags"] = list(n["tags"]); r["tags_source"] = "you"; edited.append("tags")
        if "shoe" in n:
            r["shoe"], r["shoe_source"] = (n["shoe"] if n["shoe"] in ids else None), "you"
            edited.append("shoe")
        elif (sid := _shoe_for_gear(shoes, r.get("strava_gear"))):
            r["shoe"], r["shoe_source"] = sid, "strava"
        elif (d := _default_on(defaults, (r.get("start") or "")[:10])) in ids:
            r["shoe"], r["shoe_source"] = d, "default"
        else:
            r["shoe"], r["shoe_source"] = None, None
        if edited:
            r["edited"] = edited


def _default_history(data: dict) -> list[dict]:
    """[{"id", "since"}], oldest first: which pair was the default from when."""
    hist = data.get("default_history")
    if hist is None:
        hist = [{"id": data["default"], "since": data.get("default_since") or ""}] if data.get("default") else []
    return sorted(hist, key=lambda h: h["since"])


def _default_on(hist: list[dict], day: str) -> str | None:
    """The default pair on a given day (None before the first default, or after it was retired)."""
    current = None
    for h in hist:
        if h["since"] <= day:
            current = h["id"]
    return current


def _set_default(data: dict, sid: str | None) -> None:
    today = date.today().isoformat()
    hist = [h for h in _default_history(data) if h["since"] != today]   # same-day changes: last one wins
    hist.append({"id": sid, "since": today})
    data["default_history"], data["default"], data["default_since"] = hist, sid, today


def shoe_stats(runs: list[dict]) -> dict:
    """Shoes with distance so far (call after apply)."""
    data = load_shoes()
    out = []
    for s in data["shoes"]:
        mine = [r for r in runs if r.get("shoe") == s["id"]]
        out.append({**s,
                    "km": (s.get("start_km") or 0) + sum(r.get("distance_m") or 0 for r in mine) / 1000,
                    "runs": len(mine),
                    "last": max((r.get("start") or "" for r in mine), default=None),
                    "limit_km": s.get("limit_km") or DEFAULT_LIMIT_KM})
    return {"shoes": out, "default": data.get("default"), "default_since": data.get("default_since")}


@_locked
def add_shoe(name: str, brand: str = "", limit_km: float | None = None, start_km: float = 0,
             strava_name: str | None = None) -> dict:
    data = load_shoes()
    base = slug(f"{brand} {name}" if brand else name)
    sid, k = base, 2
    while any(s["id"] == sid for s in data["shoes"]):
        sid, k = f"{base}-{k}", k + 1
    shoe = {"id": sid, "name": name.strip(), "brand": brand.strip(), "limit_km": limit_km or DEFAULT_LIMIT_KM,
            "start_km": start_km or 0, "retired": False, "added": date.today().isoformat()}
    if strava_name:
        shoe["strava_name"] = strava_name
    data["shoes"].append(shoe)
    if not data.get("default"):          # the first shoe becomes the default
        _set_default(data, sid)
    _write(SHOES_FILE, data)
    return shoe


@_locked
def update_shoe(sid: str, changes: dict) -> dict | None:
    data = load_shoes()
    shoe = next((s for s in data["shoes"] if s["id"] == sid), None)
    if not shoe:
        return None
    for k in ("name", "brand"):
        if isinstance(changes.get(k), str) and changes[k].strip():
            shoe[k] = changes[k].strip()
    for k in ("limit_km", "start_km"):
        if isinstance(changes.get(k), (int, float)) and changes[k] >= 0:
            shoe[k] = float(changes[k])
    if isinstance(changes.get("retired"), bool):
        shoe["retired"] = changes["retired"]
        if shoe["retired"] and data.get("default") == sid:
            _set_default(data, None)
    if changes.get("default") is True and not shoe.get("retired"):
        _set_default(data, sid)
    _write(SHOES_FILE, data)
    return shoe


@_locked
def import_strava_shoes(rows: list[dict]) -> int:
    """Add shoes from a Strava export's shoes.csv (Shoe Name, Shoe Brand, Shoe Model). Returns how many were new."""
    data = load_shoes()
    known = {(s.get("strava_name") or "").lower() for s in data["shoes"]}
    new = 0
    for row in rows:
        name, brand, model = (row.get("Shoe Name") or "").strip(), (row.get("Shoe Brand") or "").strip(), (row.get("Shoe Model") or "").strip()
        full = " ".join(x for x in (brand, model, name) if x)
        if not full or full.lower() in known:
            continue
        shoe = add_shoe(name or model, brand=" ".join(x for x in (brand, model) if x), strava_name=full)
        if "run" in (row.get("Shoe Default Sport Types") or "").lower():
            update_shoe(shoe["id"], {"default": True})     # Strava's default running shoe
        known.add(full.lower())
        new += 1
    return new


# ---------- new runs to review (the "how did it go?" pop-up after a sync) ----------
@_locked
def load_new_runs() -> dict:
    """{"since": "YYYY-MM-DD", "pending": {run id: {"found": iso time, "workout": planned workout or None}}}"""
    data = _read(NEW_RUNS_FILE, None)
    if data is None:     # first time: only runs from today on are "new", so old runs aren't all queued up
        data = {"since": date.today().isoformat(), "pending": {}}
        _write(NEW_RUNS_FILE, data)
    return data


WORKOUT_FIELDS = ("date", "name", "description", "key", "long", "steps", "est_m", "est_s")


def _match_workout(run: dict, same_day: list[dict], taken: set) -> dict | None:
    """The planned workout a run was for: same day, preferring one whose name is in the run's title
    (Garmin names a run after the workout you ran, e.g. "Fareham - Base")."""
    free = [w for w in same_day if id(w) not in taken]
    if not free:
        return None
    title = (run.get("name") or "").lower()
    named = [w for w in free if (w.get("name") or "").lower() in title]
    return (named or free)[0] if named or len(free) == 1 else None


@_locked
def queue_new_runs(old_ids: set, runs: list[dict], plan_history: dict) -> list[str]:
    """After a sync: put runs that weren't there before (and are on or after `since`) in the review queue,
    each with the workout it was planned as. Returns the ids added."""
    data = load_new_runs()
    notes = load_notes()
    new = [r for r in runs if str(r["id"]) not in old_ids and (r.get("start") or "")[:10] >= data["since"]
           and str(r["id"]) not in data["pending"] and str(r["id"]) not in notes]
    taken: set = set()
    added = []
    for r in sorted(new, key=lambda r: r.get("start") or ""):
        w = _match_workout(r, plan_history.get((r.get("start") or "")[:10], []), taken)
        if w:
            taken.add(id(w))
        data["pending"][str(r["id"])] = {"found": date.today().isoformat(),
                                         "workout": {k: w.get(k) for k in WORKOUT_FIELDS} if w else None}
        added.append(str(r["id"]))
    if added:
        _write(NEW_RUNS_FILE, data)
    return added


@_locked
def mark_reviewed(run_id: str) -> None:
    data = load_new_runs()
    if data["pending"].pop(str(run_id), None) is not None:
        _write(NEW_RUNS_FILE, data)


def pending_runs(runs: list[dict]) -> list[dict]:
    """Runs waiting for review, oldest first, with their planned workout."""
    pending = load_new_runs()["pending"]
    have = {str(r["id"]): r for r in runs}
    return [{"id": rid, **pending[rid]} for rid in sorted(pending, key=lambda i: have[i].get("start") or "")
            if rid in have]
