"""Running goals, one after another: finish a distance (e.g. 16 km, a marathon), or finish it under a time
(a marathon in under 4:30). The current goal is the earliest-set one not yet hit. A goal is hit by the first run after
it was set that goes the distance (in under the time). Kept in goals.json (settings, not committed); the run that hit
each one is worked out from your runs, so editing a goal's date or target finds it again."""
from __future__ import annotations

import json
import logging
import threading
import uuid
from datetime import datetime, timedelta

import config
import predictions
import push

log = logging.getLogger(__name__)

GOALS_FILE = config.SETTINGS_DIR / "goals.json"
DIST_SLACK = 0.98            # GPS measures a little short: 98% of the distance counts as finishing it
NOTIFY_WITHIN = timedelta(days=3)
_lock = threading.Lock()
NAMES = {1609.344: "a mile", 5000: "5 km", 10000: "10 km", 16093.44: "10 miles", 21097.5: "a half marathon", 42195: "a marathon"}
EFFORT_FOR = {d: k for k, d in predictions.EFFORT_KEYS.items()}


def _load() -> list[dict]:
    try:
        return json.loads(GOALS_FILE.read_text()).get("goals", []) if GOALS_FILE.exists() else []
    except ValueError:
        return []


def _save(goals: list[dict]) -> None:
    tmp = GOALS_FILE.with_name(".goals.json.tmp")
    tmp.write_text(json.dumps({"goals": goals}, indent=1))
    tmp.replace(GOALS_FILE)


def _hms(s: float) -> str:
    s = round(s)
    return f"{s // 3600}:{s % 3600 // 60:02d}:{s % 60:02d}" if s >= 3600 else f"{s // 60}:{s % 60:02d}"


def label(g: dict) -> str:
    d = g["distance_m"]
    name = next((n for k, n in NAMES.items() if abs(k - d) < 1), None) or f"{d / 1000:g} km"
    t = g.get("time_s") or 0
    under = (f"{t // 3600}:{t % 3600 // 60:02d}" if t >= 3600 and t % 60 == 0 else _hms(t))   # 4:30 rather than 4:30:00
    return f"Run {name} in under {under}" if t else f"Finish {name}" if name.startswith("a ") else f"Run {name}"


def _time_at(r: dict, d: float) -> float | None:
    """Your time for distance d on this run: its best effort at d if that's a standard distance, or the whole run
    when it's about that long (97–105%, as a race is: GPS measures a little long or short)."""
    if r.get("pace_excluded") or r.get("manual"):     # bad GPS or hand-entered: its pace can't be trusted
        return None
    times = []
    key = next((k for dd, k in EFFORT_FOR.items() if abs(dd - d) < 1), None)
    if key and (r.get("efforts") or {}).get(key):
        times.append(r["efforts"][key])
    if abs(r.get("distance_m", 0) / d - 1.01) <= 0.04 and r.get("duration_s"):   # a run of about that distance, as a race is
        times.append(r["duration_s"])                  # its finish time
    return min(times) if times else None


def _hit(g: dict, runs: list[dict]) -> dict | None:
    since = g["since"]
    for r in sorted(runs, key=lambda r: r["start"]):
        if r["start"].replace(" ", "T") <= since or r.get("manual"):
            continue
        if r.get("distance_m", 0) < g["distance_m"] * DIST_SLACK and not g.get("time_s"):
            continue
        t = _time_at(r, g["distance_m"]) if g.get("time_s") else None
        if g.get("time_s") and (t is None or t > g["time_s"]):
            continue
        return {"run_id": r["id"], "start": r["start"], "title": r.get("title") or r.get("name"),
                "distance_m": r["distance_m"], "duration_s": r.get("duration_s"), "time_s": round(t) if t else None,
                "track": r.get("track")}
    return None


def status(runs: list[dict]) -> list[dict]:
    """Your goals in the order you set them, each with the run that hit it (if one has) and, for a time goal,
    what it takes (Daniels' tables): the same fitness's times at other distances and its training paces (m/s)."""
    out = []
    for g in sorted(_load(), key=lambda g: g["since"]):
        x = {k: g[k] for k in ("id", "distance_m", "time_s", "since") if k in g}
        x["label"] = label(g)
        x["hit"] = _hit(g, runs)
        if g.get("time_s"):
            v = predictions.vdot(g["distance_m"], g["time_s"])
            x["equiv"] = {k: round(predictions.vdot_time(v, d)) for k, d in predictions.EFFORT_KEYS.items()}
            x["paces"] = predictions.training_paces(v)
        out.append(x)
    return out


def change(op: str, body: dict) -> None:
    """add (distance_m, time_s, since), update (id and any of those) or remove (id)."""
    with _lock:
        goals = _load()
        if op == "remove":
            goals = [g for g in goals if g["id"] != body.get("id")]
        else:
            d, t, since = body.get("distance_m"), body.get("time_s"), body.get("since")
            if op == "update":
                g = next((g for g in goals if g["id"] == body.get("id")), None)
                if not g:
                    raise ValueError("No such goal")
                d = d if "distance_m" in body else g["distance_m"]
                t = t if "time_s" in body else g.get("time_s")
                since = since or g["since"]
            if not isinstance(d, (int, float)) or not 400 <= d <= 250000:
                raise ValueError("A goal needs a distance between 400 m and 250 km")
            if t is not None and (not isinstance(t, (int, float)) or not 60 <= t <= 48 * 3600):
                raise ValueError("That time doesn't look right")
            try:
                since = datetime.fromisoformat(since or datetime.now().isoformat(timespec="seconds")).isoformat(timespec="seconds")
            except (TypeError, ValueError):
                raise ValueError("That date doesn't look right")
            new = {"distance_m": float(d), "time_s": round(t) if t else None, "since": since}
            if op == "update":
                g.update(new)
                g.pop("notified", None)
            else:
                goals.append({"id": uuid.uuid4().hex[:10], **new, "added": datetime.now().isoformat(timespec="seconds")})
        _save(goals)


def check(runs: list[dict], now: datetime | None = None) -> list[str]:
    """After a sync: tell your phone about a goal a recent run has just hit (once). Goals hit long ago (say, ones
    you've added afterwards) are marked without a notification."""
    now = now or datetime.now()
    sent = []
    with _lock:
        goals, changed = _load(), False
        for g in goals:
            if g.get("notified"):
                continue
            h = _hit(g, runs)
            if not h:
                continue
            g["notified"], changed = True, True
            when = datetime.fromisoformat(h["start"].replace(" ", "T"))
            if now - when > NOTIFY_WITHIN or not push.available():
                continue
            what = f"{h['distance_m'] / 1000:.1f} km" + (f" in {_hms(h['time_s'])}" if h.get("time_s") else f" in {_hms(h['duration_s'])}" if h.get("duration_s") else "")
            try:
                push.notify(f"Goal hit: {label(g)}", f"{h['title'] or 'Your run'}, {what}. Set your next goal in Run Log.", url="/#/schedule")
                sent.append(label(g))
            except Exception:
                log.exception("Goal notification failed")
        if changed:
            _save(goals)
    return sent
