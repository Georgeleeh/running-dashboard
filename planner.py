"""Suggest routes of a given distance from a network of paths: the paths you run (paths.py), or, somewhere you haven't
run, the footpaths and streets from OpenStreetMap (osm.py).

Routes start and finish at the starts given (see app.py: places you often start near where you are, else where you
are, else where you usually start). Thousands of candidates are tried from each: walks out along the paths, picking
roads you run often (or footpaths and quiet streets) more readily and tending to keep going the same way, that either
turn back the way they came at the right distance (an out-and-back, turning part way along a stretch if need be) or
come back along the most familiar way (a loop). Each candidate is scored on how much of it is on roads you know well
(or paths and quiet streets) and how close it is to the distance, with loops that repeat a lot of road marked down.
The best few that share no more than MAX_SHARED of their roads with each other are suggested, so you never get three
versions of the same road.
"""
from __future__ import annotations

import heapq
import json
import math
import random
from collections import defaultdict
from pathlib import Path

TRIES = 3000         # candidate walks per request, shared between the starts
FIT = 0.06           # a suggestion is within 6% of the distance asked for
MAX_SHARED = 0.5     # suggestions share at most this much of their roads with each other
START_M = 200        # runs starting within this of each other start from the same place
_cache: dict = {}


def _metres(a, b) -> float:
    return math.hypot((b[1] - a[1]) * math.cos(math.radians(a[0])), b[0] - a[0]) * 111_320


def _bearing(a, b) -> float:
    return math.degrees(math.atan2((b[1] - a[1]) * math.cos(math.radians(a[0])), b[0] - a[0])) % 360


def starts(runs: tuple[str, ...], tracks_dir: Path) -> list[dict]:
    """The places you start runs: [{"at": [lat, lon], "runs": n}], busiest first. Starts within 200 m are one place."""
    if _cache.get("starts_key") == runs:
        return _cache["starts"]
    pts = []
    for k in runs:
        try:
            t = json.loads((tracks_dir / f"{k}.json").read_text())
        except (OSError, ValueError):
            continue
        if t:
            pts.append(t[0][:2])
    # the start with most others within START_M, with those others, is a place; then the next from what's left. So the
    # top and bottom of a hill, a few hundred metres apart, stay two places
    left, out = list(pts), []
    while left:
        seed = max(left, key=lambda p: sum(_metres(p, q) <= START_M for q in left))
        group = [q for q in left if _metres(seed, q) <= START_M]
        left = [q for q in left if _metres(seed, q) > START_M]
        out.append({"at": [sum(p[0] for p in group) / len(group), sum(p[1] for p in group) / len(group)], "runs": len(group)})
    out.sort(key=lambda s: -s["runs"])
    _cache["starts_key"], _cache["starts"] = runs, out
    return out


def home(runs: tuple[str, ...], tracks_dir: Path) -> list[float] | None:
    """Where you usually start: the busiest of your starts."""
    s = starts(runs, tracks_dir)
    return s[0]["at"] if s else None


def near_paths_m(net: dict, at: list[float], radius_m: float) -> float:
    """Metres of the network within radius_m of a point (roughly: segments with a point in range count in full)."""
    return sum(s["length_m"] for s in net["segments"] if any(_metres(at, p) <= radius_m for p in s["pts"][::4] + [s["pts"][-1]]))


