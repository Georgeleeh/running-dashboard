"""Year in review: a look back at each year of running, counted from your first run (so year one runs from that
date to the day before its first anniversary). On the anniversary the year is marked ready and your phone is sent a
notification (push.py); the page (#/review) works out the rest from your runs, walks and gym sessions."""
from __future__ import annotations

import json
import logging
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
