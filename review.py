"""Year in review: a look back at each year of running, counted from your first run (so year one runs from that
date to the day before its first anniversary). On the anniversary the year is marked ready and your phone is sent a
notification (push.py); the page (#/review) works out the rest from your runs, walks and gym sessions."""
from __future__ import annotations

import json
import logging
import math
import re
from collections import Counter
from datetime import date, datetime, timedelta

import garmin_sync
import push

log = logging.getLogger(__name__)

REVIEWS_FILE = garmin_sync.DATA_DIR / "reviews.json"
NOTIFY_FROM_HOUR = 9          # on the anniversary, not before this (local time)
ORDINALS = ["one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten"]


def _anniversary(first: date, n: int) -> date:
    try:
        return first.replace(year=first.year + n)
    except ValueError:                                   # 29 February: the 1st of March in other years
        return date(first.year + n, 3, 1)


def first_run(runs: list[dict]) -> date | None:
    starts = [r["start"][:10] for r in runs if r.get("start") and (r.get("distance_m") or 0) > 0]
    return date.fromisoformat(min(starts)) if starts else None


def year_name(n: int) -> str:
    return f"Year {ORDINALS[n - 1]}" if n <= len(ORDINALS) else f"Year {n}"


def years(runs: list[dict], today: date | None = None) -> dict:
    """Every year since your first run: those finished (ready) and the one going on now."""
    today = today or date.today()
    first = first_run(runs)
    if not first:
        return {"first": None, "years": []}
    saved = _load()
    out, n = [], 1
    while True:
        start, nxt = _anniversary(first, n - 1), _anniversary(first, n)
        if start > today:
            break
        done = nxt <= today
        out.append({"n": n, "name": year_name(n), "start": start.isoformat(), "end": (nxt - timedelta(days=1)).isoformat(),
                    "ready": done, "ready_on": nxt.isoformat(), **({"made": saved[str(n)]["made"]} if done and str(n) in saved else {})})
        n += 1
    return {"first": first.isoformat(), "years": out}


def _load() -> dict:
    try:
        return json.loads(REVIEWS_FILE.read_text()) if REVIEWS_FILE.exists() else {}
    except ValueError:
        return {}


def _headline(runs: list[dict], start: str, end: str) -> str:
    rs = [r for r in runs if start <= (r.get("start") or "")[:10] <= end and (r.get("distance_m") or 0) > 0]
    km = sum(r["distance_m"] for r in rs) / 1000
    return f"{len(rs)} runs and {km:,.0f} km. Tap to see your year."


def check(runs: list[dict], now: datetime | None = None) -> dict | None:
    """Mark any newly finished year as made and, for the latest one, send the notification (once). Returns the
    year it notified about, if any. Years that finished long before this ran are made quietly."""
    now = now or datetime.now()
    ys = [y for y in years(runs, now.date())["years"] if y["ready"]]
    saved = _load()
    new = [y for y in ys if str(y["n"]) not in saved]
    if not new:
        return None
    latest = new[-1]
    if latest["ready_on"] == now.date().isoformat() and now.hour < NOTIFY_FROM_HOUR:
        return None                                      # the morning of the anniversary, not the middle of the night
    for y in new:
        saved[str(y["n"])] = {"made": now.isoformat(timespec="seconds"), "notified": False}
    sent = 0
    if (now.date() - date.fromisoformat(latest["ready_on"])).days <= 14 and push.available():
        try:
            sent = push.notify(f"Your running {year_name(latest['n']).lower()} in review",
                               _headline(runs, latest["start"], latest["end"]), url=f"/#/review/{latest['n']}")
        except Exception:
            log.exception("Year in review notification failed")
        saved[str(latest["n"])]["notified"] = sent > 0
    REVIEWS_FILE.parent.mkdir(parents=True, exist_ok=True)
    REVIEWS_FILE.write_text(json.dumps(saved, indent=1))
    log.info("Year in review: %s ready, notified %d device(s)", year_name(latest["n"]), sent)
    return latest


# ---------- the map of everywhere you ran ----------
PLACE_M = 8000          # runs starting within this of each other are one place
THIN_M = 40             # a point about this often: plenty for a map the width of a phone
_PLACE = re.compile(r"^(.+?)(?: - .+| Running)$")       # Garmin names runs "Fareham - Tempo" or "Fareham Running"
_NOT_PLACES = {"treadmill", "indoor", "track", "trail", "street", "virtual", "morning", "lunch", "afternoon", "evening", "night"}


def _metres(a: list, b: list) -> float:
    return math.hypot(a[0] - b[0], (a[1] - b[1]) * math.cos(math.radians(a[0]))) * 111_195


def _thin(pts: list) -> list:
    out = [pts[0]]
    for q in pts[1:-1]:
        if _metres(out[-1], q) >= THIN_M:
            out.append(q)
    return [[q[0], q[1]] for q in out + [pts[-1]]]


def _place_name(runs: list[dict]) -> str:
    """What to call a place: the town Garmin put in its runs' names most often, else the first run's title, or
    "" when that says nothing ("Morning Run"): the page then shows its date."""
    names = Counter(m[1].strip() for r in runs if (m := _PLACE.match(r.get("name") or "")) and m[1].strip().lower() not in _NOT_PLACES)
    if names:
        return names.most_common(1)[0][0]
    title = runs[0].get("title") or runs[0].get("name") or ""
    return "" if title.lower().removesuffix(" run").removesuffix(" running") in _NOT_PLACES else title


def places(runs: list[dict], start: str, end: str) -> list[dict]:
    """The routes run from start to end (dates), grouped by where they began. The place you ran most comes first, then
    the others in the order you first ran there: [{"name", "routes": [{"date", "m", "pts": [[lat, lon], ...]}]}]."""
    left = []
    for r in sorted(runs, key=lambda r: r.get("start") or ""):
        if r.get("track") and start <= (r.get("start") or "")[:10] <= end:
            try:
                pts = json.loads((garmin_sync.TRACKS_DIR / f"{r['track']}.json").read_text())
            except (OSError, ValueError):
                continue
            if len(pts) > 1:
                left.append((r, pts))
    groups = []
    while left:                      # the start with the most others around it makes a place; then again with the rest
        near = max(([x for x in left if _metres(x[1][0], c[1][0]) <= PLACE_M] for c in left), key=len)
        groups.append(near)
        taken = {id(x) for x in near}
        left = [x for x in left if id(x) not in taken]
    groups[1:] = sorted(groups[1:], key=lambda g: g[0][0]["start"])
    return [{"name": _place_name([r for r, _ in g]),
             "routes": [{"date": r["start"][:10], "m": r.get("distance_m") or 0, "pts": _thin(pts)} for r, pts in g]} for g in groups]
