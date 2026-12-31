"""The towns, countries and points of interest your runs and walks have been to, for the Places page.

The map is split into squares about 11 km across. For each square your routes touch, OpenStreetMap's public Overpass
service (the one osm.py uses) is asked, once, for its towns and villages and its landmarks, viewpoints and the like. It is
only ever told which square: never a route, a date or which places you passed. Its answers are kept in DATA_DIR/osm, one
file a square, and your routes are matched against them here.

- A town is one you've been to when a route comes within REACH of its centre (further for a city than a village). Where two
  overlap, each part of the route counts for the one it's closer to for its size.
- A point of interest counts when a route passes within NEAR_M of it, or goes inside it (a nature reserve, say).
- A national park counts when a route goes inside it, and an airport when one passes within AIRPORT_M of its edge.
- A route's country is that of the nearest town or village. England, Scotland, Wales and Northern Ireland are told apart.

Map data © OpenStreetMap contributors, under the Open Database Licence.
"""
from __future__ import annotations

import json
import logging
import math
import re
import threading
import time
from collections import Counter, defaultdict

import requests

import garmin_sync
import osm

log = logging.getLogger(__name__)

SQUARES_DIR = garmin_sync.DATA_DIR / "osm"
VERSION = 2                          # of what a square is asked for: a new one fetches them all again, using the old answers until then
LAT, LON = 0.1, 0.15                 # a square's size in degrees: about 11 km by 10 km in Britain
REACH = {"city": 2500, "town": 1500, "village": 600}     # metres from its centre
NEAR_M = 75
AIRPORT_M = 200                      # its roads and paths keep further off
STEP_M = 25                          # a route is checked about this often
GAP_M = 300                          # a longer jump than this is the watch losing GPS or a pause, not a path
THIN_M = 15                          # detail kept in a point of interest's outline
CELL = 0.004                         # degrees: about 400 m, to look only at what's near
PAUSE_S = 20                         # between questions: any faster and the service says "too many requests"
HOLD_S = 30 * 60                     # how long to leave it alone after a failure

# what each point of interest is called, by its OpenStreetMap tags: the first that fits
KINDS = [
    ("building", "cathedral", "Cathedral", "landmark"), ("historic", "castle", "Castle", "landmark"),
    ("historic", "fort", "Fort", "landmark"), ("historic", "abbey", "Abbey", "landmark"),
    ("historic", "manor", "Manor house", "landmark"), ("historic", "city_gate", "City gate", "landmark"),
    ("historic", "citywalls", "City walls", "landmark"), ("historic", "ship", "Historic ship", "landmark"),
    ("historic", "battlefield", "Battlefield", "landmark"), ("historic", "monument", "Monument", "landmark"),
    ("historic", "ruins", "Ruins", "landmark"), ("man_made", "lighthouse", "Lighthouse", "landmark"),
    ("historic", "lighthouse", "Lighthouse", "landmark"), ("man_made", "pier", "Pier", "landmark"),
    ("man_made", "windmill", "Windmill", "landmark"), ("historic", "windmill", "Windmill", "landmark"),
    ("man_made", "watermill", "Watermill", "landmark"), ("historic", "watermill", "Watermill", "landmark"),
    ("historic", "archaeological_site", "Ancient site", "landmark"),
    ("natural", "peak", "Hilltop", "nature"), ("natural", "beach", "Beach", "nature"), ("natural", "arch", "Rock arch", "nature"),
    ("waterway", "waterfall", "Waterfall", "nature"), ("tourism", "viewpoint", "Viewpoint", "nature"),
    ("leisure", "nature_reserve", "Nature reserve", "nature"), ("aeroway", "aerodrome", "Airport", "landmark"), ("tourism", "attraction", "Attraction", "landmark"),
]
# national parks: Britain's are the second sort
PARKS = ["[boundary=national_park]", '[boundary=protected_area][designation~"^national.park$",i]']
# names that say no more than the kind does
_DULL = re.compile(r"^(site of )?(bowl |round |long |disc |bell |saucer )?(barrows?|tumulus|tumuli|cairn|earthworks?|enclosure|ruins?|viewpoint|"
                   r"view ?point|the beach|beach|pier|jetty|pontoon|pill ?box|monument|trig(onometry)? (point|pillar))( \d+)?$", re.I)