class _Graph:
    """The path network as a graph: junctions joined by segments, with the start spliced into its nearest segment."""

    def __init__(self, net: dict, start: list[float]):
        self.segs = []                    # [{"pts", "len", "runs", "id", "ends"}]
        self.adj = defaultdict(list)      # node -> [(seg index, other node)]
        best = (float("inf"), None, None)
        for s in net["segments"]:
            for i, p in enumerate(s["pts"]):
                d = _metres(start, p)
                if d < best[0]:
                    best = (d, s, i)
        self.start_gap = best[0]
        _, cut, at = best
        for s in net["segments"]:
            a, b = s["ends"]
            if s is cut and 0 < at < len(s["pts"]) - 1:      # split the segment at the start
                self._add(s["pts"][: at + 1], a, "S", s["runs"], f"{s['id']}a")
                self._add(s["pts"][at:], "S", b, s["runs"], f"{s['id']}b")
            else:
                self._add(s["pts"], a, b, s["runs"], s["id"])
        self.start = "S" if "S" in self.adj else (cut["ends"][0] if at == 0 else cut["ends"][1])
        self.start_pt = cut["pts"][at]

    def _add(self, pts, a, b, runs, sid):
        length = sum(_metres(p, q) for p, q in zip(pts, pts[1:]))
        if length < 1:
            return
        i = len(self.segs)
        k = min(len(pts) - 1, 3)          # direction of travel ~ the first and last few points
        self.segs.append({"pts": pts, "len": length, "runs": runs, "id": sid, "ends": (a, b),
                          "out": (_bearing(pts[0], pts[k]), _bearing(pts[-1], pts[-1 - k])),     # leaving a, leaving b
                          "arrive": (_bearing(pts[-1 - k], pts[-1]), _bearing(pts[k], pts[0]))})  # reaching b, reaching a
        self.adj[a].append((i, b))
        if a != b:
            self.adj[b].append((i, a))

    def leave(self, i: int, frm) -> float:
        s = self.segs[i]
        return s["out"][0] if s["ends"][0] == frm else s["out"][1]

    def arrive(self, i: int, frm) -> float:
        s = self.segs[i]
        return s["arrive"][0] if s["ends"][0] == frm else s["arrive"][1]

    def cost(self, i: int) -> float:
        """Metres, made dearer on roads you rarely run (or busy roads), so the way back prefers better ones."""
        r = self.segs[i]["runs"]
        return self.segs[i]["len"] * (1.0 if r >= 3 else 1.4 if r == 2 else 2.0)

    def way_home(self):
        """Dijkstra from the start: for each node, the next segment towards the start and the metres left."""
        dist, nxt, metres = {self.start: 0.0}, {}, {self.start: 0.0}
        q = [(0.0, 0, self.start)]
        n = 0
        while q:
            d, _, u = heapq.heappop(q)
            if d > dist.get(u, float("inf")):
                continue
            for i, v in self.adj[u]:
                nd = d + self.cost(i)
                if nd < dist.get(v, float("inf")):
                    dist[v], nxt[v], metres[v] = nd, (i, u), metres[u] + self.segs[i]["len"]
                    n += 1
                    heapq.heappush(q, (nd, n, v))
        return nxt, metres


def _piece_pts(g: _Graph, i: int, frm, frac: float = 1.0) -> list:
    """Segment i's points walking from node frm, stopping frac of the way along."""
    s = g.segs[i]
    pts = s["pts"] if s["ends"][0] == frm else s["pts"][::-1]
    if frac >= 1:
        return pts
    want, out, done = s["len"] * frac, [pts[0]], 0.0
    for p, q in zip(pts, pts[1:]):
        d = _metres(p, q)
        if done + d >= want:
            t = (want - done) / max(d, 1e-9)
            out.append([p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t])
            return out
        done += d
        out.append(q)
    return out


def _candidates(g: _Graph, target: float, rng: random.Random, tries: int):
    nxt, home_m = g.way_home()
    lo, hi = target * (1 - FIT), target * (1 + FIT)
    for _ in range(tries):
        node, walked, steps, used, head = g.start, 0.0, [], set(), None
        while True:
            opts = [(i, v) for i, v in g.adj[node] if i not in used and v in home_m]
            # an out-and-back: turn somewhere along one of the next stretches, at half the distance
            # (only if the way out so far is fairly direct: retracing a wander round the block makes an odd run)
            direct = walked <= 1.3 * home_m[node] + 200
            for i, v in opts:
                if direct and walked < target / 2 <= walked + g.segs[i]["len"]:
                    frac = (target / 2 - walked) / g.segs[i]["len"]
                    yield "out and back", steps + [(i, node, frac)]
                    break
            # a loop: come back the most familiar way from here, if that makes the distance
            if steps and node != g.start and lo <= walked + home_m[node] <= hi:
                back, n = [], node
                while n != g.start:
                    i, n2 = nxt[n]
                    back.append((i, n, 1.0)); n = n2
                yield "loop", steps + back
            elif steps and node == g.start and lo <= walked <= hi:
                yield "loop", list(steps)
            opts = [(i, v) for i, v in opts if walked + g.segs[i]["len"] + home_m[v] <= hi]
            if not opts:
                break
            # better roads more readily, and keeping on the way you're going rather than turning back on yourself
            def weight(i):
                w = math.log(2 + g.segs[i]["runs"]) ** 2
                if head is not None:
                    turn = math.radians(abs((g.leave(i, node) - head + 180) % 360 - 180))
                    w *= 0.15 + (1 + math.cos(turn)) / 2
                return w * rng.random()
            ws = [weight(i) for i, _ in opts]
            i, v = opts[max(range(len(opts)), key=ws.__getitem__)]
            used.add(i); steps.append((i, node, 1.0)); walked += g.segs[i]["len"]
            head = g.arrive(i, node); node = v


