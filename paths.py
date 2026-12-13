"""A network of the paths you run, built from your runs' GPS.

Each run is walked in 20 m steps. A step snaps to an existing point of the network when there's one within 25 m
running the same way along the road (within 40°, either direction); otherwise it becomes a new point. So many runs
along one road, on either pavement and in either direction, collapse into a single line, and a run that turns
somewhere new branches off it. Consecutive points are joined, and each join remembers which runs used it.

Points where paths meet or end are junctions; the chains of points between them are segments ("the seafront from the
pier to the harbour"), each with its length, how many runs used it and when you last did. Nothing is sent anywhere:
this is all worked out from the routes saved on the server.
"""
from __future__ import annotations

import json
import math
from collections import defaultdict
from pathlib import Path

STEP_M = 20         # spacing of the network's points
SNAP_M = 25         # how close a run must pass to an existing point to use it
SAME_WAY = 40       # degrees: how closely a run's direction must match the road's to snap to it
JOIN_M = 35         # branching points this close together are one junction
SPUR_M = 80         # dead ends shorter than this are GPS wobble (at a turnaround or a junction), not a path
LOOP_M = 150        # nor are loops this short
PARALLEL_M = 500    # two short stretches between the same junctions are one path recorded on either side
_cache: dict = {}


class _Grid:
    """Local flat coordinates in metres, and a spatial hash of the network's points."""

    def __init__(self, lat0: float, lon0: float):
        self.lat0, self.lon0, self.k = lat0, lon0, math.cos(math.radians(lat0))
        self.cells: dict[tuple, list[int]] = defaultdict(list)

    def xy(self, lat, lon):
        return (lon - self.lon0) * 111_320 * self.k, (lat - self.lat0) * 111_320

    def latlon(self, x, y):
        return self.lat0 + y / 111_320, self.lon0 + x / (111_320 * self.k)

    def key(self, x, y):
        return int(x // SNAP_M), int(y // SNAP_M)

    def near(self, x, y):
        cx, cy = self.key(x, y)
        for i in (-1, 0, 1):
            for j in (-1, 0, 1):
                yield from self.cells.get((cx + i, cy + j), ())


def _resample(track: list, g: _Grid) -> list[tuple[float, float]]:
    """The run's points every STEP_M metres, in local metres."""
    pts = [g.xy(p[0], p[1]) for p in track]
    out, need = [pts[0]], STEP_M                 # need: metres to go until the next sample
    for (x0, y0), (x1, y1) in zip(pts, pts[1:]):
        d, at = math.hypot(x1 - x0, y1 - y0), 0.0
        while d - at >= need:
            at += need
            out.append((x0 + (x1 - x0) * at / d, y0 + (y1 - y0) * at / d))
            need = STEP_M
        need -= d - at
    return out


def _axis(a, b) -> float:
    """Direction of travel as an axis, 0–180° (a road has one axis whichever way you run it)."""
    return math.degrees(math.atan2(b[0] - a[0], b[1] - a[1])) % 180


def _axis_diff(a: float, b: float) -> float:
    d = abs(a - b) % 180
    return min(d, 180 - d)


def build(runs: list[tuple[str, str]], tracks_dir: Path) -> dict:
    """runs: (track key, start date) pairs. Returns {"segments": [...], "junctions": [...], "runs": {...}} with each
    segment as {"id", "pts": [[lat, lon], ...], "length_m", "runs": n, "last": date, "keys": [...]}, and "runs" giving,
    for each run, the metres of each segment it ran along (once, however many times it passed)."""
    stamp = tuple(runs), max((p.stat().st_mtime for p in tracks_dir.glob("*.json")), default=0)
    if _cache.get("stamp") == stamp:
        return _cache["net"]
    tracks = []
    for key, date in sorted(runs, key=lambda r: r[1] or ""):      # oldest first: the network grows as you did
        try:
            t = json.loads((tracks_dir / f"{key}.json").read_text())
        except (OSError, ValueError):
            continue
        if len(t) >= 2:
            tracks.append((key, date, t))
    if not tracks:
        return {"segments": [], "junctions": [], "runs": {}}
    g = _Grid(tracks[0][2][0][0], tracks[0][2][0][1])
    px, py, pax, pn = [], [], [], []                      # points: position, axis, how many snaps (for averaging)
    edges: dict[tuple, set] = defaultdict(set)            # (a, b) with a < b -> run keys
    last: dict[tuple, str] = {}

    def snap(p, axis):
        best, bd = None, SNAP_M
        for i in g.near(*p):
            d = math.hypot(px[i] - p[0], py[i] - p[1])
            if d < bd and _axis_diff(pax[i], axis) <= SAME_WAY:
                best, bd = i, d
        if best is None:
            best = len(px)
            px.append(p[0]); py.append(p[1]); pax.append(axis); pn.append(1)
            g.cells[g.key(*p)].append(best)
        else:   # nudge the point towards the middle of everyone's line, so it settles on the road's centre
            n = pn[best] = min(pn[best] + 1, 20)
            ox, oy = px[best], py[best]
            px[best] += (p[0] - ox) / n; py[best] += (p[1] - oy) / n
            if g.key(ox, oy) != g.key(px[best], py[best]):
                g.cells[g.key(ox, oy)].remove(best); g.cells[g.key(px[best], py[best])].append(best)
        return best

    for key, date, t in tracks:
        pts = _resample(t, g)
        prev = None
        for i, p in enumerate(pts):
            a, b = pts[max(0, i - 1)], pts[min(len(pts) - 1, i + 1)]
            node = snap(p, _axis(a, b))
            if prev is not None and node != prev:
                e = (min(prev, node), max(prev, node))
                edges[e].add(key)
                last[e] = max(last.get(e, ""), date or "")
            prev = node

    # 1. GPS wobble leaves several branching points round one real junction: merge any within JOIN_M of each other
    nbrs = defaultdict(set)
    for a, b in edges:
        nbrs[a].add(b); nbrs[b].add(a)
    branch = [n for n, s in nbrs.items() if len(s) >= 3]
    parent = {n: n for n in nbrs}

    def find(n):
        while parent[n] != n:
            parent[n] = parent[parent[n]]; n = parent[n]
        return n
    for i, a in enumerate(branch):
        for b in branch[i + 1:]:
            if math.hypot(px[a] - px[b], py[a] - py[b]) <= JOIN_M:
                parent[find(a)] = find(b)
    groups = defaultdict(list)
    for n in nbrs:
        groups[find(n)].append(n)
    for rep, ns in groups.items():
        if len(ns) > 1:
            px[rep] = sum(px[n] for n in ns) / len(ns); py[rep] = sum(py[n] for n in ns) / len(ns)
    merged: dict[tuple, set] = defaultdict(set)
    mlast: dict[tuple, str] = {}
    for (a, b), ks in edges.items():
        a, b = find(a), find(b)
        if a != b:
            e = (min(a, b), max(a, b))
            merged[e] |= ks
    for (a, b), d in last.items():
        e = (min(find(a), find(b)), max(find(a), find(b)))
        if e in merged:
            mlast[e] = max(mlast.get(e, ""), d)
    edges, last = merged, mlast

    # 2. chains of joins between branching points and dead ends become segments
    nbrs = defaultdict(set)
    for a, b in edges:
        nbrs[a].add(b); nbrs[b].add(a)
    stop = {n for n, s in nbrs.items() if len(s) != 2}
    seen, segs = set(), []
    for s in list(stop) or [next(iter(nbrs))]:
        for n in nbrs[s]:
            if (min(s, n), max(s, n)) in seen:
                continue
            chain = [s, n]
            while chain[-1] not in stop and chain[-1] != s:
                c = next((x for x in nbrs[chain[-1]] if x != chain[-2]), None)
                if c is None:
                    break
                chain.append(c)
            es = [(min(a, b), max(a, b)) for a, b in zip(chain, chain[1:])]
            seen.update(es)
            lens = [math.hypot(px[a] - px[b], py[a] - py[b]) for a, b in es]
            # how many runs used it: weighted by length, so a run that only crosses one end barely counts
            runs = sum(len(edges[e]) * l for e, l in zip(es, lens)) / max(1e-9, sum(lens))
            cover = defaultdict(float)                     # run key -> metres of this segment it ran along
            for e, l in zip(es, lens):
                for k in edges[e]:
                    cover[k] += l
            segs.append({"nodes": chain, "length": sum(lens), "runs": runs, "cover": cover,
                         "keys": set().union(*(edges[e] for e in es)), "last": max(last.get(e, "") for e in es)})

    # 3. tidy: drop short dead ends and tiny loops, fold short parallel duplicates into the busier one,
    #    and join segments that meet end to end with nothing else there; repeat until nothing changes
    def tidy(segs):
        changed = True
        while changed:
            changed = False
            ends = defaultdict(list)
            for i, s in enumerate(segs):
                ends[s["nodes"][0]].append(i); ends[s["nodes"][-1]].append(i)
            drop = set()
            for i, s in enumerate(segs):
                a, b = s["nodes"][0], s["nodes"][-1]
                if a == b and s["length"] < LOOP_M:
                    drop.add(i)
                elif s["length"] < SPUR_M and (len(ends[a]) == 1 or len(ends[b]) == 1) and len(ends[a]) + len(ends[b]) > 2:
                    drop.add(i)
            pairs = defaultdict(list)
            for i, s in enumerate(segs):
                if i not in drop and s["nodes"][0] != s["nodes"][-1]:
                    pairs[frozenset((s["nodes"][0], s["nodes"][-1]))].append(i)
            for ids in pairs.values():
                ids = sorted(ids, key=lambda i: -segs[i]["runs"])
                keep = segs[ids[0]]
                for i in ids[1:]:
                    o = segs[i]
                    if o["length"] < PARALLEL_M and max(o["length"], keep["length"]) < 1.6 * min(o["length"], keep["length"]):
                        keep["runs"] += o["runs"]; keep["keys"] |= o["keys"]; keep["last"] = max(keep["last"], o["last"])
                        for k, m in o["cover"].items():   # the other side of the same road: count it as this one
                            keep["cover"][k] = min(keep["length"], max(keep["cover"][k], m * keep["length"] / max(1e-9, o["length"])))
                        drop.add(i)
            if drop:
                segs = [s for i, s in enumerate(segs) if i not in drop]
                changed = True
                continue
            for n, ids in ends.items():
                if len(ids) == 2 and ids[0] != ids[1]:
                    s1, s2 = segs[ids[0]], segs[ids[1]]
                    c1 = s1["nodes"] if s1["nodes"][-1] == n else s1["nodes"][::-1]
                    c2 = s2["nodes"] if s2["nodes"][0] == n else s2["nodes"][::-1]
                    L = s1["length"] + s2["length"]
                    joined = {"nodes": c1 + c2[1:], "length": L,
                              "runs": (s1["runs"] * s1["length"] + s2["runs"] * s2["length"]) / max(1e-9, L),
                              "keys": s1["keys"] | s2["keys"], "last": max(s1["last"], s2["last"]),
                              "cover": defaultdict(float, {k: s1["cover"][k] + s2["cover"][k] for k in s1["cover"].keys() | s2["cover"].keys()})}
                    segs = [s for i, s in enumerate(segs) if i not in ids] + [joined]
                    changed = True
                    break
        return segs
    segs = tidy(segs)

    segments, runs_on = [], defaultdict(dict)       # runs_on: run key -> {segment id: metres of it the run used}
    for s in segs:
        ch = s["nodes"]
        segments.append({"id": f"{ch[0]}-{ch[-1]}-{len(ch)}",
                         "pts": [[round(v, 6) for v in g.latlon(px[i], py[i])] for i in ch],
                         "length_m": round(s["length"]), "runs": max(1, round(s["runs"])),
                         "last": s["last"], "keys": sorted(s["keys"]), "ends": [ch[0], ch[-1]]})
        for k, m in s["cover"].items():
            if m >= 1:
                runs_on[k][segments[-1]["id"]] = round(min(m, s["length"]))
    deg = defaultdict(int)
    for s in segments:
        deg[s["ends"][0]] += 1; deg[s["ends"][1]] += 1
    junctions = [[round(v, 6) for v in g.latlon(px[n], py[n])] for n, d in deg.items() if d >= 3]
    net = {"segments": segments, "junctions": junctions, "runs": dict(runs_on)}
    _cache.update(stamp=stamp, net=net)
    return net