# part of somewhere, or an official zone, not a place itself. Checked as routes are matched, so it covers squares already looked up
_PART = re.compile(r"\b(ticket (office|booth|kiosk)|tickets|car park|gift shop|toilets?|entrance|exit|"
                   r"special area of conservation|special protection area|conservation zone|sssi|site of special scientific interest)$", re.I)
_UK = {"GB-ENG": "England", "GB-SCT": "Scotland", "GB-WLS": "Wales", "GB-NIR": "Northern Ireland"}

_filling = threading.Lock()
_hold = {"until": 0.0}
_touched: dict = {}                  # (route, its file's time) -> the squares it touches
_visits: dict = {}                   # the same, and those squares' files' times -> where it went


def _metres(a, b) -> float:
    return math.hypot((b[1] - a[1]) * math.cos(math.radians(a[0])), b[0] - a[0]) * 111_195


# ---------- asking OpenStreetMap ----------
def square(lat: float, lon: float) -> str:
    return f"{math.floor(round(lat / LAT, 6))}_{math.floor(round(lon / LON, 6))}"


def _bounds(sq: str) -> tuple[float, float, float, float]:
    y, x = map(int, sq.split("_"))
    return y * LAT, x * LON, (y + 1) * LAT, (x + 1) * LON


def _query(sq: str) -> str:
    s, w, n, e = _bounds(sq)
    box = f"{s:.4f},{w:.4f},{n:.4f},{e:.4f}"
    # towns a little outside too: a route near the edge may be in one
    more = f"{s - .03:.4f},{w - .045:.4f},{n + .03:.4f},{e + .045:.4f}"
    by_key = defaultdict(list)
    for key, value, *_ in KINDS:
        by_key[key].append(value)
    # attraction=* are the rides and animals inside a theme park or zoo
    pois = "".join(f'nwr[{k}~"^({"|".join(vs)})$"][name][!attraction]({box});' for k, vs in by_key.items())
    # national parks: any with an edge in the square, and any the whole square is inside. Their full outlines are needed
    # to tell inside from outside
    parks = "".join(f"wr{p}[name]({box});rel(pivot.m){p}[name];way(pivot.m){p}[name];" for p in PARKS)
    parks = f"is_in({(s + n) / 2:.4f},{(w + e) / 2:.4f})->.m;({parks});out geom;"
    return (f'[out:json][timeout:60];node[place~"^({"|".join(REACH)})$"][name]({more})->.p;.p out body;.p is_in->.c;'
            '(area.c[admin_level="2"]["ISO3166-1"];area.c["ISO3166-2"~"^GB-(ENG|SCT|WLS|NIR)$"];)->.k;'
            f"foreach.k->.one(.one out tags;node.p(area.one);out ids;);({pois});out geom;{parks}")


def _known(t: dict) -> dict:
    """How well known somewhere is: whether it has a Wikipedia page, and its Wikidata id."""
    return {**({"wp": True} if t.get("wikipedia") else {}), **({"wd": t["wikidata"]} if t.get("wikidata") else {})}


