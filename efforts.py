"""Best efforts: the fastest time for each standard distance within a run.

Reads an activity file (FIT, GPX or TCX, optionally gzipped), builds a
(time, distance) stream, then slides a window along it to find the quickest
stretch covering each distance - like Garmin/Strava "best efforts".
"""

from __future__ import annotations

import gzip
import io
import math
import xml.etree.ElementTree as ET
from datetime import datetime
from functools import lru_cache

DISTANCES = {           # key: metres
    "1k": 1000.0,
    "1mi": 1609.344,
    "5k": 5000.0,
    "10k": 10000.0,
    "half": 21097.5,
    "marathon": 42195.0,
}
MAX_SPEED = 12.0        # m/s; faster jumps between GPS points are treated as glitches


def _haversine(lat1, lon1, lat2, lon2) -> float:
    r = 6371008.8
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dp, dl = p2 - p1, math.radians(lon2 - lon1)
    a = math.sin(dp / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return 2 * r * math.asin(math.sqrt(a))


def _from_points(pts: list[tuple[float, float, float]]) -> list[tuple[float, float]]:
    """(t, lat, lon) -> (t, cumulative metres), dropping impossible jumps."""
    out, total, prev = [], 0.0, None
    for t, lat, lon in pts:
        if prev:
            step = _haversine(prev[1], prev[2], lat, lon)
            dt = t - prev[0]
            if dt <= 0 or step / dt > MAX_SPEED:
                continue
            total += step
        out.append((t, total))
        prev = (t, lat, lon)
    return out


@lru_cache(maxsize=1)
def fit_frames(data: bytes) -> list:
    """The records, laps and workout of a FIT file. Decoding one is slow (a second or more on a Raspberry Pi) and a new
    run's is read three times over, for its best efforts, map and analysis, so the last file's are kept. Its checksum
    isn't checked: that takes a third of the time, and Garmin's zip has one of its own."""
    import fitdecode
    with fitdecode.FitReader(io.BytesIO(data), check_crc=fitdecode.CrcCheck.DISABLED) as fit:
        return [f for f in fit if f.frame_type == fitdecode.FIT_FRAME_DATA and f.name in ("record", "lap", "workout", "workout_step")]


def _fit_stream(data: bytes) -> list[tuple[float, float]]:
    dist_pts, gps_pts = [], []
    for frame in fit_frames(data):
        if frame.name != "record":
            continue
        ts = frame.get_value("timestamp", fallback=None)
        if ts is None:
            continue
        t = ts.timestamp()
        d = frame.get_value("distance", fallback=None)
        if d is not None:
            dist_pts.append((t, float(d)))
        lat = frame.get_value("position_lat", fallback=None)
        lon = frame.get_value("position_long", fallback=None)
        if lat is not None and lon is not None:
            k = 180.0 / 2 ** 31  # semicircles -> degrees
            gps_pts.append((t, lat * k, lon * k))
    # The watch's own distance (GPS + accelerometer, works on treadmills) beats raw GPS.
    return dist_pts if len(dist_pts) > 1 else _from_points(gps_pts)


def _local(tag: str) -> str:
    return tag.rsplit("}", 1)[-1]


def _parse_time(s: str) -> float:
    return datetime.fromisoformat(s.strip().replace("Z", "+00:00")).timestamp()


def _gpx_stream(data: bytes) -> list[tuple[float, float]]:
    pts = []
    for el in ET.fromstring(data).iter():
        if _local(el.tag) != "trkpt":
            continue
        tm = next((c.text for c in el if _local(c.tag) == "time"), None)
        if tm:
            pts.append((_parse_time(tm), float(el.get("lat")), float(el.get("lon"))))
    return _from_points(pts)


def _tcx_stream(data: bytes) -> list[tuple[float, float]]:
    dist_pts, gps_pts = [], []
    for el in ET.fromstring(data.strip()).iter():
        if _local(el.tag) != "Trackpoint":
            continue
        vals = {_local(c.tag): c for c in el}
        if "Time" not in vals:
            continue
        t = _parse_time(vals["Time"].text)
        if "DistanceMeters" in vals:
            dist_pts.append((t, float(vals["DistanceMeters"].text)))
        if "Position" in vals:
            pos = {_local(c.tag): float(c.text) for c in vals["Position"]}
            gps_pts.append((t, pos["LatitudeDegrees"], pos["LongitudeDegrees"]))
    return dist_pts if len(dist_pts) > 1 else _from_points(gps_pts)


def stream_from_file(name: str, data: bytes) -> list[tuple[float, float]]:
    name = name.lower()
    if name.endswith(".gz"):
        data, name = gzip.decompress(data), name[:-3]
    if name.endswith(".fit"):
        return _fit_stream(data)
    if name.endswith(".gpx"):
        return _gpx_stream(data)
    if name.endswith(".tcx"):
        return _tcx_stream(data)
    return []


def best_efforts(stream: list[tuple[float, float]]) -> dict[str, float]:
    """Fastest seconds for each distance in DISTANCES that the run covers."""
    pts = sorted(stream)
    if len(pts) < 2:
        return {}
    # Remove paused time: a gap of over 10 s with (almost) no movement is the watch
    # being paused, which Garmin and Strava leave out of best efforts.
    t, d, shift = [pts[0][0]], [pts[0][1]], 0.0
    for (t0, d0), (t1, d1) in zip(pts, pts[1:]):
        gap = t1 - t0
        if gap > 10 and (d1 - d0) / gap < 0.3:
            shift += gap - 1
        t.append(t1 - shift)
        d.append(d1)
    for i in range(1, len(d)):           # distance must never go backwards
        if d[i] < d[i - 1]:
            d[i] = d[i - 1]
    out = {}
    for key, target in DISTANCES.items():
        if d[-1] - d[0] < target:
            continue
        best, j = math.inf, 0
        for i in range(len(d)):
            if j < i:
                j = i
            while j < len(d) and d[j] - d[i] < target:
                j += 1
            if j == len(d):
                break
            # interpolate the exact moment the target distance is reached
            over = d[j] - d[i] - target
            seg = d[j] - d[j - 1]
            t_end = t[j] - (over / seg) * (t[j] - t[j - 1]) if seg > 0 else t[j]
            best = min(best, t_end - t[i])
        if best < math.inf:
            out[key] = round(best, 1)
    return out


def efforts_from_file(name: str, data: bytes, total_m: float | None = None) -> dict[str, float]:
    """Best efforts for one activity file.

    total_m is the activity's saved distance. When it differs from what the recording adds
    up to (e.g. a treadmill run calibrated afterwards), the recording is scaled to match,
    as Garmin does for its own records.
    """
    try:
        stream = stream_from_file(name, data)
        if total_m and len(stream) > 1:
            span = stream[-1][1] - stream[0][1]
            if span > 0 and 0.005 < abs(total_m - span) / span < 0.25:
                k = total_m / span
                stream = [(t, (d - stream[0][1]) * k) for t, d in stream]
        return best_efforts(stream)
    except Exception:
        return {}


# ---------- GPS track (for the route map) ----------
def _positions(name: str, data: bytes) -> list[tuple[float, float, float]]:
    """(time, lat, lon) for every GPS point in a FIT, GPX or TCX file (optionally gzipped)."""
    name = name.lower()
    if name.endswith(".gz"):
        data, name = gzip.decompress(data), name[:-3]
    pts: list[tuple[float, float, float]] = []
    if name.endswith(".fit"):
        k = 180.0 / 2 ** 31  # semicircles -> degrees
        for frame in fit_frames(data):
            if frame.name != "record":
                continue
            ts = frame.get_value("timestamp", fallback=None)
            lat = frame.get_value("position_lat", fallback=None)
            lon = frame.get_value("position_long", fallback=None)
            if ts is not None and lat is not None and lon is not None:
                pts.append((ts.timestamp(), lat * k, lon * k))
    elif name.endswith((".gpx", ".tcx")):
        for el in ET.fromstring(data.strip()).iter():
            tag = _local(el.tag)
            if tag == "trkpt":
                tm = next((c.text for c in el if _local(c.tag) == "time"), None)
                pts.append((_parse_time(tm) if tm else len(pts), float(el.get("lat")), float(el.get("lon"))))
            elif tag == "Trackpoint":
                vals = {_local(c.tag): c for c in el}
                if "Position" in vals and "Time" in vals:
                    pos = {_local(c.tag): float(c.text) for c in vals["Position"]}
                    pts.append((_parse_time(vals["Time"].text), pos["LatitudeDegrees"], pos["LongitudeDegrees"]))
    return pts


def track_from_file(name: str, data: bytes, step_m: float = 8.0, max_points: int = 2000) -> list[list[float]]:
    """The route, slimmed down for drawing: [[lat, lon, metres so far, seconds since the start], ...] with a point
    every ~step_m metres (GPS glitches dropped). Empty for runs without GPS, e.g. on a treadmill. The seconds place
    photos on the route by when they were taken (older saved routes have only the first three)."""
    try:
        pts = _positions(name, data)
    except Exception:
        return []
    out, total, prev = [], 0.0, None
    t0 = pts[0][0] if pts else 0
    for t, lat, lon in pts:
        if prev:
            step = _haversine(prev[1], prev[2], lat, lon)
            dt = t - prev[0]
            if dt <= 0 or step / dt > MAX_SPEED:
                continue
            total += step
        prev = (t, lat, lon)
        if not out or total - out[-1][2] >= step_m:
            out.append([round(lat, 5), round(lon, 5), round(total, 1), round(t - t0)])
    if prev and out and out[-1][2] != round(total, 1):
        out.append([round(prev[1], 5), round(prev[2], 5), round(total, 1), round(prev[0] - t0)])   # always keep the finish
    if len(out) > max_points:
        k = math.ceil(len(out) / max_points)
        out = out[::k] + ([out[-1]] if (len(out) - 1) % k else [])
    return out if len(out) > 1 else []
