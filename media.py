"""Photos and videos on runs and gym sessions, like Strava's.

Files live in DATA_DIR/media (git-ignored with the rest of data/): each photo is kept as a phone-sized copy
(<id>.jpg, 1600 px on its long side) and a thumbnail (<id>-t.jpg, 480 px), with the rotation from the camera
applied, so the app never downloads a full-size original. Videos are kept as they are (<id>.mp4 or .mov).

DATA_DIR/media.json says which belong where:
  items          {"run:<run id>" | "gym:<session id>" | "walk:<walk id>": [{id, kind, w, h, src, added}]}
  strava_import  how the last import from a Strava export went

An item's id comes from its contents, so importing the same Strava export twice adds nothing new.
"""

from __future__ import annotations

import csv
import hashlib
import io
import json
import os
import re
import tempfile
import threading
import zipfile
from datetime import datetime, timezone
from pathlib import Path

from PIL import Image, ImageOps, UnidentifiedImageError

import config

MEDIA_DIR = config.DATA_DIR / "media"
INDEX_FILE = config.DATA_DIR / "media.json"
KEY_RX = re.compile(r"^(run|gym|walk):[\w.-]{1,80}$")
BIG, THUMB = 1600, 480
VIDEO_EXT = {".mp4": "video/mp4", ".mov": "video/quicktime", ".m4v": "video/mp4"}
MAX_PHOTO = 40 * 1024 * 1024
MAX_VIDEO = 300 * 1024 * 1024

_lock = threading.Lock()
_import = {"state": "idle"}            # the Strava import running in the background, for the page to follow


def _read() -> dict:
    try:
        data = json.loads(INDEX_FILE.read_text())
    except (OSError, ValueError):
        data = {}
    data.setdefault("items", {})
    return data


def _write(data: dict) -> None:
    INDEX_FILE.parent.mkdir(parents=True, exist_ok=True)
    tmp = INDEX_FILE.with_suffix(".tmp")
    tmp.write_text(json.dumps(data, indent=1))
    os.replace(tmp, INDEX_FILE)


def payload() -> dict:
    data = _read()
    return {"items": data["items"], "strava_import": data.get("strava_import"), "importing": dict(_import)}


def _id_for(raw: bytes) -> str:
    return hashlib.sha1(raw).hexdigest()[:16]


def _store(raw: bytes, name: str, src: str) -> dict:
    """Save one photo or video and return its index entry. Raises ValueError for anything else."""
    MEDIA_DIR.mkdir(parents=True, exist_ok=True)
    ext = Path(name or "").suffix.lower()
    mid = _id_for(raw)
    added = datetime.now(timezone.utc).isoformat(timespec="seconds")
    if ext in VIDEO_EXT:
        if len(raw) > MAX_VIDEO:
            raise ValueError(f"{name} is too big (videos up to {MAX_VIDEO // 2**20} MB)")
        out = MEDIA_DIR / f"{mid}{ext}"
        if not out.exists():
            out.write_bytes(raw)
        return {"id": mid, "kind": "video", "file": out.name, "src": src, "added": added}
    if len(raw) > MAX_PHOTO:
        raise ValueError(f"{name} is too big (photos up to {MAX_PHOTO // 2**20} MB)")
    try:
        img = Image.open(io.BytesIO(raw))
        info = _taken(img)
        img = ImageOps.exif_transpose(img)            # the way the camera was held
    except (UnidentifiedImageError, OSError) as e:
        raise ValueError(f"{name or 'That file'} isn't a photo this can read (JPEG, PNG, WebP or GIF)") from e
    if img.mode not in ("RGB", "L"):
        img = img.convert("RGB")
    big = img.copy(); big.thumbnail((BIG, BIG), Image.LANCZOS)
    small = img.copy(); small.thumbnail((THUMB, THUMB), Image.LANCZOS)
    big.save(MEDIA_DIR / f"{mid}.jpg", "JPEG", quality=82, optimize=True, progressive=True)
    small.save(MEDIA_DIR / f"{mid}-t.jpg", "JPEG", quality=78, optimize=True)
    return {"id": mid, "kind": "photo", "file": f"{mid}.jpg", "thumb": f"{mid}-t.jpg", "w": big.width, "h": big.height,
            "src": src, "added": added, **info}


def _taken(img) -> dict:
    """When (camera time, local) and where a photo was taken, if it says: {"taken": iso, "gps": [lat, lon]}.
    Used to pin it on the route. Phones keep the time; most leave the place out when sharing a photo."""
    out = {}
    try:
        ex = img.getexif()
        when = ex.get_ifd(0x8769).get(36867) or ex.get(306)            # DateTimeOriginal, else DateTime
        if when:
            out["taken"] = datetime.strptime(str(when).strip()[:19], "%Y:%m:%d %H:%M:%S").isoformat()
        gps = ex.get_ifd(0x8825)
        if gps.get(2) and gps.get(4):
            dms = lambda v: float(v[0]) + float(v[1]) / 60 + float(v[2]) / 3600
            lat = dms(gps[2]) * (-1 if str(gps.get(1)).upper().startswith("S") else 1)
            lon = dms(gps[4]) * (-1 if str(gps.get(3)).upper().startswith("W") else 1)
            if lat or lon:
                out["gps"] = [round(lat, 6), round(lon, 6)]
    except Exception:
        pass
    return out


