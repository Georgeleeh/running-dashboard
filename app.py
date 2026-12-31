"""Garmin running dashboard.

    python app.py            # real data (run `python login.py` first)
    python app.py --demo     # fake data, no Garmin account needed

In Docker it runs under gunicorn (`app:app`) and is configured with environment
variables: see config.py.
"""

from __future__ import annotations

import argparse
import gzip
import hashlib
import logging
import os
from concurrent.futures import ThreadPoolExecutor

import hmac
import threading
import time

from flask import Flask, Response, abort, jsonify, redirect, render_template, request, send_file, send_from_directory, session, url_for
from flask.sessions import SecureCookieSessionInterface
from werkzeug.middleware.proxy_fix import ProxyFix

import json
import math
import re
from datetime import datetime, timedelta
from pathlib import Path

import backup
import badges
import config
import efforts
import garmin_sync
import goals
import osm
import paths
import places
import planner
import predictions
import push
import review
import run_notes
import gym
import media
import strength
import strava_import
import strava_sync
import streams

RACES_FILE = config.SETTINGS_DIR / "races.json"
SKIP_FILE = config.SETTINGS_DIR / "skipped.json"     # planned workouts you've said you'll skip

app = Flask(__name__)
app.config["DEMO"] = config.DEMO


@app.url_defaults
def _static_version(endpoint, values):
    """Add ?v=<file's modified time> to static URLs, so browsers and proxy caches fetch new CSS/JS after an update."""
    if endpoint == "static" and "filename" in values and "v" not in values:
        f = Path(app.static_folder) / values["filename"]
        if f.is_file():
            values["v"] = int(f.stat().st_mtime)


# The app's version: the newest of its code files. The page compares it with the copy of the data it saved, so
# after an update it never draws data the new code doesn't expect. (An update restarts the server, so this and the
# caches below start afresh.)
APP_VERSION = str(int(max(f.stat().st_mtime for f in [*Path(__file__).parent.glob("*.py"), *Path(app.static_folder).rglob("*")]
                          if f.is_file())))
_GZIP_TYPES = {"application/json", "text/html", "text/css", "text/javascript", "application/javascript",
               "image/svg+xml", "application/manifest+json"}
_gz_static: dict = {}   # static files, compressed once per version of the file


@app.after_request
def _compress(resp):
    """Gzip text responses (the run data and the page's code shrink by about three quarters), and label data with
    the app's version."""
    if request.path.startswith("/api/"):
        resp.headers["X-App-Version"] = APP_VERSION
    if resp.mimetype not in _GZIP_TYPES or resp.status_code != 200 or "Content-Encoding" in resp.headers:
        return resp
    resp.vary.add("Accept-Encoding")
    if "gzip" not in request.headers.get("Accept-Encoding", ""):
        return resp
    key = (request.path, resp.headers.get("ETag")) if request.path.startswith("/static/") and resp.headers.get("ETag") else None
    body = _gz_static.get(key) if key else None
    if body is None:
        resp.direct_passthrough = False   # static files are sent straight from disk otherwise
        raw = resp.get_data()
        if len(raw) < 1024:
            return resp
        body = gzip.compress(raw, 6)
        if key:
            _gz_static[key] = body
    resp.set_data(body)
    resp.headers["Content-Encoding"] = "gzip"
    return resp


# Worked-out responses (the runs with everything added, predictions) are kept until a data file changes or the day
# does, so opening the app doesn't redo them every time.
_memo: dict = {}


def _data_stamp() -> tuple:
    files = []
    for d in {garmin_sync.DATA_DIR, config.SETTINGS_DIR}:
        try:
            files += [(e.path, e.stat().st_mtime_ns, e.stat().st_size) for e in os.scandir(d)
                      if e.name.endswith(".json") and e.name != HOME_ROUTES_FILE.name and e.is_file()]
        except FileNotFoundError:
            pass
    try:
        files.append((str(garmin_sync.TRACKS_DIR), garmin_sync.TRACKS_DIR.stat().st_mtime_ns))
    except FileNotFoundError:
        pass
    return datetime.now().date().isoformat(), tuple(sorted(files))


_memo_locks: dict = {}


def _memoized(name: str, build, also=None) -> Response:
    with _memo_locks.setdefault(name, threading.Lock()):     # two asking at once: the second waits for the first's
        stamp = _data_stamp(), also    # taken first: a file changing while it's built means it's built again next time
        hit = _memo.get(name)
        if not hit or hit[0] != stamp:
            hit = _memo[name] = (stamp, app.json.dumps(build()))
    return Response(hit[1], mimetype="application/json")


def _warm() -> None:
    """Work out what the app asks for as it opens, so the next time it's opened the answers are ready."""
    if app.config["DEMO"] or not garmin_sync.CACHE_FILE.exists():
        return
    try:
        for name, build in {"runs": _runs, "predictions": _predictions, "goals": _goals, "review": _review}.items():
            _memoized(name, build)
        _places_response()
    except Exception:
        log.exception("Getting the app's data ready failed")


# The plan and Garmin's fitness data go stale (Coach re-plans each day). Opening the app shows what's saved and
# fetches them in the background, so it never waits on Garmin; the page asks again until X-Refreshing goes.
_refreshing = threading.Lock()
_finishing: list = []      # syncs whose background part (see _finish_sync) is still going
_finish_lock = threading.Lock()

# Anything nobody pressed the button for (the sync every SYNC_EVERY_HOURS, and on opening the app) leaves Garmin alone for a
# while after one fails: 10 minutes, or 1 hour, then 2, 4 and up to 8 when it says there have been too many requests.
OPEN_SYNC_AFTER_S = 10 * 60        # opening the app syncs if the last one was longer ago than this
_hold = {"until": 0.0, "limited": 0}


def _sync_worked() -> None:
    _hold.update(until=0.0, limited=0)


def _sync_failed(e: Exception) -> None:
    from garminconnect import GarminConnectTooManyRequestsError
    if isinstance(e, GarminConnectTooManyRequestsError):
        _hold["limited"] += 1
        wait = 3600 * min(8, 2 ** (_hold["limited"] - 1))
    else:
        wait = 600
    _hold["until"] = max(_hold["until"], time.time() + wait)


def _sync_age_s() -> float:
    try:
        return time.time() - datetime.fromisoformat((garmin_sync.load_cache() or {})["synced_at"]).timestamp()
    except (KeyError, ValueError):
        return float("inf")


def _sync_quietly(older_than_s: float) -> bool:
    """A sync nobody's waiting for, unless there's been one since. True if it did one and it worked."""
    with _sync_lock:
        if _sync_age_s() < older_than_s or time.time() < _hold["until"]:
            return False
        try:
            run_sync(quiet=True)
            return True
        except Exception as e:
            _sync_failed(e)
            log.exception("Background sync failed; leaving Garmin alone for %d minutes", (_hold["until"] - time.time()) / 60)
            return False