def _read(elements: list[dict], sq: str) -> dict:
    """A square's towns, points of interest and national parks, from Overpass's answer."""
    towns, pois, parks, country = {}, {}, {}, None
    for e in elements:
        t = e.get("tags") or {}
        if e["type"] == "area":                       # followed by the towns in it
            iso = t.get("ISO3166-2")
            country = {"name": _UK.get(iso) or t.get("name:en") or t.get("name"), "part": iso in _UK}
        elif e["type"] == "node" and t.get("place") in REACH:
            towns[e["id"]] = {"id": f"n{e['id']}", "name": t.get("name:en") or t["name"], "kind": t["place"], "at": [e["lat"], e["lon"]], "country": None, **_known(t)}
        elif e["type"] == "node" and not t and country:
            town = towns.get(e["id"])
            if town and (country["part"] or not town["country"]):      # England rather than United Kingdom
                town["country"] = country["name"]
        elif t.get("boundary") == "national_park" or re.fullmatch("national.park", t.get("designation", ""), re.I):
            parks[e["type"], e["id"]] = {"id": f"{e['type'][0]}{e['id']}", "name": t.get("name:en") or t["name"], "kind": "National park", "group": "nature",
                                         **_known(t), "edges": _edges(e, sq)}
        elif kind := next((k for k in KINDS if t.get(k[0]) == k[1]), None):
            name = (t.get("name:en") or t.get("name") or "").strip()
            lines = _lines(e)
            # (a marina's pontoons are piers called "A" and "D / E")
            if re.search(r"[^\W\d_]{3}", name) and lines and not _DULL.match(name):
                same = pois.setdefault((name.lower(), kind[3]), {"id": f"{e['type'][0]}{e['id']}", "name": name, "kind": kind[2], "group": kind[3], "lines": []})
                same.update(_known(t))
                if kind[2] == "Airport":
                    same.update({"near": AIRPORT_M}, **({} if t.get("iata") else {"kind": "Airfield"}))
                same["lines"] += lines                # a castle and its marker, or a wall in 40 pieces, are one place
    return {"v": VERSION, "towns": list(towns.values()), "pois": list(pois.values()), "parks": list(parks.values())}


def _edges(e: dict, sq: str) -> list:
    """The parts of a park's outline needed to tell whether a point in this square is inside it (see _inside): those level with
    the square, and not wholly west of it. A park's whole outline can be thousands of points."""
    s, w, n, _ = _bounds(sq)
    lines = [e.get("geometry")] if e["type"] == "way" else [m.get("geometry") for m in e.get("members", []) if m["type"] == "way"]
    return [[a, b] for line in (_thin(g, 40) for g in lines) for a, b in zip(line, line[1:])
            if max(a[0], b[0]) >= s and min(a[0], b[0]) <= n and max(a[1], b[1]) >= w]


def _lines(e: dict) -> list[dict]:
    """Its shape: points, lines, and (if you can be inside it) outlines."""
    if e["type"] == "node":
        return [{"in": False, "pts": [[e["lat"], e["lon"]]]}]
    if e["type"] == "way":
        pts = _thin(e.get("geometry"))
        return [{"in": len(pts) > 3 and pts[0] == pts[-1], "pts": pts}] if pts else []
    parts = [_thin(m.get("geometry")) for m in e.get("members", []) if m["type"] == "way"]
    area = (e.get("tags") or {}).get("type") in ("multipolygon", "boundary")
    return [{"in": area, "pts": p} for p in parts if p]


def _thin(geometry: list | None, every_m: float = THIN_M) -> list:
    pts = [[round(g["lat"], 5), round(g["lon"], 5)] for g in geometry or [] if g]
    if len(pts) < 3:
        return pts
    out = [pts[0]]
    for q in pts[1:-1]:
        if _metres(out[-1], q) >= every_m:
            out.append(q)
    return out + [pts[-1]]


def _fetch(sq: str) -> None:
    r = requests.post(osm.OVERPASS[0], data={"data": _query(sq)}, headers={"User-Agent": osm.AGENT}, timeout=90)
    r.raise_for_status()
    body = r.json()
    if body.get("remark") or "elements" not in body:       # ran out of time part way: not the whole answer
        raise ValueError(f"OpenStreetMap didn't finish: {body.get('remark')}")
    SQUARES_DIR.mkdir(parents=True, exist_ok=True)
    tmp = SQUARES_DIR / f".{sq}.tmp"
    tmp.write_text(json.dumps(_read(body["elements"], sq), separators=(",", ":")))
    tmp.replace(SQUARES_DIR / f"{sq}.json")


# ---------- your routes ----------
def _track(key: str) -> list:
    """A route's points, about every STEP_M metres."""
    try:
        pts = json.loads((garmin_sync.TRACKS_DIR / f"{key}.json").read_text())
    except (OSError, ValueError):
        return []
    out = [p[:2] for p in pts[:1]]
    for a, b in zip(pts, pts[1:]):
        d = _metres(a, b)
        n = math.ceil(d / STEP_M) if d <= GAP_M else 1
        if n == 1 and d < STEP_M and _metres(out[-1], b) < STEP_M:
            continue
        out += [[a[0] + (b[0] - a[0]) * i / n, a[1] + (b[1] - a[1]) * i / n] for i in range(1, n + 1)]
    return out


