"""Race predictions and easy-pace projection.

Race predictions combine three independent estimates of your current fitness:

1. VDOT (Jack Daniels / Jimmy Gilbert): the oxygen-cost and %VO2max-for-duration curves
   turn any all-out effort into an equivalent "VDOT" fitness score, then solve for the time
   at another distance. Uses your best recent effort (last 12 weeks) as the reference.
2. Personal endurance (Riegel power law, T2 = T1 * (D2/D1)^k): instead of Riegel's generic
   k = 1.06, k is fitted from your own races, so it reflects how well *you* hold pace as
   distance grows. Same reference effort as VDOT.
3. Garmin's own race predictor (from VO2max/heart-rate data), fetched separately.

Easy-pace projection: robust (Theil-Sen) linear trend of your easy-run paces over the last
16 weeks, extrapolated forward with a widening uncertainty band.
"""

from __future__ import annotations

import math
import re
import statistics
from datetime import datetime, timedelta

TARGETS = {"5k": 5000.0, "10k": 10000.0, "half": 21097.5, "marathon": 42195.0}
EFFORT_KEYS = {"1mi": 1609.344, "5k": 5000.0, "10k": 10000.0, "half": 21097.5, "marathon": 42195.0}
RIEGEL_K = 1.06

TRAINING_WORDS = r"base|easy|tempo|interval|long|steady|recovery|vo2|threshold|garmin|pace|hill|run club|jog|treadmill|lunch|morning|afternoon|evening|intervals|fartlek|strides"
RACE_WORDS = r"race|parkrun|marathon|half|10k|5k|10 ?mile|great|relay|xc|cross country"
EASY_WORDS = r"base|easy|recovery|long run|jog"
HARD_WORDS = r"tempo|interval|vo2|threshold|race|sprint|fartlek|hill|pace interval|marathon pace"


# ---------------- Daniels / Gilbert VDOT ----------------

def _vo2(v: float) -> float:
    """Oxygen cost (ml/kg/min) of running at v metres/min."""
    return -4.60 + 0.182258 * v + 0.000104 * v * v


def _pct_max(t_min: float) -> float:
    """Fraction of VO2max sustainable for t minutes."""
    return 0.8 + 0.1894393 * math.exp(-0.012778 * t_min) + 0.2989558 * math.exp(-0.1932605 * t_min)


def vdot(distance_m: float, seconds: float) -> float:
    t = seconds / 60
    return _vo2(distance_m / t) / _pct_max(t)


def vdot_time(vdot_value: float, distance_m: float) -> float:
    """Seconds to run distance_m at a given VDOT (bisection; VDOT falls as time rises)."""
    lo, hi = distance_m / 10.0, distance_m / 0.5    # 10 m/s .. 0.5 m/s
    for _ in range(80):
        mid = (lo + hi) / 2
        if vdot(distance_m, mid) > vdot_value:
            lo = mid
        else:
            hi = mid
    return (lo + hi) / 2


def velocity_at_vo2(vo2: float) -> float:
    """m/s at which oxygen cost equals vo2 (inverse of _vo2)."""
    a, b, c = 0.000104, 0.182258, -4.60 - vo2
    v_m_min = (-b + math.sqrt(b * b - 4 * a * c)) / (2 * a)
    return v_m_min / 60


def training_paces(v: float) -> dict:
    """Daniels training paces (m/s) from VDOT. Easy = 59-74% of VO2max."""
    return {
        "easy": (velocity_at_vo2(0.59 * v), velocity_at_vo2(0.74 * v)),
        "marathon": (TARGETS["marathon"] / vdot_time(v, TARGETS["marathon"]),) * 2,
        "threshold": (velocity_at_vo2(0.83 * v), velocity_at_vo2(0.88 * v)),
        "interval": (velocity_at_vo2(0.95 * v), velocity_at_vo2(1.0 * v)),
    }


# ---------------- helpers ----------------

def _title(r: dict) -> str:
    return (r.get("title") or r.get("name") or "").lower()


def _date(r: dict) -> datetime:
    return datetime.strptime(r["start"][:19], "%Y-%m-%d %H:%M:%S")