def _sync_on_opening() -> bool:
    """The app's been opened: check Garmin in the background if it's been a while. True while any sync is going, so the page
    knows to ask again when it's done."""
    if _finishing:
        return True
    if app.config["DEMO"] or not garmin_sync.TOKENSTORE.exists() or time.time() < _hold["until"] or _sync_age_s() < OPEN_SYNC_AFTER_S:
        return False
    job = object()
    _finishing.append(job)

    def work():
        try:
            if _sync_quietly(OPEN_SYNC_AFTER_S):
                log.info("Synced as the app was opened")
        finally:
            _finishing.remove(job)
    threading.Thread(target=work, daemon=True).start()
    return True


def _refresh_in_background() -> bool:
    """Start fetching a stale plan or fitness data; True while that's going."""
    if app.config["DEMO"] or not garmin_sync.TOKENSTORE.exists():
        return False
    if _finishing:
        return True            # a sync is fetching them now
    if not (garmin_sync.plan_stale() or garmin_sync.fitness_stale(12)) or time.time() < _hold["until"]:
        return False
    if not _refreshing.acquire(blocking=False):
        return True

    def work():
        try:
            with _sync_lock:   # after any sync that's going, which may have fetched them already
                if garmin_sync.plan_stale() or garmin_sync.fitness_stale(12):
                    client = garmin_sync.connect()
                    if garmin_sync.plan_stale():
                        garmin_sync.fetch_plan(client)
                        build_home_routes_soon()   # Coach may have changed the distances
                    if garmin_sync.fitness_stale(12):
                        garmin_sync.fetch_fitness(client)
        except Exception as e:
            _sync_failed(e)
            log.exception("Background refresh of the plan and fitness data failed")
        finally:
            _refreshing.release()
    threading.Thread(target=work, daemon=True).start()
    return True


def _refreshing_header(resp: Response) -> Response:
    if _refresh_in_background():
        resp.headers["X-Refreshing"] = "1"
    return resp


log = logging.getLogger(__name__)
logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s: %(message)s")

# One sync at a time: the Sync button and the background schedule share Garmin's rate limits
# and the same cache files.
_sync_lock = threading.Lock()


class _SessionInterface(SecureCookieSessionInterface):
    """Mark the sign-in cookie Secure whenever the page came over HTTPS (e.g. through nginx)."""
    def get_cookie_secure(self, app):
        return request.is_secure


# Behind a reverse proxy, trust its X-Forwarded-Proto/For so HTTPS is detected.
app.wsgi_app = ProxyFix(app.wsgi_app, x_for=1, x_proto=1)
app.session_interface = _SessionInterface()
app.config.update(SESSION_COOKIE_NAME="runlog_session", SESSION_COOKIE_SAMESITE="Lax",
                  SESSION_COOKIE_HTTPONLY=True,
                  PERMANENT_SESSION_LIFETIME=timedelta(days=config.SESSION_DAYS))
if config.PASSWORD:
    app.secret_key = config.secret_key()

OPEN_PATHS = {"/healthz", "/login", "/logout", "/manifest.webmanifest", "/sw.js"}


def _password_tag() -> str:
    """Changes when RUNLOG_PASSWORD changes, so a new password signs every browser out."""
    return hmac.new(app.secret_key.encode(), config.PASSWORD.encode(), "sha256").hexdigest()[:16]


def _password_ok(user: str | None, password: str | None) -> bool:
    return hmac.compare_digest((user or config.USER).encode(), config.USER.encode()) \
        and hmac.compare_digest((password or "").encode(), config.PASSWORD.encode())


@app.before_request
def require_password():
    """Optional sign-in (RUNLOG_PASSWORD). A sign-in is remembered for RUNLOG_SESSION_DAYS."""
    if not config.PASSWORD or request.path in OPEN_PATHS or request.path.startswith("/static/"):
        return None
    if session.get("pw") == _password_tag():
        return None
    auth = request.authorization          # scripts can still use HTTP Basic auth
    if auth and _password_ok(auth.username, auth.password):
        return None
    if request.path.startswith("/api/"):
        return jsonify({"error": "signed out"}), 401
    return redirect(f"/login?next={request.full_path.rstrip('?')}")


def _safe_next(url: str | None) -> str:
    return url if url and url.startswith("/") and not url.startswith("//") else "/"


@app.route("/login", methods=["GET", "POST"])
def login():
    if not config.PASSWORD:
        return redirect("/")
    error = None
    if request.method == "POST":
        if _password_ok(request.form.get("username"), request.form.get("password")):
            session.clear()
            session.permanent = True
            session["pw"] = _password_tag()
            return redirect(_safe_next(request.form.get("next")))
        time.sleep(1)                     # slow down password guessing
        error = "That password isn't right."
    return render_template("login.html", error=error, user=config.USER,
                           next=_safe_next(request.values.get("next")),
                           days=int(config.SESSION_DAYS)), 401 if error else 200


@app.post("/logout")
def logout():
    session.clear()
    return redirect("/login")


@app.get("/healthz")
def healthz():
    return "ok"


@app.get("/")
def index():
    return render_template("index.html", demo=app.config["DEMO"], can_sign_out=bool(config.PASSWORD), app_version=APP_VERSION)


def _with_extras(payload: dict, strava_note: str | None = None) -> dict:
    """Add pace exclusions and Strava titles/descriptions to a Garmin payload."""
    cache = strava_sync.load_cache()
    info = {"connected": strava_sync.is_connected() or bool(cache["activities"]),
            "source": cache.get("source", "api"), "matched": 0, "added": 0, "note": strava_note}
    if info["connected"]:
        info["matched"] = strava_sync.merge_into(payload["runs"], cache)
        extra = strava_sync.strava_only_runs(payload["runs"], cache)
        info["added"] = len(extra)
        payload["runs"] = sorted(payload["runs"] + extra, key=lambda r: r.get("start") or "")
        info["synced_at"] = cache.get("synced_at")
    garmin_sync.apply_efforts(payload["runs"])
    garmin_sync.apply_hr_sources(payload["runs"])
    garmin_sync.apply_pace_exclusions(payload)
    run_notes.apply(payload["runs"])            # your titles, descriptions, tags and shoes
    _attach_tracks(payload["runs"])
    overrides = _race_overrides()
    for r in payload["runs"]:
        r["all_out"], r["all_out_source"] = predictions.all_out_status(r, overrides)
    payload["tag_labels"] = strava_sync.TAG_LABELS
    payload["shoes"] = run_notes.shoe_stats(payload["runs"])
    payload["strength"] = strength.payload(payload.get("strength") if isinstance(payload.get("strength"), list) else [])
    payload["strava"] = info
    media.follow_ids("run", payload["runs"])
    payload["walks"] = _walks(payload.get("walks") or [], cache)
    payload["new_runs"] = run_notes.pending_runs(payload["runs"] + payload["walks"])   # runs and walks to name
    return payload