def _attach(data: dict, key: str, entry: dict) -> bool:
    items = data["items"].setdefault(key, [])
    if any(x["id"] == entry["id"] for x in items):
        return False
    items.append(entry)
    return True


def add(key: str, files: list[tuple[str, bytes]]) -> dict:
    """Photos or videos uploaded from the app, onto one run or session."""
    if not KEY_RX.match(key or ""):
        raise ValueError("that isn't a run or gym session")
    if not files:
        raise ValueError("choose a photo or video")
    entries, errors = [], []
    for name, raw in files:
        try:
            entries.append(_store(raw, name, "phone"))
        except ValueError as e:
            errors.append(str(e))
    with _lock:
        data = _read()
        for e in entries:
            _attach(data, key, e)
        _write(data)
    if not entries:
        raise ValueError("; ".join(errors))
    return {**payload(), "errors": errors}


def remove(key: str, mid: str) -> dict:
    with _lock:
        data = _read()
        items = data["items"].get(key, [])
        gone = next((x for x in items if x["id"] == mid), None)
        if not gone:
            raise ValueError("that photo has already gone")
        items.remove(gone)
        if not items:
            data["items"].pop(key, None)
        still = any(x["id"] == mid for xs in data["items"].values() for x in xs)
        _write(data)
    if not still:                                   # nothing else shows it, so the files can go
        for f in (gone.get("file"), gone.get("thumb")):
            if f:
                (MEDIA_DIR / f).unlink(missing_ok=True)
    return payload()


def follow_ids(kind: str, items: list[dict]) -> None:
    """A run or walk that was only on Strava ("strava-<id>") gets its Garmin twin's id once Garmin has it: its photos
    move with it."""
    moves = {f"{kind}:strava-{x['strava_id']}": f"{kind}:{x['id']}" for x in items
             if x.get("strava_id") and not str(x["id"]).startswith("strava-")}
    data = _read()
    if not any(k in data["items"] for k in moves):
        return
    with _lock:
        data = _read()
        for old, new in moves.items():
            for e in data["items"].pop(old, []):
                _attach(data, new, e)
        _write(data)


def set_pin(key: str, mid: str, pin) -> dict:
    """Put a photo at a spot on its route ([lat, lon]), or take it off the map (None)."""
    if pin is not None:
        try:
            lat, lon = float(pin[0]), float(pin[1])
        except (TypeError, ValueError, IndexError, KeyError):
            raise ValueError("that isn't a place on the map")
        if not (-90 <= lat <= 90 and -180 <= lon <= 180):
            raise ValueError("that isn't a place on the map")
    with _lock:
        data = _read()
        e = next((x for x in data["items"].get(key, []) if x["id"] == mid), None)
        if not e:
            raise ValueError("that photo has gone")
        if pin is None:
            e.pop("pin", None)
        else:
            e["pin"] = [round(lat, 6), round(lon, 6)]
        e["pin_tried"] = True                       # yours now: don't place it again
        _write(data)
    return payload()


def auto_pin(key: str, place) -> None:
    """Pin photos that say when or where they were taken. place(entry) gives [lat, lon] or None."""
    todo = [e for e in _read()["items"].get(key, []) if "pin" not in e and not e.get("pin_tried") and (e.get("taken") or e.get("gps"))]
    if not todo:
        return
    pins = {}
    for e in todo:
        try:
            pins[e["id"]] = place(e)
        except Exception:
            pins[e["id"]] = None
    with _lock:
        data = _read()
        for e in data["items"].get(key, []):
            if e["id"] in pins:
                e["pin_tried"] = True
                if pins[e["id"]]:
                    e["pin"] = pins[e["id"]]
        _write(data)


def move_first(key: str, mid: str) -> dict:
    """Make one photo the first, the one shown on the card."""
    with _lock:
        data = _read()
        items = data["items"].get(key, [])
        x = next((x for x in items if x["id"] == mid), None)
        if not x:
            raise ValueError("that photo has gone")
        items.remove(x); items.insert(0, x)
        _write(data)
    return payload()


