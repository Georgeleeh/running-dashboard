"""Your own run details and shoes, edited in the dashboard (no Strava needed).

run_notes.json   {run id: {"title", "description", "tags", "shoe"}}; only the fields you've set.
                 A field you set wins over Strava and Garmin. "shoe": "" means "no shoe".
shoes.json       {"shoes": [...], "default": shoe id, "default_since": "YYYY-MM-DD"}

Which shoe a run used: the one you picked for it, else its gear in your Strava export, else the
default shoe (only for runs on or after the day it became the default, so old runs stay as they were).
"""

from __future__ import annotations

import json
import re
from datetime import date

import config

NOTES_FILE = config.SETTINGS_DIR / "run_notes.json"
SHOES_FILE = config.SETTINGS_DIR / "shoes.json"
FIELDS = ("title", "description", "tags", "shoe")
DEFAULT_LIMIT_KM = 700


def _read(path, empty):
    return json.loads(path.read_text()) if path.exists() else empty


def _write(path, data) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(data, indent=1, ensure_ascii=False) + "\n")


def load_notes() -> dict:
    return _read(NOTES_FILE, {})


def load_shoes() -> dict:
    return _read(SHOES_FILE, {"shoes": [], "default": None, "default_since": None})


def slug(name: str) -> str:
    return re.sub(r"[^a-z0-9]+", "-", name.lower()).strip("-") or "shoe"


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


def apply(runs: list[dict]) -> None:
    """Put your edits and each run's shoe onto the runs (in place)."""
    notes, data = load_notes(), load_shoes()
    shoes = data["shoes"]
    ids = {s["id"] for s in shoes}
    default, since = data.get("default"), data.get("default_since") or ""
    for r in runs:
        n = notes.get(str(r.get("id")), {})
        edited = []
        if n.get("title"):
            r["title"] = n["title"]; edited.append("title")
        if "description" in n:
            r["description"] = n["description"]; edited.append("description")
        if "tags" in n:
            r["tags"] = list(n["tags"]); r["tags_source"] = "you"; edited.append("tags")
        if "shoe" in n:
            r["shoe"], r["shoe_source"] = (n["shoe"] if n["shoe"] in ids else None), "you"
            edited.append("shoe")
        elif (sid := _shoe_for_gear(shoes, r.get("strava_gear"))):
            r["shoe"], r["shoe_source"] = sid, "strava"
        elif default in ids and (r.get("start") or "")[:10] >= since:
            r["shoe"], r["shoe_source"] = default, "default"
        else:
            r["shoe"], r["shoe_source"] = None, None
        if edited:
            r["edited"] = edited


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
        data["default"], data["default_since"] = sid, date.today().isoformat()
    _write(SHOES_FILE, data)
    return shoe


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
            data["default"] = None
    if changes.get("default") is True and not shoe.get("retired"):
        data["default"], data["default_since"] = sid, date.today().isoformat()
    _write(SHOES_FILE, data)
    return shoe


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