def _walks(garmin: list[dict], cache: dict) -> list[dict]:
    """Walks and hikes from Garmin, with titles and descriptions from Strava, and those only on Strava (its export)."""
    walks = [dict(w) for w in garmin]
    garmin_sync.apply_hr_sources(walks)
    strava = {"activities": cache.get("walks") or {}}
    strava_sync.merge_into(walks, strava)
    for w in walks:
        w.pop("tags", None); w.pop("strava_gear", None); w.pop("efforts", None)
    extra = [{**w, "name": w["name"] if w["name"] != "Run" else "Walk", "title": w["title"] if w["title"] != "Run" else "Walk"}
             for w in strava_sync.strava_only_runs(walks, strava)]
    for w in extra:
        w.pop("tags", None); w.pop("strava_gear", None); w.pop("efforts", None); w.pop("cadence", None)
    walks = sorted(walks + extra, key=lambda w: w.get("start") or "")
    run_notes.apply(walks, with_shoes=False)     # your titles and descriptions
    _attach_tracks(walks)
    media.follow_ids("walk", walks)
    return walks


def _attach_tracks(runs: list[dict]) -> None:
    """r["track"] = which saved route to draw: the Garmin one, else the one from your Strava export."""
    have = {p.stem for p in garmin_sync.TRACKS_DIR.glob("*.json") if p.stat().st_size > 2}   # "[]" = no GPS
    for r in runs:
        for key in (str(r.get("id")), f"strava-{r.get('strava_id')}"):
            if key in have:
                r["track"] = key
                break


@app.get("/api/tracks/<key>")
def track(key: str):
    """A run's route: [[lat, lon, metres so far], ...]."""
    if not re.fullmatch(r"[A-Za-z0-9_-]{1,40}", key):
        return jsonify({"error": "bad track id"}), 400
    path = garmin_sync.TRACKS_DIR / f"{key}.json"
    if not path.exists():
        return jsonify({"error": "no route for this run"}), 404
    return app.response_class(path.read_text(), mimetype="application/json",
                              headers={"Cache-Control": "private, max-age=86400"})


@app.get("/api/runs/<run_id>/detail")
def run_detail(run_id: str):
    """Pace, heart rate, height, laps and workout steps through one run (streams.py)."""
    if app.config["DEMO"]:
        return jsonify({"error": "The sample runs have no detail to show."}), 404
    run = next((r for r in _all_runs() if str(r.get("id")) == run_id), None)
    if not run:
        return jsonify({"error": "no such run"}), 404
    try:
        floors = garmin_sync.load_fitness(refresh=False).get("hr_zones") or {}
        zones = [floors.get(f"zone{i}Floor") for i in range(1, 6)]
        return jsonify({**streams.get(run), "zones": zones if all(zones) else None})
    except LookupError as e:
        return jsonify({"error": str(e)}), 404
    except Exception:
        log.exception("Fetching a run's detail failed")
        return jsonify({"error": "Couldn't get this run's file from Garmin. Try again in a minute."}), 500


NEAR_START_M = 1200        # places you've started from within this of you are where route ideas start
NEAR_PATHS_M = 1500        # ... else, if you've run this much nearby, they start where you are, on your roads
KNOWN_HERE_M = 3000


@app.post("/api/routes/suggest")
def suggest_routes():
    out, status = _suggest(request.get_json(silent=True) or {})
    return jsonify(out), status


def _suggest(body: dict) -> tuple[dict, int]:
    """Route ideas of about "m" metres (see planner.py). Body: {"m", "seed"?, "at"?: [lat, lon]}; "seed" gives other ideas.
    With "top_up": {"starts": [[lat, lon], ...], "n"}, only OpenStreetMap ideas from those starts (see below).

    Where they start: with "at" (where you are), from up to three places you've often started near there, else from
    where you are on roads you've run if you've run plenty nearby, else from where you are on OpenStreetMap's footpaths
    and streets (osm.py: only a rounded point is sent). Without "at", from where you usually start. Each idea comes
    with the runs you've done that took mostly the same roads."""
    try:
        target, seed = float(body.get("m", 10_000)), int(body.get("seed", 0))
        at = body.get("at")
        at = [float(at[0]), float(at[1])] if at else None
        top = body.get("top_up")
        top = {"starts": [[float(p[0]), float(p[1])] for p in top["starts"][:3]], "n": max(1, min(3, int(top["n"]))),
               "avoid": [[[float(a), float(b)] for a, b in line[:300]] for line in (top.get("avoid") or [])[:3]]} if top else None
    except (TypeError, ValueError, IndexError, KeyError):
        return {"error": "m, seed and at must be numbers"}, 400
    if not 1_000 <= target <= 60_000 or not 0 <= seed <= 50 or (at and not (-90 <= at[0] <= 90 and -180 <= at[1] <= 180)):
        return {"error": "distance must be 1–60 km"}, 400
    cached = None if app.config["DEMO"] else garmin_sync.load_cache()
    runs = [r for r in _with_extras(cached)["runs"] if r.get("track")] if cached else []
    net = _path_network(runs) if runs else {"segments": [], "runs": {}}
    places = planner.starts(tuple(r["track"] for r in runs), garmin_sync.TRACKS_DIR) if runs else []
    plans = []                                    # (where, network, starts), tried in turn till one gives ideas
    if top and top["starts"]:
        at = top["starts"][0]
        plans.append(("osm", None, top["starts"]))
    elif at:
        near = sorted((s for s in places if planner._metres(at, s["at"]) <= NEAR_START_M), key=lambda s: planner._metres(at, s["at"]))
        if near and net["segments"]:
            plans.append(("near", net, [s["at"] for s in near[:3]]))
        elif net["segments"] and planner.near_paths_m(net, at, NEAR_PATHS_M) >= KNOWN_HERE_M:
            plans.append(("here", net, [at]))
        plans.append(("osm", None, [at]))
    elif places and net["segments"]:
        plans.append(("usual", net, [places[0]["at"]]))
    # tried in turn; on your own roads with fewer than three ideas (few runs there yet), OpenStreetMap tops them up
    # ... but fetching OpenStreetMap can take a minute, so the page asks for those separately ("top_up") afterwards
    got, used_where, starts_out, more, osm_err = [], None, [], False, None
    want = top["n"] if top else 3
    for where, use, start_at in plans:
        if where == "osm" and got:
            break
        if use is None:
            try:   # far enough for an out-and-back's turn; the proxy gives up at a minute, so wait at most 30 s
                use = osm.network(at, min(0.4 * target, 6_000) + 300, wait_s=30)
            except (OSError, ValueError) as e:
                app.logger.warning("OpenStreetMap: %s", e)
                osm_err = "Couldn't get the streets near you from OpenStreetMap."
                continue
            if use is None:   # still fetching: the page asks again in a few seconds
                return {"pending": True, "routes": []}, 200
            if not use["segments"]:
                continue
        res = planner.suggest(use, start_at, target, seed=seed, n=want - len(got) + (2 if top else 0))
        if top:   # leave out any that mostly follow the ideas you already have
            res["routes"] = [x for x in res["routes"] if not any(_mostly_along(x["pts"], line) for line in top["avoid"])][:want]
        if not res["routes"]:
            continue
        for s_ in res["routes"]:
            done = [k for k, c in net["runs"].items() if planner.similarity(s_["cover"], c) >= 0.7] if where != "osm" else []
            got.append({k: v for k, v in s_.items() if k != "cover"} | {"runs": done, "osm": where == "osm"})
        used_where = used_where or where
        starts_out = starts_out or start_at
        more = more or res["more"]
    if got:
        return {"where": used_where, "starts": starts_out, "routes": got, "more": more,
                "top_up": bool(at) and used_where != "osm" and len(got) < 3}, 200
    return {"where": plans[-1][0] if plans else "usual", "routes": [], "error": osm_err}, 200


