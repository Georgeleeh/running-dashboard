"""A run in detail: pace, heart rate, height, gradient and cadence all the way through, its laps, and the steps of the
workout it was, read from the activity's original file.

Kept slimmed down as data/streams/<activity id>.json (about 900 points a run). A new run's is saved as it syncs, from
the file already downloaded for its best efforts; an older run's file is downloaded from Garmin when you first open it.
"""

from __future__ import annotations

import bisect
import gzip
import io
import json
import re
import threading
import zipfile

import efforts
import garmin_sync

DIR = garmin_sync.DATA_DIR / "streams"
VERSION = 1            # raise it when what's saved changes: older files are then fetched again when next opened
POINTS = 900           # about this many points a run, however long it is
SMOOTH_S = 12          # speed is averaged over this long: a watch's second-by-second speed jumps about
GRADE_M = 100          # a gradient is measured over this distance: shorter is mostly noise
PAUSE_S = 10           # as for best efforts: a gap this long without moving is the watch paused
KINDS = {"warmup": "warmup", "cooldown": "cooldown", "interval": "interval", "active": "interval",
         "recovery": "recovery", "rest": "rest"}
_lock = threading.Lock()


def _read_fit(data: bytes) -> tuple[list[dict], list[dict], dict, str | None]:
    import fitdecode
    recs, laps, steps, title = [], [], {}, None
    with fitdecode.FitReader(io.BytesIO(data)) as fit:
        for f in fit:
            if f.frame_type != fitdecode.FIT_FRAME_DATA:
                continue

            def get(*names):
                for n in names:
                    v = f.get_value(n, fallback=None)
                    if isinstance(v, (int, float)):
                        return float(v)
                return None
            if f.name == "record":
                ts, d = f.get_value("timestamp", fallback=None), get("distance")
                if ts is not None and d is not None:
                    cad = get("cadence")
                    recs.append({"t": ts.timestamp(), "d": d, "hr": get("heart_rate") or None,
                                 "alt": get("enhanced_altitude", "altitude"),
                                 "cad": 2 * (cad + (get("fractional_cadence") or 0)) if cad else None})
            elif f.name == "lap":
                start, secs = f.get_value("start_time", fallback=None), get("total_elapsed_time")
                if start is not None and secs:
                    laps.append({"t": start.timestamp(), "s": secs, "step": get("wkt_step_index"),
                                 "kind": KINDS.get(str(f.get_value("intensity", fallback=None)), "interval")})
            elif f.name == "workout":
                title = f.get_value("wkt_name", fallback=None) or title
            elif f.name == "workout_step" and get("message_index") is not None:
                speed = f.get_value("target_type", fallback=None) == "speed"
                steps[int(get("message_index"))] = {
                    "kind": KINDS.get(str(f.get_value("intensity", fallback=None)), "interval"),
                    "slow": get("custom_target_speed_low") if speed else None,
                    "fast": get("custom_target_speed_high") if speed else None}
    return recs, laps, steps, title


def _mean(xs: list) -> float | None:
    xs = [x for x in xs if x is not None]
    return sum(xs) / len(xs) if xs else None


def _at(xs: list[float], ys: list[float], x: float) -> float:
    """ys at x, on the straight line between the points either side."""
    i = bisect.bisect_left(xs, x)
    if i <= 0:
        return ys[0]
    if i >= len(xs):
        return ys[-1]
    span = xs[i] - xs[i - 1]
    return ys[i - 1] + (ys[i] - ys[i - 1]) * ((x - xs[i - 1]) / span if span else 0)