def _load(sq: str, current: bool = False) -> dict | None:
    """What's known about a square: an older version's answer will do, unless current."""
    try:
        d = json.loads((SQUARES_DIR / f"{sq}.json").read_text())
        return d if d.get("v") == VERSION or not current else None
    except (OSError, ValueError):
        return None


def _when(path) -> int:
    try:
        return path.stat().st_mtime_ns
    except OSError:
        return 0


def _touches(track: str) -> set[str]:
    """The squares a route touches."""
    at = (track, _when(garmin_sync.TRACKS_DIR / f"{track}.json"))
    if at not in _touched:
        _touched[at] = {square(*p) for p in _track(track)}
    return _touched[at]


def _squares(acts: list[dict]) -> list[str]:
    """Every square your routes touch, the one with the most routes first."""
    n = Counter(s for a in acts if a.get("track") for s in _touches(a["track"]))
    return [s for s, _ in n.most_common()]


def fill(acts: list[dict]) -> int:
    """Ask about squares not asked about yet. Stops at the first failure, leaving the rest for next time. Returns how many
    it fetched."""
    if not ready() or not _filling.acquire(blocking=False):
        return 0
    done = 0
    try:
        for sq in [s for s in _squares(acts) if not _load(s, current=True)]:
            if done:
                time.sleep(PAUSE_S)
            try:
                _fetch(sq)
                done += 1
            except (requests.RequestException, ValueError) as e:
                _hold["until"] = time.time() + HOLD_S
                log.warning("Couldn't look up places: %s. Trying again later", e)
                break
    finally:
        _filling.release()
    if done:
        log.info("Looked up the places in %d map square(s)", done)
    return done


def ready() -> bool:
    """Not leaving OpenStreetMap alone after a failure."""
    return time.time() >= _hold["until"]


def filling() -> bool:
    return _filling.locked()


# ---------- matching ----------
def _to_line(p, pts: list, k: float) -> float:
    """Metres from p to the nearest part of a line (or a single point)."""
    xy = [((q[1] - p[1]) * k, (q[0] - p[0]) * 111_195) for q in pts]
    best = min(math.hypot(*q) for q in xy)
    for (x0, y0), (x1, y1) in zip(xy, xy[1:]):
        dx, dy = x1 - x0, y1 - y0
        if dx or dy:
            t = max(0, min(1, -(x0 * dx + y0 * dy) / (dx * dx + dy * dy)))
            best = min(best, math.hypot(x0 + t * dx, y0 + t * dy))
    return best


def _inside(p, outlines: list) -> bool:
    """Whether p is inside: a line due east from it crosses the outlines an odd number of times (so holes work too)."""
    odd = False
    for pts in outlines:
        for (y0, x0), (y1, x1) in zip(pts, pts[1:]):
            if (y0 > p[0]) != (y1 > p[0]) and p[1] < x0 + (p[0] - y0) * (x1 - x0) / (y1 - y0):
                odd = not odd
    return odd


def _in_park(p, park: dict) -> bool:
    """To the nearest 100 m or so, remembering the answers: most runs use the same few streets, and an outline is long."""
    at = (round(p[0], 3), round(p[1], 3))
    seen = park.setdefault("seen", {})
    if at not in seen:
        seen[at] = _inside(at, park["edges"])
    return seen[at]


def _box(poi: dict) -> tuple:
    ys, xs = zip(*(q for line in poi["lines"] for q in line["pts"]))
    dy = poi.get("near", NEAR_M) / 111_195
    dx = dy / math.cos(math.radians(ys[0]))
    return min(ys) - dy, min(xs) - dx, max(ys) + dy, max(xs) + dx


def _passes(pts: list, poi: dict) -> bool:
    k = 111_195 * math.cos(math.radians(pts[0][0]))
    areas = [line["pts"] for line in poi["lines"] if line["in"]]
    return any(_inside(p, areas) or any(_to_line(p, line["pts"], k) <= poi.get("near", NEAR_M) for line in poi["lines"]) for p in pts)