def all_out_status(r: dict, overrides: dict | None = None) -> tuple[bool, str]:
    """Is this run an all-out effort (a race), and who says so?

    1. "you": set on the run's pop-up in the dashboard (stored in races.json)
    2. "your_tags" / "strava": the run is tagged Race, in the dashboard or on Strava
    3. "title": runs with no Strava run type (not in your Strava data) are guessed from the title
    """
    overrides = overrides or {}
    ids = {str(r.get("id")), str(r.get("strava_id"))} - {"None"}
    if ids & set(map(str, overrides.get("add", []))):
        return True, "you"
    if ids & set(map(str, overrides.get("remove", []))):
        return False, "you"
    if "tags" in r:
        return "race" in r["tags"], "your_tags" if r.get("tags_source") == "you" else "strava"
    t = _title(r)
    return bool(re.search(RACE_WORDS, t)) and not re.search(TRAINING_WORDS, t), "title"


def is_race(r: dict, overrides: dict | None = None) -> bool:
    return all_out_status(r, overrides)[0]


def forced_ids(runs: list[dict], overrides: dict | None) -> set:
    """Runs you marked all-out yourself: they skip the 'too slow to be all-out' check."""
    return {r["id"] for r in runs if all_out_status(r, overrides) == (True, "you")}


def race_result(r: dict) -> tuple[float, float] | None:
    """(distance, seconds) for a race: the whole run, snapped to a standard distance if close."""
    d, s = r.get("distance_m") or 0, r.get("duration_s") or 0
    if not d or not s:
        return None
    for std in (5000, 10000, 16093.44, 21097.5, 42195):
        if abs(d - std) / std < 0.04:
            return std, s * std / d     # GPS courses measure a little long/short
    return d, s


def endurance_curve(runs: list[dict], races: list[dict], forced: set | None = None) -> tuple[float | None, list[dict]]:
    """How much of your short-distance fitness you keep as races get longer.

    For each race, ratio = VDOT of the race / your best VDOT in the 12 weeks before it.
    A perfectly endurance-trained runner scores ~1.0 at every distance; most runners drop
    off with distance. Up to 10 km most runners hold ~all of it, so we fit
    ratio = 1 - c * ln(D / 10 km) beyond 10 km through those points (least
    squares through the origin) and return c. Short races (<= 10 km) that are clearly not
    all-out (ratio < 0.9, e.g. a jogged parkrun) are ignored unless you marked them all-out
    yourself (`forced`); long races always count, because running slower over long
    distances is exactly what's being measured.
    """
    forced = forced or set()
    used, num, den = [], 0.0, 0.0
    for r in races:
        res = race_result(r)
        ref = best_reference([x for x in runs if x is not r], _date(r))
        if not res or not ref:
            continue
        d, secs = res
        ratio = min(1.0, vdot(d, secs) / ref["vdot"])
        if d <= 10500 and ratio < 0.9 and r["id"] not in forced:
            continue
        x = math.log(max(d, 10000) / 10000)
        used.append({"id": r["id"], "title": r.get("title") or r.get("name"), "date": r["start"][:10],
                     "distance_m": d, "ratio": ratio})
        num += x * (1 - ratio)
        den += x * x
    if den == 0 or not any(u["distance_m"] > 10500 for u in used):
        return None, used
    return max(0.0, num / den), used


def endurance_ratio(c: float, distance_m: float) -> float:
    return 1 - c * math.log(max(distance_m, 10000) / 10000)


def best_reference(runs: list[dict], as_of: datetime, weeks: int = 12) -> dict | None:
    """Your strongest effort (highest VDOT) in the last `weeks`, 1 mile or longer."""
    since = as_of - timedelta(weeks=weeks)
    best = None
    for r in runs:
        when = _date(r)
        if not (since <= when < as_of) or r.get("pace_excluded") or r.get("manual"):
            continue
        for key, dist in EFFORT_KEYS.items():
            secs = (r.get("efforts") or {}).get(key)
            if not secs:
                continue
            v = vdot(dist, secs)
            if not best or v > best["vdot"]:
                best = {"vdot": v, "distance": dist, "key": key, "seconds": secs,
                        "run": r.get("title") or r.get("name"), "date": r["start"][:10],
                        "strava_id": r.get("strava_id")}
    return best


