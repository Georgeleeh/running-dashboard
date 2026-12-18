"""Strava: OAuth tokens, syncing run titles/descriptions, and matching them to Garmin runs.

Strava is only used for the things you write there (title + description). All the
numbers still come from Garmin.
"""

from __future__ import annotations

import json
import os
import re
import time
from datetime import datetime, timedelta, timezone
from pathlib import Path

import requests

import config

TOKEN_FILE = config.STRAVA_TOKENS
DATA_DIR = config.DATA_DIR
CACHE_FILE = DATA_DIR / "strava.json"

AUTH_URL = "https://www.strava.com/oauth/authorize"
TOKEN_URL = "https://www.strava.com/oauth/token"
API = "https://www.strava.com/api/v3"
RUN_SPORTS = {"Run", "TrailRun", "VirtualRun"}

MATCH_WINDOW_S = 180      # start times must agree within 3 minutes
MATCH_DIST_TOL = 0.15     # ...and distances within 15% (treadmill/GPS differences)
EXACT_START_S = 10        # starts this close are the same run whatever the distances say


class StravaRateLimited(Exception):
    pass


# ---------------- tokens ----------------

def is_connected() -> bool:
    return TOKEN_FILE.exists()


def save_tokens(tok: dict) -> None:
    TOKEN_FILE.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    TOKEN_FILE.write_text(json.dumps(tok, indent=1))
    TOKEN_FILE.chmod(0o600)


def exchange_code(client_id: str, client_secret: str, code: str) -> dict:
    r = requests.post(TOKEN_URL, data={
        "client_id": client_id, "client_secret": client_secret,
        "code": code, "grant_type": "authorization_code"}, timeout=30)
    r.raise_for_status()
    body = r.json()
    tok = {"client_id": client_id, "client_secret": client_secret,
           "access_token": body["access_token"], "refresh_token": body["refresh_token"],
           "expires_at": body["expires_at"],
           "athlete": f'{body.get("athlete", {}).get("firstname", "")} {body.get("athlete", {}).get("lastname", "")}'.strip()}
    save_tokens(tok)
    return tok


def _access_token() -> str:
    if not TOKEN_FILE.exists():
        raise RuntimeError("Strava isn't connected. Run `python strava_login.py` first.")
    tok = json.loads(TOKEN_FILE.read_text())
    if tok["expires_at"] - 120 < time.time():  # Strava access tokens last 6 hours
        r = requests.post(TOKEN_URL, data={
            "client_id": tok["client_id"], "client_secret": tok["client_secret"],
            "grant_type": "refresh_token", "refresh_token": tok["refresh_token"]}, timeout=30)
        r.raise_for_status()
        body = r.json()
        tok.update(access_token=body["access_token"], refresh_token=body["refresh_token"],
                   expires_at=body["expires_at"])
        save_tokens(tok)
    return tok["access_token"]


def _get(session: requests.Session, path: str, **params):
    r = session.get(f"{API}{path}", params=params, timeout=30)
    if r.status_code == 429:
        raise StravaRateLimited("Strava rate limit reached")
    r.raise_for_status()
    return r.json()


# ---------------- sync ----------------

def load_cache() -> dict:
    if CACHE_FILE.exists():
        return json.loads(CACHE_FILE.read_text())
    return {"synced_at": None, "activities": {}}


def _save_cache(cache: dict) -> None:
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    CACHE_FILE.write_text(json.dumps(cache, indent=1))


# Strava's run type ("Run type" on the activity: Race, Long Run, Workout). The export lists them as tags.
WORKOUT_TYPES = {1: "race", 2: "long_run", 3: "workout"}
TAG_LABELS = {"race": "Race", "long_run": "Long run", "workout": "Workout", "easy": "Easy run", "recovery": "Recovery"}
# "easy" isn't a Strava run type: it can only be set in the dashboard.


def clean_tags(raw: str) -> list[str]:
    """'running|race' -> ['race']. 'running' is just the default run type, so it's dropped."""
    return [t for t in (x.strip().lower() for x in raw.split("|")) if t and t != "running"]