def _about(x: dict) -> dict:
    return {k: x[k] for k in ("id", "name", "kind", "group", "country", "wp", "wd") if k in x}


def _by_square(pts: list) -> dict:
    out = defaultdict(list)
    for p in pts:
        out[square(*p)].append(p)
    return out


def _visit(key: str, squares: dict) -> dict:
    """Where one route went: {"towns": [...], "pois": [...], "country"}."""
    pts = _track(key)
    cells = defaultdict(list)
    for p in pts:
        cells[int(p[0] // CELL), int(p[1] // CELL)].append(p)
    here = [d for s in {square(*p) for p in pts} if (d := squares(s))]
    towns = {t["id"]: t for d in here for t in d["towns"]}
    pois = {}
    for poi in (x for d in here for x in d["pois"] if not _PART.search(x["name"])):
        s, w, n, e = poi.get("box") or poi.setdefault("box", _box(poi))
        ys, xs = (int(s // CELL), int(n // CELL)), (int(w // CELL), int(e // CELL))
        near = [p for (y, x), ps in cells.items() if ys[0] <= y <= ys[1] and xs[0] <= x <= xs[1]
                for p in ps if s <= p[0] <= n and w <= p[1] <= e]
        if near and _passes(near, poi):
            pois[poi["id"]] = _about(poi)
    rough = pts[::4]                                   # 100 m apart is plenty for a town or a park
    for sq, ps in _by_square(rough).items():           # each square has only the edges that matter to it
        for park in (squares(sq) or {}).get("parks", []):
            if park["id"] not in pois and any(_in_park(p, park) for p in ps):
                pois[park["id"]] = _about(park)
    dist, been = {}, set()
    for p in rough:
        away = {i: _metres(t["at"], p) for i, t in towns.items()}
        dist = {i: min(d, dist.get(i, d)) for i, d in away.items()}
        # each point is in one town at most, the closest for its size: not the next one too, or one across the water
        best = min(away, key=lambda i: away[i] / REACH[towns[i]["kind"]], default=None)
        if best and away[best] <= REACH[towns[best]["kind"]]:
            been.add(best)
    near = min((i for i in dist if towns[i]["country"]), key=dist.get, default=None)
    return {"towns": [_about(towns[i]) for i in towns if i in been],
            "pois": list(pois.values()), "country": towns[near]["country"] if near else None}


def summary(runs: list[dict], walks: list[dict]) -> dict:
    """Everywhere you've been: {"places": [{"id", "name", "kind", "group", "country", "acts": [[key, date], ...]}],
    "countries": the same, "waiting": how many squares haven't been looked up yet}. Oldest activity first in each."""
    acts = sorted(((a.get("start") or "", f"{kind}:{a['id']}", a["track"]) for kind, xs in (("run", runs), ("walk", walks))
                   for a in xs if a.get("track")))
    loaded: dict = {}

    def squares(s):
        if s not in loaded:
            loaded[s] = _load(s)
        return loaded[s]
    places, countries, keep = {}, {}, {}
    for start, key, track in acts:
        at = (track, _when(garmin_sync.TRACKS_DIR / f"{track}.json"), *((s, _when(SQUARES_DIR / f"{s}.json")) for s in sorted(_touches(track))))
        v = keep[at] = _visits.get(at) or _visit(track, squares)
        for x in v["towns"] + v["pois"]:
            # the same thing found from two squares, or mapped twice, is one place
            same = places.setdefault((x["name"].lower(), x.get("group") or "town", x.get("country") or v["country"]),
                                     {"group": "village" if x["kind"] == "village" else "town", "country": v["country"], **x, "acts": []})
            if not same["acts"] or same["acts"][-1][0] != key:
                same["acts"].append([key, start[:10]])
        if v["country"]:
            countries.setdefault(v["country"], {"name": v["country"], "acts": []})["acts"].append([key, start[:10]])
    _visits.clear()
    _visits.update(keep)                               # forget routes and squares that have gone or changed
    return {"places": list(places.values()), "countries": list(countries.values()),
            "waiting": sum(1 for s in _squares([{"track": t} for _, _, t in acts]) if (squares(s) or {}).get("v") != VERSION)}