def from_file(name: str, data: bytes, total_m: float | None = None) -> dict:
    """What the app draws for one activity file, or {} when there's nothing to draw. total_m is the run's saved
    distance: the recording is scaled to it when they differ a little (a treadmill run calibrated afterwards)."""
    name = name.lower()
    if name.endswith(".gz"):
        data, name = gzip.decompress(data), name[:-3]
    laps, steps, title = [], {}, None
    if name.endswith(".fit"):
        recs, laps, steps, title = _read_fit(data)
    else:                                       # GPX and TCX: time and distance only
        recs = [{"t": t, "d": d, "hr": None, "alt": None, "cad": None} for t, d in efforts.stream_from_file(name, data)]
    recs.sort(key=lambda r: r["t"])
    if len(recs) < 10 or recs[-1]["d"] - recs[0]["d"] < 100:
        return {}
    # running time, leaving out pauses; distance from nought, never going backwards
    wall, t, d, shift = [recs[0]["t"]], [0.0], [0.0], 0.0
    d0, span = recs[0]["d"], recs[-1]["d"] - recs[0]["d"]
    k = total_m / span if total_m and 0.005 < abs(total_m - span) / span < 0.25 else 1.0
    kept = [recs[0]]
    for a, b in zip(recs, recs[1:]):
        gap = b["t"] - a["t"]
        if gap <= 0:
            continue
        if gap > PAUSE_S and (b["d"] - a["d"]) / gap < 0.3:
            shift += gap - 1
        wall.append(b["t"]); t.append(b["t"] - recs[0]["t"] - shift)
        d.append(max(d[-1], (b["d"] - d0) * k)); kept.append(b)
    end = t[-1]
    step_s = max(2.0, end / POINTS)
    n = int(end // step_s) + 1
    ts = [min(end, i * step_s) for i in range(n)]
    if end - ts[-1] > 0.5:
        ts.append(end)
    dist = [_at(t, d, x) for x in ts]
    half = max(SMOOTH_S, step_s) / 2
    speed = [(_at(t, d, min(end, x + half)) - _at(t, d, max(0, x - half))) / (min(end, x + half) - max(0, x - half)) for x in ts]

    def around(key: str, x: float):
        i, j = bisect.bisect_left(t, x - step_s / 2), bisect.bisect_right(t, x + step_s / 2)
        return _mean([r[key] for r in kept[i:max(j, i + 1)]])
    hr, cad, alt = ([around(key, x) for x in ts] for key in ("hr", "cad", "alt"))
    grade = None
    if any(a is not None for a in alt):
        have = [(m, a) for m, a in zip(dist, alt) if a is not None]
        ms, hs = [m for m, _ in have], [a for _, a in have]
        grade = []
        for m in dist:
            lo, hi = max(0, m - GRADE_M / 2), min(dist[-1], m + GRADE_M / 2)
            g = 100 * (_at(ms, hs, hi) - _at(ms, hs, lo)) / max(hi - lo, GRADE_M / 2)
            grade.append(round(max(-35, min(35, g)), 1))
    if grade and max(hs) - min(hs) < 0.5:         # a treadmill: no hills to show
        alt, grade = [None], None

    def moving(w: float) -> float:
        return _at(wall, t, w)
    spans = []                                   # the watch's laps; those of one workout step join up below
    for lap in sorted(laps, key=lambda x: x["t"]):
        a, b = moving(lap["t"]), moving(lap["t"] + lap["s"])
        if b - a >= 1:
            spans.append({"a": round(a, 1), "b": round(b, 1), "step": lap["step"], "kind": lap["kind"]})
    ran: list[dict] = []
    if steps:
        for s in spans:
            if s["step"] is None:
                continue
            if ran and ran[-1]["step"] == s["step"] and s["a"] - ran[-1]["b"] < 2:
                ran[-1]["b"] = s["b"]            # auto-laps split a long step
            else:
                ran.append(dict(s))
        for s in ran:
            st = steps.get(int(s.pop("step"))) or {}
            s.update(kind=st.get("kind", s["kind"]), slow=st.get("slow"), fast=st.get("fast"))

    def col(xs, dp=0):
        return [None if x is None else round(x, dp) if dp else round(x) for x in xs] if any(x is not None for x in xs) else None
    return {"v": VERSION, "t": col(ts, 1), "d": col(dist, 1), "speed": col(speed, 3), "hr": col(hr), "alt": col(alt, 1),
            "grade": grade, "cad": col(cad), "laps": [{"a": s["a"], "b": s["b"]} for s in spans],
            "steps": ran, "workout": title if ran else None}


def path(key: str):
    return DIR / f"{key}.json"


def save(key: str, out: dict) -> None:
    DIR.mkdir(parents=True, exist_ok=True)
    garmin_sync._write(path(key), json.dumps(out or {"v": VERSION}, separators=(",", ":")))


def load(key: str) -> dict | None:
    try:
        out = json.loads(path(key).read_text())
        return out if out.get("v") == VERSION else None
    except (OSError, ValueError):
        return None


def get(run: dict) -> dict:
    """The saved detail of a run, downloaded from Garmin the first time. Raises LookupError with a reason when there
    can't be any; a failed download raises as it is, and is tried again next time."""
    key = str(run["id"])
    out = load(key)
    if out is None:
        if run.get("source") == "strava" or run.get("manual") or not re.fullmatch(r"\d{1,20}", key):
            raise LookupError("There's no detail for this run: it wasn't recorded by your Garmin watch.")
        with _lock:                              # two taps, one download
            out = load(key)
            if out is None:
                from garminconnect import Garmin
                raw = garmin_sync.connect().download_activity(key, dl_fmt=Garmin.ActivityDownloadFormat.ORIGINAL)
                with zipfile.ZipFile(io.BytesIO(raw)) as z:
                    name = next((n for n in z.namelist() if n.lower().endswith((".fit", ".gpx", ".tcx"))), None)
                    out = from_file(name, z.read(name), run.get("distance_m")) if name else {}
                save(key, out)
    if not out.get("t"):
        raise LookupError("This run's file has no pace or heart rate in it.")
    return out