def sync_from_strava(days: int = 365) -> dict:
    """List runs, then fetch descriptions for any we haven't seen yet.

    Strava's list endpoint has titles but not descriptions, so each new run costs one
    extra request. If the rate limit (about 100 reads per 15 min) is hit we keep what we
    have; the next sync picks up where this one stopped.
    """
    cache = load_cache()
    acts: dict = cache["activities"]
    s = requests.Session()
    s.headers["Authorization"] = f"Bearer {_access_token()}"
    after = int((datetime.now(timezone.utc) - timedelta(days=days)).timestamp())

    pending_note = None
    try:
        page = 1
        while True:
            batch = _get(s, "/athlete/activities", after=after, per_page=200, page=page)
            for a in batch:
                if a.get("sport_type", a.get("type")) not in RUN_SPORTS:
                    continue
                key = str(a["id"])
                prev = acts.get(key, {})
                acts[key] = {
                    "id": a["id"], "name": a.get("name") or "",
                    "start_utc": a["start_date"],               # "2026-05-25T17:35:53Z"
                    "start_local": a["start_date_local"],        # local time, misleading "Z"
                    "distance_m": a.get("distance") or 0.0,
                    "tags": [WORKOUT_TYPES[a["workout_type"]]] if a.get("workout_type") in WORKOUT_TYPES else [],
                    # description is kept from the cache unless the title changed
                    "description": prev.get("description") if prev.get("name") == a.get("name") else None,
                    "has_description": prev.get("has_description", False) if prev.get("name") == a.get("name") else False,
                }
            if len(batch) < 200:
                break
            page += 1

        for key, a in sorted(acts.items(), key=lambda kv: kv[1]["start_utc"], reverse=True):
            if a["has_description"]:
                continue
            detail = _get(s, f"/activities/{a['id']}")
            a["description"] = (detail.get("description") or "").strip()
            a["has_description"] = True
    except StravaRateLimited:
        left = sum(1 for a in acts.values() if not a["has_description"])
        pending_note = f"Strava rate limit reached; {left} descriptions still to fetch. Sync again in ~15 minutes."
    finally:
        cache["synced_at"] = datetime.now().isoformat(timespec="seconds")
        _save_cache(cache)

    cache["note"] = pending_note
    return cache


# ---------------- matching ----------------

def _parse(ts: str | None, fmt_local: bool = False) -> datetime | None:
    if not ts:
        return None
    ts = ts.replace("Z", "").replace("T", " ")
    try:
        return datetime.strptime(ts[:19], "%Y-%m-%d %H:%M:%S")
    except ValueError:
        return None


_MENTION = re.compile(r"\[strava://\w+/\d+(?:/\d+)?\]")


def clean_text(s: str | None) -> str:
    """Strava's export writes a tagged friend as "[strava://athletes/123/11]Name": keep the name."""
    return _MENTION.sub("", s or "")


def merge_into(runs: list[dict], strava: dict | None = None) -> int:
    """Attach Strava title/description to Garmin runs, matching on start time + distance.

    Uses UTC start times when the Garmin cache has them, otherwise local times.
    Returns the number of runs matched.
    """
    strava = strava if strava is not None else load_cache()
    acts = list(strava.get("activities", {}).values())
    used: set = set()
    matched = 0
    for r in runs:
        use_utc = bool(r.get("start_gmt"))
        g_start = _parse(r.get("start_gmt") if use_utc else r.get("start"))
        if not g_start:
            continue
        best, best_dt = None, MATCH_WINDOW_S + 1
        for a in acts:
            if a["id"] in used:
                continue
            s_start = _parse(a["start_utc"] if use_utc else a["start_local"])
            if not s_start:
                continue
            dt = abs((s_start - g_start).total_seconds())
            if dt > MATCH_WINDOW_S:
                continue
            gd, sd = r.get("distance_m") or 0, a.get("distance_m") or 0
            if dt > EXACT_START_S and gd and sd and abs(gd - sd) / max(gd, sd) > MATCH_DIST_TOL:
                continue
            if dt < best_dt:
                best, best_dt = a, dt
        if best:
            used.add(best["id"])
            r["strava_id"] = best["id"]
            r["strava_distance_m"] = best.get("distance_m")
            if best.get("efforts") and not r.get("efforts"):
                r["efforts"] = best["efforts"]
            if best.get("name"):
                r["title"] = best["name"]
            if best.get("description"):
                r["description"] = clean_text(best["description"])
            if "tags" in best:
                r["tags"] = best["tags"]
            if best.get("gear"):
                r["strava_gear"] = best["gear"]
            matched += 1
    return matched


def strava_only_runs(runs: list[dict], strava: dict | None = None) -> list[dict]:
    """Strava runs with no Garmin twin, shaped like Garmin runs (call after merge_into).

    Only export entries carry full stats (moving time etc.), so API-only entries are skipped.
    Heart rate and other watch data are filled in only if Strava has them.
    """
    strava = strava if strava is not None else load_cache()
    used = {r.get("strava_id") for r in runs}
    out = []
    for a in strava.get("activities", {}).values():
        if a["id"] in used or not a.get("moving_s") or not a.get("start_local"):
            continue
        out.append({
            "id": f"strava-{a['id']}",
            "name": a["name"] or "Run", "title": a["name"] or "Run",
            "description": clean_text(a.get("description")),
            **({"tags": a["tags"]} if "tags" in a else {}),
            "type": a.get("type", "running"),
            "start": a["start_local"].replace("T", " ")[:19],
            "start_gmt": a["start_utc"].replace("T", " ").replace("Z", "")[:19],
            "distance_m": a.get("distance_m") or 0.0,
            "duration_s": a["moving_s"],
            "elevation_m": a.get("elevation_m") or 0.0,
            "avg_hr": a.get("avg_hr"), "max_hr": a.get("max_hr"),
            "calories": a.get("calories"), "cadence": a.get("cadence"),
            "manual": False,
            "efforts": a.get("efforts") or {},
            "strava_id": a["id"],
            "strava_gear": a.get("gear"),
            "source": "strava",
        })
    return out
