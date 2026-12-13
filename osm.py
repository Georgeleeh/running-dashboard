"""Footpaths and streets around a place from OpenStreetMap, as a path network the route planner can use (planner.py),
for when you want route ideas somewhere you haven't run.

They come from OpenStreetMap's public Overpass service. Only a box around a rounded point (to ~100 m) is sent, and
nothing else about you; answers are kept in memory for a while so the same area isn't asked for twice, and a bigger
area answers for a smaller one. The service often takes most of a minute (longer when busy), more than the proxy in
front of the dashboard will wait, so network(wait_s=...) carries on fetching in the background and says to ask again.
Map data © OpenStreetMap contributors, under the Open Database Licence.

Each stretch is given a "runs" score in place of how often you've run it, so the planner prefers footpaths, parks and
quiet streets to busy roads; motorways, private roads and footpaths marked no-foot are left out.
"""
from __future__ import annotations

import math
import threading
import time
from collections import Counter

import requests

# the main server, three goes (it's often briefly "at capacity"). The kumi.systems and private.coffee mirrors were
# dropped in Dec 2026: both answered every query with a database error
OVERPASS = ["https://overpass-api.de/api/interpreter"] * 3
AGENT = "RunLog-dashboard/1.0 (personal running dashboard)"
KEEP_S = 6 * 3600
_cache: dict = {}     # (lat, lon) -> (when, network, radius)
_jobs: dict = {}      # (lat, lon, radius) -> {"thread", "err"}: fetches under way, or just failed
_lock = threading.Lock()

# how much the planner likes each kind of way, on the same scale as runs on a road you've run
LIKE = {"footway": 6, "path": 6, "cycleway": 6, "pedestrian": 6, "track": 5, "bridleway": 5, "living_street": 5,
        "residential": 4, "unclassified": 3, "service": 2, "road": 2, "tertiary": 2, "tertiary_link": 2,
        "steps": 1, "secondary": 1, "secondary_link": 1, "primary": 1, "primary_link": 1}


def _metres(a, b) -> float:
    return math.hypot((b[1] - a[1]) * math.cos(math.radians(a[0])), b[0] - a[0]) * 111_320


def network(at: list[float], radius_m: float, wait_s: float | None = None) -> dict | None:
    """{"segments": [{"id", "pts", "length_m", "runs", "ends"}]} for the ways within about radius_m of at (a square
    box, so a little more at the corners). With wait_s, None if it's still fetching after that long: it carries on in the
    background, so ask again in a few seconds. Raises OSError (or ValueError) if OpenStreetMap can't be reached or
    answers nonsense; the next ask tries again."""
    lat, lon = round(at[0], 3), round(at[1], 3)
    radius = int(math.ceil(radius_m / 500) * 500)
    with _lock:
        hit = _cache.get((lat, lon))
        if hit and time.time() - hit[0] < KEEP_S and hit[2] >= radius:
            return hit[1]
        job = _jobs.get((lat, lon, radius))
        if job and not job["thread"].is_alive():      # one that failed: say so once, then try again next time
            _jobs.pop((lat, lon, radius))
            raise OSError(job["err"])
        if not job:
            job = _jobs[(lat, lon, radius)] = {"err": None}
            job["thread"] = threading.Thread(target=_fetch, args=(lat, lon, radius, job), daemon=True)
            job["thread"].start()
    job["thread"].join(wait_s)
    if job["thread"].is_alive():
        return None
    return network(at, radius_m, wait_s)


def _fetch(lat: float, lon: float, radius: int, job: dict) -> None:
    dy = radius / 111_320
    dx = dy / math.cos(math.radians(lat))
    kinds = "|".join(LIKE)
    # a box, not "around": the same streets, but the server answers it in about two thirds of the time
    query = (f"[out:json][timeout:60][bbox:{lat - dy:.5f},{lon - dx:.5f},{lat + dy:.5f},{lon + dx:.5f}];"
             f'way[highway~"^({kinds})$"][access!~"^(private|no)$"][foot!~"^(no|private)$"][area!=yes]'
             '[service!~"^(driveway|parking_aisle|drive-through)$"];out body geom qt;')
    err = None
    for n, url in enumerate(OVERPASS):
        if n:
            time.sleep(5)
        try:
            r = requests.post(url, data={"data": query}, headers={"User-Agent": AGENT}, timeout=90)
            r.raise_for_status()
            ways = [e for e in r.json().get("elements", []) if e.get("type") == "way" and e.get("geometry")]
            break
        except (requests.RequestException, ValueError) as e:
            err = e
    else:
        job["err"] = str(err)
        return
    net = _build(ways)
    with _lock:
        _cache[(lat, lon)] = (time.time(), net, radius)
        _jobs.pop((lat, lon, radius), None)
        while len(_cache) > 8:
            _cache.pop(min(_cache, key=lambda k: _cache[k][0]))


def _build(ways: list[dict]) -> dict:
    """Split ways at the nodes they share (junctions), so each stretch runs junction to junction."""
    used = Counter(n for w in ways for n in w["nodes"])
    segments = []
    for w in ways:
        nodes, geom = w["nodes"], [[g["lat"], g["lon"]] for g in w["geometry"]]
        if len(nodes) != len(geom):
            continue
        like = LIKE.get(w.get("tags", {}).get("highway"), 2)
        cut = [i for i, n in enumerate(nodes) if i in (0, len(nodes) - 1) or used[n] > 1]
        for k, (a, b) in enumerate(zip(cut, cut[1:])):
            pts = geom[a: b + 1]
            length = sum(_metres(p, q) for p, q in zip(pts, pts[1:]))
            if length < 1:
                continue
            segments.append({"id": f"o{w['id']}-{k}-0", "pts": pts, "length_m": round(length), "runs": like,
                             "ends": [nodes[a], nodes[b]]})
    return {"segments": segments}