def _mostly_along(pts: list, line: list, within_m: float = 40) -> bool:
    """Whether most (60%+) of a route's points are within within_m of a line's points."""
    if not line:
        return False
    sample = pts[:: max(1, len(pts) // 150)]
    near = sum(any(planner._metres(p, q) <= within_m for q in line) for p in sample)
    return near >= 0.6 * len(sample)


# ---------- route ideas saved ahead from where you usually start ----------
# Planning route ideas takes a few seconds on a Pi (and the phone waits to find where you are first). Ideas from your
# usual start are worked out ahead, for each planned run's distance and the Routes page's distances, and saved; the
# page shows them straight away when you're near that start. Coach re-plans (after a skipped day, say), so they're
# brought up to date whenever the plan or your runs change.
HOME_ROUTES_FILE = garmin_sync.DATA_DIR / "home_routes.json"
HOME_NEAR_M = 2000                  # within this of your usual start, the page uses the saved ideas
ROUTE_CHIP_M = [5000, 8000, 10000, 15000, 21100] + [math.floor(d * 1609.344 + 0.5) for d in (3, 5, 6.2, 10, 13.1)]
_home_building = threading.Lock()


def _home_wanted() -> list[int]:
    """The distances to have ideas for: each planned run still to come (as its pop-up asks: to the nearest 100 m)
    and the Routes page's choices."""
    plan = garmin_sync.load_plan(refresh=False) if garmin_sync.PLAN_FILE.exists() else None
    today = datetime.now().date().isoformat()
    planned = {math.floor(w["est_m"] / 100 + 0.5) * 100 for w in (plan or {}).get("workouts") or []
               if not w.get("rest") and (w.get("date") or "") >= today and (w.get("est_m") or 0) >= 1000}
    return sorted(planned | set(ROUTE_CHIP_M))


def _home_key() -> str:
    """Changes when your routes do (a new run adds roads and starts)."""
    tracks = sorted(f.name for f in garmin_sync.TRACKS_DIR.glob("*.json")) if garmin_sync.TRACKS_DIR.exists() else []
    return f"{len(tracks)}:{hashlib.sha1(chr(10).join(tracks).encode()).hexdigest()[:12]}"


def _load_home_routes() -> dict:
    try:
        return json.loads(HOME_ROUTES_FILE.read_text())
    except (OSError, ValueError):
        return {}


def _home_routes_stale(saved: dict | None = None) -> bool:
    saved = _load_home_routes() if saved is None else saved
    return saved.get("key") != _home_key() or not set(_home_wanted()) <= set(map(int, saved.get("routes", {})))


def _ideas_from(home: list[float], m: int) -> dict | None:
    """What the page would get asking for ideas of m metres at home, topped up from OpenStreetMap the same way."""
    res, _ = _suggest({"m": m, "at": home})
    if res.get("pending") or res.get("error"):
        return None
    if res.get("top_up"):
        avoid = [x["pts"][:: -(-len(x["pts"]) // 300)] for x in res["routes"]]
        for _ in range(40):   # OpenStreetMap may take a minute or two to send the streets
            more, _ = _suggest({"m": m, "top_up": {"starts": res["starts"], "n": 3 - len(res["routes"]), "avoid": avoid}})
            if not more.get("pending"):
                res["routes"] += more.get("routes") or []
                res["topped_up"] = bool(more.get("routes"))
                break
            time.sleep(3)
        res["top_up"] = False
    return res


def build_home_routes() -> None:
    """Bring the saved ideas up to date: all of them again when your runs have changed, else just distances that
    are new to the plan (and drop ones it no longer has)."""
    if app.config["DEMO"] or not _home_building.acquire(blocking=False):
        return
    try:
        cached = garmin_sync.load_cache()
        runs = [r for r in _with_extras(cached)["runs"] if r.get("track")] if cached else []
        home = planner.home(tuple(r["track"] for r in runs), garmin_sync.TRACKS_DIR) if runs else None
        if not home:
            return
        key, wanted, saved = _home_key(), _home_wanted(), _load_home_routes()
        keep = saved.get("routes", {}) if saved.get("key") == key and saved.get("home") == home else {}
        out = {str(m): keep[str(m)] for m in wanted if str(m) in keep}
        t0, new = time.time(), 0
        for m in wanted:
            if str(m) not in out:
                res = _ideas_from(home, m)
                if res:
                    out[str(m)], new = res, new + 1
        garmin_sync._write(HOME_ROUTES_FILE, json.dumps({"home": home, "key": key, "built_at": datetime.now().isoformat(timespec="seconds"),
                                                         "routes": out}, separators=(",", ":")))
        log.info("Saved route ideas from your usual start: %d distances (%d new) in %.1f s", len(out), new, time.time() - t0)
    except Exception:
        log.exception("Saving route ideas from your usual start failed")
    finally:
        _home_building.release()


def build_home_routes_soon() -> None:
    threading.Thread(target=build_home_routes, daemon=True).start()


@app.get("/api/routes/home")
def home_routes():
    """The saved ideas from your usual start: {"home", "near_m", "routes": {metres: ideas}}. X-Refreshing while
    they're being brought up to date (the page asks again)."""
    if app.config["DEMO"]:
        return jsonify({"routes": {}})
    saved = _load_home_routes()
    resp = jsonify({"home": saved.get("home"), "near_m": HOME_NEAR_M, "routes": saved.get("routes", {})})
    if _home_building.locked() or _home_routes_stale(saved):
        build_home_routes_soon()
        resp.headers["X-Refreshing"] = "1"
    return resp


@app.get("/api/paths")
def path_network():
    """The network of paths you run (see paths.py): segments between junctions, with how often you've run each."""
    if app.config["DEMO"]:
        return jsonify({"segments": [], "junctions": []})
    cached = garmin_sync.load_cache()
    if not cached:
        return jsonify({"segments": [], "junctions": []})
    net = _path_network(_with_extras(cached)["runs"])
    return jsonify({"segments": net["segments"], "junctions": net["junctions"]})


def _path_network(runs: list[dict]) -> dict:
    return paths.build([(r["track"], (r.get("start") or "")[:10]) for r in runs if r.get("track")], garmin_sync.TRACKS_DIR)


def _race_overrides() -> dict:
    return json.loads(RACES_FILE.read_text()) if RACES_FILE.exists() else {}


@app.post("/api/runs/<run_id>/notes")
def set_run_notes(run_id: str):
    """Set a run's title, description, tags and shoe. A field set to null goes back to Strava/Garmin."""
    body = request.get_json(silent=True) or {}
    changes = {}
    for k in ("title", "description", "shoe"):
        if k in body:
            if body[k] is not None and not isinstance(body[k], str):
                return jsonify({"error": f"{k} must be text or null"}), 400
            changes[k] = body[k].strip() if isinstance(body[k], str) else None
    if "tags" in body:
        tags = body["tags"]
        if tags is not None and not (isinstance(tags, list) and all(isinstance(t, str) for t in tags)):
            return jsonify({"error": "tags must be a list of text or null"}), 400
        changes["tags"] = sorted({t.strip() for t in tags if t.strip()}) if tags is not None else None
    if changes.get("title") == "":
        changes["title"] = None                # an empty title means "use the original"
    note = run_notes.save_note(run_id, changes)
    run_notes.mark_reviewed(run_id)            # saving from the new-run pop-up (or anywhere) counts as reviewed
    return jsonify({"note": note})


@app.post("/api/runs/<run_id>/reviewed")
def run_reviewed(run_id: str):
    """Take a run out of the new-run pop-up without changing it."""
    run_notes.mark_reviewed(run_id)
    return jsonify({"ok": True})


@app.get("/sw.js")
def service_worker():
    """Offline support. Served from the root (not /static/) so it can look after every page; never cached itself."""
    res = app.send_static_file("sw.js")
    res.headers["Cache-Control"] = "no-cache"
    res.headers["Content-Type"] = "text/javascript; charset=utf-8"
    return res


@app.get("/manifest.webmanifest")
def manifest():
    """Web app manifest, so the dashboard can be added to a phone's home screen as an app."""
    icon = lambda f, size: {"src": url_for("static", filename=f"icons/{f}"), "sizes": size, "type": "image/png"}
    body = {"name": "Run Log", "short_name": "Run Log", "start_url": "/", "scope": "/", "display": "standalone",
            "background_color": "#111213", "theme_color": "#111213",
            "icons": [icon("icon-192.png", "192x192"), icon("icon-512.png", "512x512"),
                      {**icon("icon-512.png", "512x512"), "purpose": "maskable"}]}
    return app.response_class(json.dumps(body), mimetype="application/manifest+json")


@app.post("/api/hevy/import")
def hevy_import():
    """Upload Hevy's workout export (workout_data.csv). Replaces the previous import."""
    f = request.files.get("file")
    if not f:
        return jsonify({"error": "choose your Hevy workout_data.csv file"}), 400
    raw = f.read(20 * 1024 * 1024 + 1)
    if len(raw) > 20 * 1024 * 1024:
        return jsonify({"error": "that file is too big for a Hevy export"}), 400
    try:
        return jsonify(strength.import_text(raw.decode("utf-8-sig"), f.filename or "upload"))
    except (ValueError, UnicodeDecodeError) as e:
        return jsonify({"error": str(e)}), 400


# ---------- photos and videos on runs and gym sessions (media.py) ----------
@app.get("/api/media")
def media_data():
    return jsonify(media.payload())


@app.get("/media/<name>")
def media_file(name: str):
    """A photo, its thumbnail or a video. Names come from their contents, so a file never changes: cache it for good."""
    if not re.fullmatch(r"[0-9a-f]{16}(-t)?\.(jpg|mp4|mov|m4v)", name):
        abort(404)
    resp = send_from_directory(media.MEDIA_DIR, name, max_age=365 * 86400, conditional=True)
    resp.headers["Cache-Control"] = "private, max-age=31536000, immutable"
    return resp


@app.post("/api/media/<key>")
def media_add(key: str):
    files = [(f.filename or "upload", f.read()) for f in request.files.getlist("files")]
    try:
        out = media.add(key, files)
    except ValueError as e:
        return jsonify({"error": str(e)}), 400
    try:                                            # photos that say when or where: onto the route map
        media.auto_pin(key, _photo_place(key))
        out.update(media.payload())
    except Exception:
        log.exception("Pinning photos on %s failed", key)
    return jsonify(out)


@app.post("/api/media/<key>/<mid>/pin")
def media_pin(key: str, mid: str):
    """Put a photo at a spot on the route ({"pin": [lat, lon]}), or off the map ({"pin": null})."""
    try:
        return jsonify(media.set_pin(key, mid, (request.get_json(silent=True) or {}).get("pin")))
    except ValueError as e:
        return jsonify({"error": str(e)}), 400


PIN_NEAR_M = 1000          # a photo's own location counts if it's this close to the route
PIN_SLACK_S = 10 * 60      # taken this long before the start or after the finish: pinned at that end


def _photo_place(key: str):
    """place(entry) for media.auto_pin: where on this run or walk's route a photo was taken."""
    kind, _, aid = key.partition(":")
    if kind not in ("run", "walk") or not garmin_sync.CACHE_FILE.exists():
        return lambda e: None
    acts = _with_extras(garmin_sync.load_cache()).get(kind + "s") or []
    act = next((a for a in acts if str(a.get("id")) == aid), None)
    if not act or not act.get("track"):
        return lambda e: None
    got = {}

    def points(timed: bool) -> list:
        if "pts" not in got:
            got["pts"] = json.loads((garmin_sync.TRACKS_DIR / f"{act['track']}.json").read_text())
        if timed and got["pts"] and len(got["pts"][0]) < 4 and str(act["track"]).isdigit():
            got["pts"] = garmin_sync.refresh_track(act["track"])      # saved before routes kept their times
        return got["pts"]

    def place(e: dict):
        if e.get("gps"):
            lat, lon = e["gps"]
            near = min(efforts._haversine(lat, lon, p[0], p[1]) for p in points(False))
            return [lat, lon] if near <= PIN_NEAR_M else None
        pts = points(True)
        if not pts or len(pts[0]) < 4 or not e.get("taken"):
            return None
        offset = (datetime.fromisoformat(e["taken"]) - datetime.fromisoformat(act["start"].replace(" ", "T")[:19])).total_seconds()
        if not -PIN_SLACK_S <= offset <= pts[-1][3] + PIN_SLACK_S:
            return None                              # not taken on this run
        p = min(pts, key=lambda p: abs(p[3] - offset))
        return [p[0], p[1]]

    return place


@app.delete("/api/media/<key>/<mid>")
def media_remove(key: str, mid: str):
    try:
        return jsonify(media.remove(key, mid))
    except ValueError as e:
        return jsonify({"error": str(e)}), 400


@app.post("/api/media/<key>/<mid>/first")
def media_first(key: str, mid: str):
    try:
        return jsonify(media.move_first(key, mid))
    except ValueError as e:
        return jsonify({"error": str(e)}), 400


@app.post("/api/media-import/strava")
def media_strava_import():
    """Upload a Strava export zip: its photos and videos go onto the runs and gym sessions they belong to."""
    f = request.files.get("file")
    if not f:
        return jsonify({"error": "choose your Strava export zip"}), 400
    def lists():                                   # after the export's walks are in
        p = _with_extras(garmin_sync.load_cache()) if garmin_sync.CACHE_FILE.exists() else {}
        return p.get("runs") or [], (p.get("strength") or {}).get("sessions") or [], p.get("walks") or []
    try:
        return jsonify(media.start_strava_import(f.stream, f.filename or "export.zip", lists, prepare=strava_import.import_walks))
    except ValueError as e:
        return jsonify({"error": str(e)}), 400


@app.get("/api/gym")
def gym_data():
    """Your routines and the exercises you can pick from, for the Workout page."""
    return jsonify(gym.payload())


@app.post("/api/gym/<op>")
def gym_change(op: str):
    """Save or delete a routine or a logged workout, or add your own exercise (gym.apply)."""
    try:
        return jsonify(gym.apply(op, request.get_json(silent=True) or {}))
    except ValueError as e:
        return jsonify({"error": str(e)}), 400


@app.post("/api/shoes")
def add_shoe():
    body = request.get_json(silent=True) or {}
    name = (body.get("name") or "").strip()
    if not name:
        return jsonify({"error": "give the shoe a name"}), 400
    num = lambda k: body.get(k) if isinstance(body.get(k), (int, float)) and body.get(k) >= 0 else None
    return jsonify({"shoe": run_notes.add_shoe(name, brand=(body.get("brand") or ""),
                                               limit_km=num("limit_km"), start_km=num("start_km") or 0)})


@app.post("/api/shoes/<shoe_id>")
def update_shoe(shoe_id: str):
    shoe = run_notes.update_shoe(shoe_id, request.get_json(silent=True) or {})
    return jsonify({"shoe": shoe}) if shoe else (jsonify({"error": "no such shoe"}), 404)


@app.post("/api/runs/<run_id>/all-out")
def set_all_out(run_id: str):
    """Mark a run as an all-out effort (true), not one (false), or back to automatic (null)."""
    value = (request.get_json(silent=True) or {}).get("value")
    if value not in (True, False, None):
        return jsonify({"error": "value must be true, false or null"}), 400
    data = _race_overrides() or {"add": [], "remove": []}
    for key in ("add", "remove"):
        data[key] = [x for x in data.get(key, []) if str(x) != run_id]
    if value is not None:
        data["add" if value else "remove"].append(run_id)
    RACES_FILE.write_text(json.dumps(data, indent=2) + "\n")
    return jsonify({"ok": True})


@app.get("/api/runs")
def runs():
    """Your runs, walks and gym sessions as last synced. If that was a while ago, it also starts a sync in the background."""
    if app.config["DEMO"]:
        return jsonify({**garmin_sync.demo_data(), "strength": strength.demo_payload()})
    if garmin_sync.CACHE_FILE.exists():
        working = _sync_on_opening()    # before it's built: if it finishes meanwhile, the page asks once more
        resp = _memoized("runs", _runs)
        if working:
            resp.headers["X-Refreshing"] = "1"
        return resp
    return sync()


def _runs() -> dict:
    return _with_extras(garmin_sync.load_cache())


@app.get("/api/predictions")
def race_predictions():
    """Race predictions, training paces, easy-pace trend and how they were worked out."""
    if app.config["DEMO"]:
        return jsonify(_predictions())
    if not garmin_sync.CACHE_FILE.exists():
        return jsonify({"error": "No runs yet. Sync first."}), 404
    return _refreshing_header(_memoized("predictions", _predictions))


def _predictions() -> dict:
    if app.config["DEMO"]:
        payload = garmin_sync.demo_data()
        fitness = {}
    else:
        payload = _with_extras(garmin_sync.load_cache())
        fitness = garmin_sync.load_fitness(refresh=False)
    runs = payload["runs"]
    overrides = _race_overrides()
    now = datetime.now()
    result = predictions.predict(runs, now)

    # how the VDOT prediction has moved: month by month over the last 6 months
    history = []
    for months_back in range(6, -1, -1):
        when = now - timedelta(days=30.4 * months_back)
        p = predictions.predict(runs, when)
        history.append({"date": when.strftime("%Y-%m-%d"), **{k: v["vdot"] for k, v in p["predictions"].items()}})

    # backtest: predict each all-out race from data before it, compare with what you ran
    backtest = []
    for r in [r for r in runs if predictions.is_race(r, overrides)]:
        ref = predictions.predict(runs, predictions._date(r))["reference"]
        res = predictions.race_result(r)
        if not ref or not res:
            continue
        d, actual = res
        yours = predictions.all_out_status(r, overrides) == (True, "you")      # you said it was: it counts, however slow
        backtest.append({"id": r["id"], "title": r.get("title") or r.get("name"), "date": r["start"][:10], "distance_m": d,
                         "actual": actual, "vdot": predictions.vdot_time(ref["vdot"], d), "riegel": predictions.riegel(ref, d),
                         "all_out": yours or not predictions.jogged(d, actual, ref)})

    zones = fitness.get("hr_zones") or {}
    hr_ceiling = zones.get("zone4Floor") or (0.8 * max((r.get("max_hr") or 0) for r in runs) or None)
    plan = None
    try:
        plan = garmin_sync.load_plan(refresh=False) if not app.config["DEMO"] else None
    except Exception:
        pass
    until = None
    if plan and plan.get("end") and plan["end"] > now.strftime("%Y-%m-%d"):
        until = min(datetime.strptime(plan["end"], "%Y-%m-%d"), now + timedelta(weeks=26))
    trend = predictions.easy_pace_trend(runs, hr_ceiling, until=until)

    # VDOT week by week (best effort in the 12 weeks before each Sunday), for the Overview trend
    vdot_history = []
    for weeks_back in range(52, -1, -1):
        when = now - timedelta(weeks=weeks_back)
        ref = predictions.best_reference(runs, when)
        if ref:
            vdot_history.append([when.strftime("%Y-%m-%d"), round(ref["vdot"], 2)])

    return {
        **result,
        "history": history,
        "vdot_history": vdot_history,
        "fitness": {k: fitness.get(k) for k in ("vo2max", "rhr", "hrv", "hrv_now", "fitness_age", "fitness_age_history", "sex", "fetched_at")},
        "backtest": backtest,
        "garmin": fitness.get("race_predictions"),
        "garmin_history": fitness.get("race_history"),
        "hr_ceiling": hr_ceiling,
        "easy_ids": [r["id"] for r in runs if predictions.is_easy(r, hr_ceiling)],
        "easy_trend": trend,
        "race_day": plan.get("end") if plan else None,
    }


@app.get("/api/plan")
def plan():
    """Active training plan and this week's suggested workouts (null when none)."""
    if app.config["DEMO"]:
        return jsonify({"plan": None})
    try:
        return _refreshing_header(jsonify({"plan": garmin_sync.load_plan(refresh=False), "skipped": _skipped(),
                                           "earlier": _earlier_this_week()}))
    except Exception as e:
        log.exception("Fetching training plan failed")
        return jsonify({"plan": None, "error": str(e)})


@app.get("/api/goals")
def goals_list():
    """Your running goals in order, each with the run that hit it (if one has)."""
    return _memoized("goals", _goals)


def _goals() -> dict:
    return {"goals": goals.status(_all_runs())}


@app.post("/api/goals/<op>")
def goals_change(op: str):
    if op not in ("add", "update", "remove"):
        abort(404)
    try:
        goals.change(op, request.get_json(silent=True) or {})
    except ValueError as e:
        return jsonify({"error": str(e)}), 400
    return jsonify({"goals": goals.status(_all_runs())})


def _all_runs() -> list[dict]:
    return (garmin_sync.demo_data() if app.config["DEMO"] else _with_extras(garmin_sync.load_cache() or {"runs": []}))["runs"]


@app.get("/api/review")
def review_years():
    """Your years of running, counted from your first run: those finished (with a review ready) and the current one."""
    return _memoized("review", _review)


def _review():
    return review.years(_all_runs())


@app.get("/api/places")
def places_been():
    """The towns, countries and points of interest you've run and walked to. Anywhere new is looked up in the background."""
    if app.config["DEMO"] or not garmin_sync.CACHE_FILE.exists():
        return jsonify({"places": [], "countries": [], "waiting": 0})
    resp = _places_response()
    if resp.get_json()["waiting"] and places.ready():
        _find_places_soon()
        resp.headers["X-Refreshing"] = "1"
    return resp


def _places_response() -> Response:
    try:
        stamp = places.SQUARES_DIR.stat().st_mtime_ns       # a square looked up since
    except FileNotFoundError:
        stamp = 0
    return _memoized("places", _places, stamp)


def _places() -> dict:
    p = _runs()
    return places.summary(p["runs"], p["walks"])


def _find_places_soon() -> None:
    """Look up the places in any map square your routes have just reached (places.py), without holding anything up."""
    def go():
        try:
            p = _runs()
            if places.fill(p["runs"] + p["walks"]):
                _places_response()
        except Exception:
            log.exception("Looking up places failed")
    if places.ready() and not places.filling():
        threading.Thread(target=go, daemon=True).start()


@app.get("/api/badges")
def badges_kept():
    """Where you've put your badges, and those you said no to (badges.py)."""
    return jsonify({"badges": {} if app.config["DEMO"] else badges.load()})


@app.post("/api/badges")
def badges_change():
    try:
        return jsonify({"badges": badges.change((request.get_json(silent=True) or {}).get("changes"))})
    except json.JSONDecodeError:
        raise                                          # the saved file is damaged: that's ours, not a bad request
    except ValueError as e:
        return jsonify({"error": str(e)}), 400


@app.get("/api/review/<int:n>/places")
def review_places(n: int):
    """Every route of one of those years, grouped by place, for its map page."""
    runs = _all_runs()
    year = next((y for y in review.years(runs)["years"] if y["n"] == n), None)
    if not year:
        return jsonify({"error": "no such year"}), 404
    return jsonify(review.places(runs, year["start"], year["end"]))


@app.post("/api/push")
def push_state():
    """The key to subscribe with, and whether the browser whose endpoint is sent is subscribed."""
    if not push.available():
        return jsonify({"available": False})
    endpoint = (request.get_json(silent=True) or {}).get("endpoint")
    return jsonify({"available": True, "key": push.public_key(), "subscribed": push.subscribed(endpoint)})


@app.post("/api/push/subscribe")
def push_subscribe():
    body = request.get_json(silent=True) or {}
    try:
        # the site's own address is the contact push services ask for
        push.subscribe(body.get("sub"), request.host_url.rstrip("/"), str(body.get("device") or ""))
    except ValueError as e:
        return jsonify({"error": str(e)}), 400
    return jsonify({"subscribed": True})


@app.post("/api/push/unsubscribe")
def push_unsubscribe():
    push.unsubscribe(str((request.get_json(silent=True) or {}).get("endpoint") or ""))
    return jsonify({"subscribed": False})


@app.post("/api/push/test")
def push_test():
    endpoint = (request.get_json(silent=True) or {}).get("endpoint")
    sent = push.notify("Run Log", "Notifications are on. You'll hear from Run Log when your year in review is ready.",
                       url="/#/more", only=endpoint)
    return jsonify({"sent": sent}), (200 if sent else 502)


@app.get("/api/backup")
def backup_state():
    return jsonify({"available": False} if app.config["DEMO"] else backup.status())


@app.get("/backup/download")
def backup_download():
    """Everything in one zip, photos included, to keep somewhere other than the server."""
    if app.config["DEMO"]:
        abort(404)
    f, size = backup.download()
    resp = send_file(f, mimetype="application/zip", as_attachment=True, download_name=f"runlog-{datetime.now().date().isoformat()}.zip")
    resp.content_length = size
    resp.headers["Cache-Control"] = "no-store"
    return resp


def _review_loop() -> None:
    """Once an hour: is a year of running just finished? Then its review is ready, and your phone hears about it."""
    time.sleep(90)
    while True:
        try:
            review.check(_all_runs())
        except Exception:
            log.exception("Year in review check failed")
        time.sleep(3600)


def _earlier_this_week() -> list[dict]:
    """What Coach had planned for the days of this week (from Monday) that have gone: Coach only lists today
    onwards, so these come from the plan history saved at each sync (its latest version of each day)."""
    today = datetime.now().date()
    monday = (today - timedelta(days=today.weekday())).isoformat()
    hist = garmin_sync.load_plan_history()
    return [hist[d][-1] for d in sorted(hist) if monday <= d < today.isoformat() and hist[d]]


def _skipped() -> list[str]:
    """Workouts marked as skipped, as "YYYY-MM-DD|workout name" (Coach may move or rename a workout,
    and then it's a new workout and no longer skipped)."""
    return json.loads(SKIP_FILE.read_text()) if SKIP_FILE.exists() else []


@app.post("/api/plan/skip")
def set_skip():
    """Mark a planned workout as one you'll skip (skip: true) or will do after all (false)."""
    body = request.get_json(silent=True) or {}
    day, name, skip = body.get("date"), body.get("name"), body.get("skip")
    if not (isinstance(day, str) and len(day) == 10 and isinstance(name, str) and isinstance(skip, bool)):
        return jsonify({"error": "need date (YYYY-MM-DD), name and skip (true/false)"}), 400
    key = f"{day}|{name}"
    cutoff = (datetime.now() - timedelta(days=28)).date().isoformat()   # forget old weeks
    keys = [k for k in _skipped() if k != key and k[:10] >= cutoff]
    if skip:
        keys.append(key)
    SKIP_FILE.write_text(json.dumps(sorted(keys), indent=1) + "\n")
    return jsonify({"skipped": sorted(keys)})


@app.post("/api/sync")
def sync():
    if app.config["DEMO"]:
        return jsonify({**garmin_sync.demo_data(), "strength": strength.demo_payload()})
    with _sync_lock:
        try:
            resp = jsonify(run_sync())
            resp.headers["X-Refreshing"] = "1"      # the rest is on its way: see _finish_sync
            return resp
        except Exception as e:  # surface a readable error in the UI
            _sync_failed(e)
            log.exception("Garmin sync failed")
            return jsonify({"error": str(e)}), 502


@app.get("/api/sync")
def sync_state():
    """Is the background part of a sync still going? The page asks after a sync, and fetches its data again when it's done."""
    return jsonify({"working": bool(_finishing)})


def run_sync(quiet: bool = False) -> dict:
    """Fetch what you're waiting to see: your runs, walks and gym sessions, and the training plan, side by side with one
    sign-in. Call under _sync_lock. The rest takes longer and carries on in the background (_finish_sync).
    quiet: nobody pressed Sync, so the plan (several requests) is only fetched if it's stale or there's a new run."""
    old = garmin_sync.load_cache() or {}
    old_ids = {str(r["id"]) for r in old.get("runs", [])}
    # walks only count as new once a sync has kept walks before (else every past walk would be "new")
    old_walks = {str(w["id"]) for w in old.get("walks", [])} if "walks" in old else None
    client = garmin_sync.connect()
    with ThreadPoolExecutor(max_workers=1) as pool:
        plan = None if quiet and not garmin_sync.plan_stale() else pool.submit(garmin_sync.fetch_plan, client)
        payload = garmin_sync.sync_from_garmin(client=client)
        if not plan and {str(r["id"]) for r in payload["runs"]} - old_ids:
            plan = pool.submit(garmin_sync.fetch_plan, client)     # Coach adapts the week as you train
        try:
            if plan:
                plan.result()
        except Exception:
            log.exception("Fetching the training plan failed")
    note = None
    # Once you've imported a Strava export, Sync leaves Strava alone (the API app is inactive
    # without a Strava subscription). Delete data/strava.json to go back to the API.
    if strava_sync.is_connected() and strava_sync.load_cache().get("source") != "export":
        try:  # Strava is optional: a failure here shouldn't hide the Garmin data
            note = strava_sync.sync_from_strava().get("note")
        except Exception as e:
            log.exception("Strava sync failed")
            note = f"Strava sync failed: {e}"
    payload = _with_extras(payload, note)
    # Runs this sync found for the first time go in the "new run" pop-up, with the workout they were for.
    added = run_notes.queue_new_runs(old_ids, [r for r in payload["runs"] if r.get("source") != "strava"],
                                     garmin_sync.load_plan_history())
    if old_walks is not None:
        added += run_notes.queue_new_runs(old_walks, [w for w in payload.get("walks") or [] if w.get("source") != "strava"], {})
    if added:
        log.info("Sync found %d new run(s) or walk(s): %s", len(added), ", ".join(added))
    payload["new_runs"] = run_notes.pending_runs(payload["runs"] + (payload.get("walks") or []))
    # Garmin's fitness data (VO2max, race predictions…) only moves after a run, so it's fetched when there's a new one,
    # or every 6 hours
    fitness = bool({str(r["id"]) for r in payload["runs"]} - old_ids) or garmin_sync.fitness_stale(6)
    _sync_worked()
    job = object()
    _finishing.append(job)
    threading.Thread(target=_finish_sync, args=(job, client, list(payload["runs"]), list(payload.get("walks") or []), fitness), daemon=True).start()
    return payload


def _finish_sync(job, client, runs: list[dict], walks: list[dict], fitness: bool) -> None:
    """The slower part of a sync, after your runs are on screen: fitness data, then each new run's file from Garmin (best
    efforts, map and analysis), new walks' maps and which heart rate sensor each used, then whether a goal's been hit."""
    def step(what, fn, *args):
        try:
            return fn(*args)
        except Exception:
            log.exception("%s failed", what)
    try:
        with _finish_lock:
            started = time.time()
            with ThreadPoolExecutor(max_workers=1) as pool:
                if fitness:
                    pool.submit(step, "Fetching the fitness data", garmin_sync.fetch_fitness, client)
                step("Fetching best efforts", lambda: garmin_sync.fetch_efforts(runs, client=client))
                step("Fetching walk routes", lambda: garmin_sync.fetch_walk_tracks(walks, client=client))
                step("Looking up heart rate sensors", lambda: garmin_sync.fetch_hr_sources(runs + walks, client=client))
            hit = step("Checking goals", lambda: goals.check(_all_runs()))    # your phone hears about one a run has just hit
            if hit:
                log.info("Goal hit: %s", ", ".join(hit))
            log.info("Sync's background part took %.1f s", time.time() - started)
            _warm()
    finally:
        _finishing.remove(job)
    build_home_routes_soon()   # new runs or a re-plan: saved route ideas brought up to date
    _find_places_soon()


def _scheduled_sync_loop(hours: float) -> None:
    """Background sync every `hours`, counted from the last sync of any kind."""
    interval = hours * 3600
    time.sleep(60)
    while True:
        try:
            if garmin_sync.TOKENSTORE.exists() and _sync_quietly(interval - 60):
                log.info("Scheduled sync done")
            wait = max(interval - _sync_age_s(), _hold["until"] - time.time())
        except Exception:
            log.exception("Scheduled sync failed")
            wait = interval
        time.sleep(min(interval, max(60, wait)))


def start_scheduler() -> None:
    if not app.config["DEMO"]:
        threading.Thread(target=_warm, daemon=True).start()
        threading.Thread(target=_review_loop, daemon=True).start()
        threading.Thread(target=backup.loop, daemon=True).start()
    if config.SYNC_EVERY_HOURS > 0 and not app.config["DEMO"]:
        log.info("Syncing from Garmin every %s hours", config.SYNC_EVERY_HOURS)
        threading.Thread(target=_scheduled_sync_loop, args=(config.SYNC_EVERY_HOURS,), daemon=True).start()


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--demo", action="store_true", help="use generated sample data")
    parser.add_argument("--port", type=int, default=5050)
    parser.add_argument("--host", default="127.0.0.1",
                        help="address to listen on (default: this computer only; 0.0.0.0 = your whole network)")
    args = parser.parse_args()
    app.config["DEMO"] = args.demo or config.DEMO
    if args.host != "127.0.0.1" and not config.PASSWORD:
        log.warning("Listening on %s with no RUNLOG_PASSWORD: anyone who can reach it can see your data", args.host)
    start_scheduler()
    app.run(host=args.host, port=args.port, debug=False)
else:
    start_scheduler()   # under gunicorn