def predict(runs: list[dict], as_of: datetime | None = None, overrides: dict | None = None) -> dict:
    as_of = as_of or datetime.now()
    ref = best_reference(runs, as_of) or best_reference(runs, as_of, weeks=52)
    races = [r for r in runs if is_race(r, overrides) and _date(r) < as_of]
    c, used = endurance_curve([r for r in runs if _date(r) < as_of], races, forced_ids(races, overrides))
    out = {"reference": ref, "endurance_c": c, "races_used": used,
           "races": [{"id": r["id"], "title": r.get("title") or r.get("name"), "date": r["start"][:10],
                      "distance_m": r["distance_m"], "seconds": r["duration_s"]} for r in races],
           "predictions": {}}
    if not ref:
        return out
    out["vdot"] = ref["vdot"]
    out["training_paces"] = training_paces(ref["vdot"])
    for key, dist in TARGETS.items():
        p = {"vdot": vdot_time(ref["vdot"], dist),
             "riegel": ref["seconds"] * (dist / ref["distance"]) ** RIEGEL_K}
        if c is not None:
            p["personal"] = vdot_time(ref["vdot"] * endurance_ratio(c, dist), dist)
        out["predictions"][key] = p
    return out


# ---------------- easy pace trend ----------------

def is_easy(r: dict, hr_ceiling: float | None) -> bool:
    """Easy = tagged Easy run / Recovery / Long run, or titled easy/base/recovery/long,
    or (neither) heart rate below the ceiling. Tagged Workout or Race = not easy."""
    tags = set(r.get("tags") or [])
    if tags & {"workout", "race"}:
        return False
    if tags & {"easy", "recovery", "long_run"}:
        return True
    t = _title(r)
    if re.search(HARD_WORDS, t):
        return False
    if re.search(EASY_WORDS, t):
        return True
    return bool(hr_ceiling and r.get("avg_hr") and r["avg_hr"] <= hr_ceiling)


def theil_sen(xs: list[float], ys: list[float]) -> tuple[float, float]:
    slopes = [(ys[j] - ys[i]) / (xs[j] - xs[i])
              for i in range(len(xs)) for j in range(i + 1, len(xs)) if xs[j] != xs[i]]
    m = statistics.median(slopes)
    b = statistics.median(y - m * x for x, y in zip(xs, ys))
    return m, b


def easy_pace_trend(runs: list[dict], hr_ceiling: float | None, weeks: int = 16,
                    until: datetime | None = None, as_of: datetime | None = None) -> dict | None:
    """Robust linear trend of easy pace (s/km) with a projection and 80% band.

    Pace improvements level off, so the slope is used for at most 12 weeks ahead and the
    projection then holds flat; the band widens with distance from the data.
    """
    as_of = as_of or datetime.now()
    since = as_of - timedelta(weeks=weeks)
    pts = [(r, r["duration_s"] / (r["distance_m"] / 1000)) for r in runs
           if since <= _date(r) <= as_of and is_easy(r, hr_ceiling) and not r.get("pace_excluded")
           and (r.get("distance_m") or 0) >= 3000 and r.get("duration_s")]
    pts = [(r, p) for r, p in pts if 180 < p < 900]
    if len(pts) < 8:
        return None
    day0 = since
    xs = [(_date(r) - day0).total_seconds() / 86400 for r, _ in pts]
    ys = [p for _, p in pts]
    m, b = theil_sen(xs, ys)
    resid = [y - (m * x + b) for x, y in zip(xs, ys)]
    sd = statistics.pstdev(resid)
    n, mx = len(xs), statistics.fmean(xs)
    sxx = sum((x - mx) ** 2 for x in xs) or 1
    now_x = (as_of - day0).total_seconds() / 86400
    until = until or (as_of + timedelta(weeks=12))
    horizon = min((until - as_of).days, 84)          # extrapolate the slope at most 12 weeks
    proj = []
    for step in range(0, max(horizon, (until - as_of).days) + 1, 7):
        x = now_x + min(step, horizon)
        centre = m * x + b
        # spread of the *average* easy pace (not single runs): SE of the fitted line, inflated
        se = sd * math.sqrt(1 / n + (x - mx) ** 2 / sxx) * 1.28
        proj.append({"date": (as_of + timedelta(days=step)).strftime("%Y-%m-%d"),
                     "pace": centre, "lo": centre - se, "hi": centre + se})
    return {
        "slope_s_per_week": m * 7, "now": m * now_x + b, "spread_runs": sd,
        "n": n, "weeks": weeks, "since": since.strftime("%Y-%m-%d"),
        "fit": [{"date": (day0 + timedelta(days=x)).strftime("%Y-%m-%d"), "pace": m * x + b}
                for x in (xs[0], now_x)],
        "points": [{"id": r["id"], "date": r["start"][:10], "pace": p} for (r, p) in pts],
        "projection": proj,
    }
