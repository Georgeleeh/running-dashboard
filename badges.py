"""Your badges: patches on a bag for places you've walked, and medals on a wall for places you've run.

Which places earn one is worked out on the page from Places (places.py). Only what you decided is kept here, in
DATA_DIR/badges.json: where each badge goes, or that you said no to it. It can't be worked out again, so it's never cleared,
even when a place drops out of Places for a while.

A badge's key is "walk" or "run", what sort of place it is, its name and its country: "walk|nature|big hill|scotland".
What's kept for it is one of
    {"x": 41.5, "y": 60, "r": -6}      a patch: where on the bag, as a share of its width, and how far it's turned
    {"slot": 4}                        a medal: which hook on the wall, counted from the top left
    {"no": true}                       you said no
each with "at", when you decided, and "place", what to draw it from if Places doesn't have it for a while."""
from __future__ import annotations

import json
import logging
import math
import re
import threading
from datetime import datetime

import garmin_sync

log = logging.getLogger(__name__)

FILE = garmin_sync.DATA_DIR / "badges.json"
KEY = re.compile(r"^(walk|run)\|(country|town|village|landmark|nature)\|[^|]{1,200}\|[^|]{0,100}$")
MOST = 500                           # in one go, and in all of one collection
_lock = threading.Lock()


def load() -> dict:
    try:
        return json.loads(FILE.read_text())["badges"]
    except FileNotFoundError:
        return {}


def _clean(key: str, v) -> dict:
    out = _where(key, v)
    if isinstance(v.get("place"), dict):
        out["place"] = {k: x[:200] for k in ("name", "kind", "group", "country", "year") if isinstance(x := v["place"].get(k), str)}
        if not {"name", "kind", "group"} <= out["place"].keys():
            raise ValueError("That isn't a place")
    return out


def _where(key: str, v) -> dict:
    if not KEY.match(key) or not isinstance(v, dict):
        raise ValueError("That isn't a badge")
    if v.get("no"):
        return {"no": True}

    def number(name, low, high):
        n = v.get(name)
        if isinstance(n, bool) or not isinstance(n, (int, float)) or not math.isfinite(n) or not low <= n <= high:
            raise ValueError("That isn't somewhere a badge can go")
        return n
    if key.startswith("run|"):
        return {"slot": int(number("slot", 0, MOST))}
    return {"x": round(number("x", 0, 100), 1), "y": round(number("y", 0, 2000), 1), "r": round(number("r", -45, 45))}


def change(changes: dict) -> dict:
    """Save what you've decided about some badges, all of them or none. Returns every badge."""
    if not isinstance(changes, dict) or not 0 < len(changes) <= MOST:
        raise ValueError("Nothing to save")
    now = datetime.now().isoformat(timespec="seconds")
    new = {k: {**_clean(k, v), "at": now} for k, v in changes.items()}
    with _lock:
        badges = load()              # a file that can't be read stops here, rather than being replaced
        for k, v in new.items():
            old = badges.get(k)
            if old and not old.get("no") and not v.get("no"):
                v["at"] = old.get("at", now)               # moving it doesn't change when you got it
        garmin_sync._write(FILE, json.dumps({"badges": badges | new}, indent=1, ensure_ascii=False))
        return badges | new