# ---------- photos from a Strava export ----------
def _strava_time(s: str) -> datetime | None:
    """activities.csv dates, e.g. "Apr 12, 2026, 7:58:15 AM", are UTC; this gives local time, as runs are kept."""
    for fmt in ("%b %d, %Y, %I:%M:%S %p", "%d %b %Y, %H:%M:%S", "%Y-%m-%d %H:%M:%S"):
        try:
            return datetime.strptime(s.strip(), fmt).replace(tzinfo=timezone.utc).astimezone().replace(tzinfo=None)
        except ValueError:
            continue
    return None


def _match(row: dict, runs: list[dict], sessions: list[dict], walks: list[dict] = ()) -> str | None:
    sid = (row.get("Activity ID") or "").strip()
    for kind, pool in (("run", runs), ("walk", walks)):
        x = next((r for r in pool if str(r.get("strava_id") or "") == sid), None)
        if x:
            return f"{kind}:{x['id']}"
    kind = (row.get("Activity Type") or "").lower()
    when = _strava_time(row.get("Activity Date") or "")
    if not when:
        return None
    def gap(x):
        try:
            return abs((datetime.strptime(x["start"][:19], "%Y-%m-%d %H:%M:%S") - when).total_seconds())
        except (KeyError, TypeError, ValueError):
            return 1e9
    pool, prefix = ((sessions, "gym") if any(k in kind for k in ("weight", "workout", "strength", "crossfit"))
                    else (runs, "run") if "run" in kind else (list(walks), "walk") if kind in ("walk", "hike") else ([], ""))
    best = min(pool, key=gap, default=None)
    if best and gap(best) <= 60 * 60:                # same activity if it started within the hour
        return f"{prefix}:{best['id']}"
    return None


def import_strava(zip_path: Path, lists, name: str, prepare=None) -> None:
    """Every photo and video in a Strava export, onto the run, walk or gym session it belongs to. Runs in a thread.
    prepare(zip_path) runs first (it brings in the export's walks); lists() then gives (runs, sessions, walks)."""
    _import.clear(); _import.update(state="running", done=0, total=0, added=0)
    try:
        if prepare:
            prepare(zip_path)
        runs, sessions, walks = lists()
        with zipfile.ZipFile(zip_path) as z:
            csv_name = next((n for n in z.namelist() if n.rsplit("/", 1)[-1] == "activities.csv"), None)
            if not csv_name:
                raise ValueError("No activities.csv in that zip. Is it a Strava export?")
            prefix = csv_name[: -len("activities.csv")]
            rows = list(csv.DictReader(io.TextIOWrapper(z.open(csv_name), "utf-8-sig")))
            jobs, unmatched = [], {}
            for row in rows:
                files = [f.strip() for f in (row.get("Media") or "").split("|") if f.strip()]
                if not files:
                    continue
                key = _match(row, runs, sessions, walks)
                if not key:
                    t = row.get("Activity Type") or "Other"
                    unmatched[t] = unmatched.get(t, 0) + len(files)
                    continue
                jobs += [(key, f) for f in files]
            names = set(z.namelist())
            _import["total"] = len(jobs)
            matched_to = set()
            for key, f in jobs:
                path = prefix + f if prefix + f in names else f
                try:
                    raw = z.read(path)
                    entry = _store(raw, f, "strava")
                    with _lock:
                        data = _read()
                        if _attach(data, key, entry):
                            _import["added"] += 1
                        _write(data)
                    matched_to.add(key)
                except (KeyError, ValueError):
                    unmatched["Unreadable"] = unmatched.get("Unreadable", 0) + 1
                _import["done"] += 1
        summary = {"file": name, "at": datetime.now(timezone.utc).isoformat(timespec="seconds"), "files": len(jobs),
                   "added": _import["added"], "activities": len(matched_to), "unmatched": unmatched}
        with _lock:
            data = _read(); data["strava_import"] = summary; _write(data)
        _import.update(state="done", summary=summary)
    except (OSError, ValueError, zipfile.BadZipFile) as e:
        _import.update(state="error", error=str(e) if isinstance(e, ValueError) else "That isn't a zip file this can open.")
    finally:
        zip_path.unlink(missing_ok=True)


def start_strava_import(stream, name: str, lists, prepare=None) -> dict:
    if _import.get("state") == "running":
        raise ValueError("An import is already running")
    config.DATA_DIR.mkdir(parents=True, exist_ok=True)
    fd, tmp = tempfile.mkstemp(suffix=".zip", dir=config.DATA_DIR)
    with os.fdopen(fd, "wb") as out:              # written to disk as it arrives: exports can be hundreds of MB
        while chunk := stream.read(1 << 20):
            out.write(chunk)
    if not zipfile.is_zipfile(tmp):
        Path(tmp).unlink(missing_ok=True)
        raise ValueError("That isn't a zip file. Upload the export_….zip Strava emails you, as it came.")
    _import.clear(); _import.update(state="running", done=0, total=0, added=0)
    threading.Thread(target=import_strava, args=(Path(tmp), lists, name, prepare), daemon=True).start()
    return payload()