def _score(g: _Graph, kind: str, steps: list, target: float) -> dict:
    cover, total = defaultdict(float), 0.0
    for i, _, frac in steps:
        m = g.segs[i]["len"] * frac
        total += m
        cover[g.segs[i]["id"]] = min(g.segs[i]["len"], cover[g.segs[i]["id"]] + m)
    if kind == "out and back":
        total *= 2
    runs = {g.segs[i]["id"]: g.segs[i]["runs"] for i, _, _ in steps}
    road = sum(cover.values())
    known = sum(m for s, m in cover.items() if runs[s] >= 3) / max(1.0, road)
    liked = sum(m * min(runs[s], 10) / 10 for s, m in cover.items()) / max(1.0, road)
    repeat = 0.0 if kind == "out and back" else max(0.0, 1 - road / max(1.0, total))
    if kind == "loop" and repeat > 0.35:
        kind = "lollipop"                     # out along a stretch, round a loop, and back the same way
    score = liked + 0.5 * known - 0.6 * repeat - 2 * abs(total / target - 1)
    if kind == "out and back":   # one that heads out, rather than wandering round the streets before turning
        i, frm, frac = steps[-1]
        reach = _metres(g.start_pt, _piece_pts(g, i, frm, frac)[-1]) / (total / 2)
        score -= 0.8 * max(0.0, 1 - reach / 0.7)
    return {"kind": kind, "distance_m": total, "cover": dict(cover), "road_m": road, "known": known, "score": score}


def similarity(a: dict, b: dict) -> float:
    """Share of road two routes ({segment: metres}) have in common, of the one with more."""
    common = sum(min(m, b[s]) for s, m in a.items() if s in b)
    return common / max(1.0, sum(a.values()), sum(b.values()))


def _base_id(s: str) -> str:
    return s[:-1] if s.endswith(("a", "b")) and s[:-1].count("-") == 2 else s


def suggest(net: dict, start_at: list[list[float]], target_m: float, n: int = 3, seed: int = 0) -> dict:
    """Up to n routes of about target_m metres, each from one of the starts: {"routes": [{"kind", "distance_m", "pts",
    "known", "cover", "start"}], "more"}, most recommended first."""
    key = (id(net), tuple(map(tuple, start_at)), round(target_m))
    if _cache.get("key") != key:
        graphs = [_Graph(net, s) for s in start_at]
        rng = random.Random(round(target_m))
        seen, cands = set(), []
        for gi, g in enumerate(graphs):
            for kind, steps in _candidates(g, target_m, rng, TRIES // len(graphs)):
                sig = (gi, kind, tuple(sorted({i for i, _, _ in steps})))
                if sig in seen:
                    continue
                seen.add(sig)
                c = _score(g, kind, steps, target_m)
                c["steps"], c["g"] = steps, gi
                cands.append(c)
        cands.sort(key=lambda c: -c["score"])
        _cache.update(key=key, graphs=graphs, cands=cands, rounds=[])
    graphs, cands, rounds = _cache["graphs"], _cache["cands"], _cache["rounds"]
    # "other ideas" (seed 1, 2, ...): each set avoids the roads of the sets before it, till there are no more to show
    while len(rounds) <= seed + 1:   # one ahead, to know whether there are more
        before = [c for rd in rounds for c in rd]
        rd = _pick([c for c in cands if all(similarity(c["cover"], b["cover"]) <= MAX_SHARED for b in before)], n)
        if not rd:
            break
        rounds.append(rd)
    picked = rounds[seed % len(rounds)] if rounds else []
    out = []
    for c in picked:
        g, pts = graphs[c["g"]], []
        for i, frm, frac in c["steps"]:
            pts += _piece_pts(g, i, frm, frac)[(1 if pts else 0):]
        if c["kind"] == "out and back":
            pts += pts[-2::-1]
        out.append({"kind": c["kind"], "distance_m": round(c["distance_m"]), "known": round(c["known"], 2),
                    "pts": [[round(p[0], 6), round(p[1], 6)] for p in pts], "start": c["g"],
                    "cover": {_base_id(s): round(m) for s, m in c["cover"].items()}})
    return {"routes": out, "more": seed + 1 < len(rounds)}


def _pick(cands: list[dict], n: int) -> list[dict]:
    """The best of each kind first (a loop, an out-and-back, ...), so you get a choice of shapes, then the best of the
    rest; each sharing no more than MAX_SHARED of its roads with those already picked. Best first."""
    picked: list[dict] = []
    ok = lambda c: c not in picked and all(similarity(c["cover"], p["cover"]) <= MAX_SHARED for p in picked)
    for kind in ("loop", "out and back", "lollipop"):
        c = next((c for c in cands if c["kind"] == kind and ok(c)), None)
        if c and len(picked) < n:
            picked.append(c)
    for c in cands:
        if len(picked) == n:
            break
        if ok(c):
            picked.append(c)
    return sorted(picked, key=lambda c: -c["score"])
