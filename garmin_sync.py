"""Fetch running activities from Garmin Connect and cache them locally."""

from __future__ import annotations

import json
import math
import os
import random
import threading
from concurrent.futures import ThreadPoolExecutor
from datetime import date, datetime, timedelta
from pathlib import Path

import config

TOKENSTORE = config.GARMIN_TOKENS
DATA_DIR = config.DATA_DIR
CACHE_FILE = DATA_DIR / "runs.json"
PACE_EXCLUDE_FILE = config.SETTINGS_DIR / "pace_exclude.json"
EFFORTS_FILE = DATA_DIR / "garmin_efforts.json"   # best efforts by Garmin activity id
PLAN_FILE = DATA_DIR / "plan.json"                 # active training plan + this week's workouts
PLAN_HISTORY_FILE = DATA_DIR / "plan_history.json" # past weeks' workouts by date (Coach only shows this week)
TRACKS_DIR = DATA_DIR / "tracks"                    # one GPS route per run, for the map ([] = no GPS)
FITNESS_FILE = DATA_DIR / "garmin_fitness.json"    # Garmin's race predictions + heart-rate zones

FULL_EVERY = timedelta(days=7)   # a sync fetches the last RECENT_DAYS; the whole year again once a week
RECENT_DAYS = 30                  # (catches runs edited or deleted on Garmin since)


def _write(path: Path, text: str) -> None:
    """Write a file in one go (a temp file, then renamed), so a page load or another step reading it during a
    sync never sees half of it."""
    tmp = path.with_name(f".{path.name}.{os.getpid()}.{threading.get_ident()}.tmp")
    tmp.write_text(text)
    os.replace(tmp, path)


def connect():
    """A signed-in Garmin client, from the saved tokens. Sign in once and share it: each sign-in is a round trip."""
    from garminconnect import Garmin  # imported lazily so demo mode needs no login

    if not TOKENSTORE.exists():
        raise RuntimeError("Not signed in yet. Run `python login.py` in a terminal first.")
    client = Garmin()
    client.login(str(TOKENSTORE))  # loads + refreshes tokens; no password needed
    return client


RUN_TYPES = {"running", "trail_running", "treadmill_running", "track_running",
             "indoor_running", "street_running", "virtual_run", "ultra_run"}


def _slim(a: dict) -> dict:
    """Keep only the fields the dashboard uses."""
    return {
        "id": a.get("activityId"),
        "name": a.get("activityName") or "Run",
        "type": (a.get("activityType") or {}).get("typeKey", "running"),
        "start": a.get("startTimeLocal"),            # "YYYY-MM-DD HH:MM:SS"
        "start_gmt": a.get("startTimeGMT"),          # used to match Strava activities
        "distance_m": a.get("distance") or 0.0,
        "duration_s": a.get("movingDuration") or a.get("duration") or 0.0,
        "elevation_m": a.get("elevationGain") or 0.0,
        "avg_hr": a.get("averageHR"),
        "max_hr": a.get("maxHR"),
        "calories": a.get("calories"),
        "cadence": a.get("averageRunningCadenceInStepsPerMinute"),
        "manual": bool(a.get("manualActivity")),
    }


WALK_TYPES = {"walking", "casual_walking", "speed_walking", "hiking", "indoor_walking", "treadmill_walking"}


def _slim_walk(a: dict) -> dict:
    """A walk or hike: the same as a run, plus steps and the time stopped (a hike's breaks count)."""
    return {**_slim(a), "name": a.get("activityName") or "Walk", "type": (a.get("activityType") or {}).get("typeKey", "walking"),
            "cadence": None, "steps": a.get("steps"), "elapsed_s": a.get("elapsedDuration") or a.get("duration") or 0.0}


STRENGTH_TYPES = {"strength_training", "fitness_equipment"}   # fitness_equipment = what Hevy itself posts to Garmin


def _slim_strength(a: dict) -> dict:
    """A gym session as Garmin saw it: time, heart rate and effort (no sets unless logged on the watch)."""
    return {
        "id": a.get("activityId"),
        "name": a.get("activityName") or "Strength",
        "type": (a.get("activityType") or {}).get("typeKey"),
        "start": a.get("startTimeLocal"),
        "duration_s": a.get("elapsedDuration") or a.get("duration") or 0.0,
        "moving_s": a.get("movingDuration") or a.get("duration") or 0.0,
        "avg_hr": a.get("averageHR"),
        "max_hr": a.get("maxHR"),
        "calories": a.get("calories"),
        "te_aerobic": a.get("aerobicTrainingEffect"),
        "te_anaerobic": a.get("anaerobicTrainingEffect"),
        "zones_s": [a.get(f"hrTimeInZone_{i}") or 0 for i in range(1, 6)] if a.get("averageHR") else None,
        "intensity_min": (a.get("moderateIntensityMinutes") or 0) + 2 * (a.get("vigorousIntensityMinutes") or 0),
        "sets": a.get("activeSets") or a.get("totalSets"),
        "manual": bool(a.get("manualActivity")),
    }


def _activities_since(client, since: str, today: str, limit: int) -> list[dict]:
    """Every activity from `since` on, in one request for your newest `limit`. The library's own search by date asks for
    20 at a time, one page after another, so it's only for when there are more than that."""
    newest = client.get_activities(0, limit)
    if len(newest) >= limit and (newest[-1].get("startTimeLocal") or "")[:10] >= since:
        return client.get_activities_by_date(since, today)
    return [a for a in newest if (a.get("startTimeLocal") or "")[:10] >= since]


def sync_from_garmin(days: int = 365, client=None, full: bool | None = None) -> dict:
    """Pull runs and strength activities using saved tokens; write and return the cache.

    Normally only the last RECENT_DAYS are fetched and merged into the saved year (a year takes several times
    longer to fetch); the whole `days` are fetched when there's no cache yet, or once every FULL_EVERY."""
    client = client or connect()
    old = load_cache() or {}
    if full is None and old and "walks" not in old:
        full = True                       # saved before walks were kept: fetch the year once to find them
    if full is None:
        try:
            full = datetime.now() - datetime.fromisoformat(old["full_at"]) >= FULL_EVERY
        except (KeyError, ValueError, TypeError):
            full = True
    today = date.today().isoformat()
    first = (date.today() - timedelta(days=days)).isoformat()
    since = first if full else (date.today() - timedelta(days=RECENT_DAYS)).isoformat()
    activities = _activities_since(client, since, today, 1000 if full else 100)
    fresh_runs = [_slim(a) for a in activities if (a.get("activityType") or {}).get("typeKey") in RUN_TYPES]
    fresh_strength = [_slim_strength(a) for a in activities if (a.get("activityType") or {}).get("typeKey") in STRENGTH_TYPES]
    fresh_walks = [_slim_walk(a) for a in activities if (a.get("activityType") or {}).get("typeKey") in WALK_TYPES]
    # older than the window: keep what was saved (within the year)
    kept = lambda xs: [] if full else [x for x in xs if first <= (x.get("start") or "")[:10] < since]
    runs = sorted(kept(old.get("runs") or []) + fresh_runs, key=lambda r: r["start"] or "")
    strength = sorted(kept(old.get("strength") or []) + fresh_strength, key=lambda a: a["start"] or "")
    walks = sorted(kept(old.get("walks") or []) + fresh_walks, key=lambda a: a["start"] or "")

    now = datetime.now().isoformat(timespec="seconds")
    payload = {
        "athlete": client.get_full_name() or old.get("athlete"),
        "synced_at": now,
        "full_at": now if full else old.get("full_at"),
        "source": "garmin",
        "runs": runs,
        "strength": strength,
        "walks": walks,
    }
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    _write(CACHE_FILE, json.dumps(payload, indent=1))
    return payload


def apply_pace_exclusions(payload: dict) -> dict:
    """Flag runs listed in pace_exclude.json so the UI leaves them out of pace stats."""
    ids: set = set()
    if PACE_EXCLUDE_FILE.exists():
        ids = {str(i) for i in json.loads(PACE_EXCLUDE_FILE.read_text()).get("ids", [])}
    for r in payload.get("runs", []):
        r["pace_excluded"] = str(r.get("id")) in ids
    return payload


def load_efforts() -> dict:
    return json.loads(EFFORTS_FILE.read_text()) if EFFORTS_FILE.exists() else {}


def save_track(key: str, points: list) -> None:
    TRACKS_DIR.mkdir(parents=True, exist_ok=True)
    (TRACKS_DIR / f"{key}.json").write_text(json.dumps(points, separators=(",", ":")))


def has_track_file(key: str) -> bool:
    return (TRACKS_DIR / f"{key}.json").exists()


def fetch_efforts(runs: list[dict], limit: int = 60, client=None) -> int:
    """Download the original file for runs with no best efforts or route yet, and work them out.

    Capped per sync to stay polite to Garmin; the rest are picked up on later syncs (newest first).
    Returns how many runs were processed.
    """
    import io
    import zipfile
    from garminconnect import Garmin
    import efforts
    import streams

    cache = load_efforts()
    todo = [r for r in runs if r.get("source") != "strava" and (r.get("distance_m") or 0) >= 1000
            and ((not r.get("efforts") and str(r["id"]) not in cache) or not has_track_file(str(r["id"])))][-limit:]
    if not todo:
        return 0
    client = client or connect()
    for r in todo:
        try:
            raw = client.download_activity(str(r["id"]), dl_fmt=Garmin.ActivityDownloadFormat.ORIGINAL)
            with zipfile.ZipFile(io.BytesIO(raw)) as z:
                name = next(n for n in z.namelist() if n.lower().endswith((".fit", ".gpx", ".tcx")))
                data = z.read(name)
                if not r.get("efforts") and str(r["id"]) not in cache:
                    cache[str(r["id"])] = efforts.efforts_from_file(name, data, r.get("distance_m"))
                save_track(str(r["id"]), efforts.track_from_file(name, data))
            try:                                 # its pace, heart rate and laps, for Run analysis (else fetched when opened)
                streams.save(str(r["id"]), streams.from_file(name, data, r.get("distance_m")))
            except Exception:
                pass
        except Exception:
            cache.setdefault(str(r["id"]), {})   # don't retry a file that can't be read
            save_track(str(r["id"]), [])
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    _write(EFFORTS_FILE, json.dumps(cache))
    return len(todo)


def fetch_walk_tracks(walks: list[dict], limit: int = 30, client=None) -> int:
    """The route of each walk or hike that has none yet, from its original file, for its map."""
    todo = [w for w in walks if not w.get("manual") and (w.get("distance_m") or 0) >= 200 and not has_track_file(str(w["id"]))][-limit:]
    if not todo:
        return 0
    client = client or connect()
    for w in todo:
        try:
            refresh_track(str(w["id"]), client)
        except Exception:
            save_track(str(w["id"]), [])           # don't retry a file that can't be read
    return len(todo)


def refresh_track(activity_id: str, client=None) -> list:
    """Download an activity's original file from Garmin and save its route, times included. Returns the points."""
    import io
    import zipfile
    from garminconnect import Garmin
    import efforts

    client = client or connect()
    raw = client.download_activity(str(activity_id), dl_fmt=Garmin.ActivityDownloadFormat.ORIGINAL)
    with zipfile.ZipFile(io.BytesIO(raw)) as z:
        name = next(n for n in z.namelist() if n.lower().endswith((".fit", ".gpx", ".tcx")))
        pts = efforts.track_from_file(name, z.read(name))
    save_track(str(activity_id), pts)
    return pts


def apply_efforts(runs: list[dict]) -> None:
    """Prefer efforts worked out from Garmin's own file over the Strava copy."""
    cache = load_efforts()
    for r in runs:
        e = cache.get(str(r["id"]))
        if e:
            r["efforts"] = e


STEP_LABELS = {"warmup": "Warm up", "cooldown": "Cool down", "interval": "Run", "recovery": "Recover",
               "rest": "Rest", "repeat": "Repeat", "other": "Other", "main": "Run"}


def _typical_speed(days: int = 28) -> float:
    """Your average speed (m/s) over recent runs; used when a step has no pace target."""
    cache = load_cache() or {"runs": []}
    since = (date.today() - timedelta(days=days)).isoformat()
    recent = [r for r in cache["runs"] if (r.get("start") or "") >= since and r.get("duration_s")] or cache["runs"]
    dist = sum(r.get("distance_m") or 0 for r in recent)
    secs = sum(r.get("duration_s") or 0 for r in recent)
    return dist / secs if secs else 2.5   # 2.5 m/s = 6:40/km


def _simplify_steps(steps: list[dict], typical: float) -> list[dict]:
    """Garmin workout steps -> what the dashboard shows, with distance/time estimates.

    Pace targets come as a speed range in m/s; estimates use the middle of the range,
    or your typical pace when the step has no pace target.
    """
    out = []
    for st in sorted(steps or [], key=lambda x: x.get("stepOrder") or 0):
        kind = (st.get("stepType") or {}).get("stepTypeKey") or "other"
        if st.get("type") == "RepeatGroupDTO" or kind == "repeat":
            children = _simplify_steps(st.get("workoutSteps") or [], typical)
            n = int(st.get("numberOfIterations") or st.get("endConditionValue") or 1)
            est_m = n * sum(c["est_m"] or 0 for c in children)
            est_s = n * sum(c["est_s"] or 0 for c in children)
            out.append({"kind": "repeat", "label": f"Repeat {n}×", "times": n, "steps": children,
                        "est_m": est_m or None, "est_s": est_s or None,
                        "skip_last_rest": bool(st.get("skipLastRestStep"))})
            continue
        cond = (st.get("endCondition") or {}).get("conditionTypeKey")
        val = st.get("endConditionValue")
        target = (st.get("targetType") or {}).get("workoutTargetTypeKey")
        fast = slow = None
        if target in ("pace.zone", "speed.zone") and st.get("targetValueOne") and st.get("targetValueTwo"):
            fast, slow = sorted([st["targetValueOne"], st["targetValueTwo"]], reverse=True)   # m/s
        # Run at the average pace of the range (the speed at its middle pace, as shown on the dashboard).
        speed = 2 / (1 / fast + 1 / slow) if fast else typical
        secs = metres = None
        if cond == "time" and val:
            secs, metres = float(val), float(val) * speed
        elif cond == "distance" and val:
            metres, secs = float(val), float(val) / speed
        hr = None
        if target == "heart.rate.zone":
            lo, hi = st.get("targetValueOne"), st.get("targetValueTwo")
            hr = f"{int(lo)}–{int(hi)} bpm" if lo and hi and lo > 30 else (f"HR zone {st.get('zoneNumber')}" if st.get("zoneNumber") else "heart rate")
        out.append({
            "kind": kind, "label": STEP_LABELS.get(kind, kind.replace("_", " ").title()),
            "end": cond if cond in ("time", "distance") else "open",   # open = press lap to finish
            "seconds": float(val) if cond == "time" and val else None,
            "metres": float(val) if cond == "distance" and val else None,
            "fast": fast, "slow": slow, "hr": hr,
            "est_m": metres, "est_s": secs, "estimated_from": "target" if fast else "typical",
            "note": st.get("description") or "",
        })
    return out


def _workout_steps(client, uuid: str, typical: float) -> dict | None:
    """Steps of one Garmin Coach workout (the call behind Garmin Connect's workout page)."""
    full = client.connectapi(f"{client.garmin_connect_workout_service_url}/fbt-adaptive/{uuid}")
    steps = []
    for seg in sorted(full.get("workoutSegments") or [], key=lambda x: x.get("segmentOrder") or 0):
        steps += _simplify_steps(seg.get("workoutSteps") or [], typical)
    # Garmin leaves the recovery after the final rep out of its own estimates even when
    # skipLastRestStep isn't set; mirror that whenever it's what makes the totals agree.
    garmin_s = full.get("estimatedDurationInSecs")
    total_s = sum(s["est_s"] or 0 for s in steps)
    for grp in (x for x in steps if x["kind"] == "repeat" and x["steps"]):
        last = grp["steps"][-1]
        if last["kind"] in ("recovery", "rest") and last["est_s"] and (
                grp["skip_last_rest"] or (garmin_s and abs(total_s - last["est_s"] - garmin_s) < 1)):
            grp["skip_last_rest"] = True
            grp["est_s"] -= last["est_s"]
            grp["est_m"] -= last["est_m"] or 0
            total_s -= last["est_s"]
    est_m = sum(s["est_m"] or 0 for s in steps) or None
    est_s = total_s or garmin_s
    return {"steps": steps, "est_m": full.get("estimatedDistanceInMeters") or est_m, "est_s": est_s,
            "effect": full.get("trainingEffectLabel"),
            "aerobic_te": full.get("estimatedTrainingEffect"),
            "anaerobic_te": full.get("estimatedAnaerobicTrainingEffect")}


def fetch_plan(client=None) -> dict | None:
    """Fetch the active running plan (e.g. Garmin Coach) and its workouts for this week.

    Garmin Coach (adaptive) plans only publish the current Monday-Sunday week; it
    re-plans the next week from how this one went. Returns None when no plan is active.
    """
    client = client or connect()
    active = (client.get_active_training_plans() or {}).get("trainingPlanList") or []
    running = [p for p in active
               if (p.get("trainingType") or {}).get("typeKey", "").lower() == "running"]
    if not running:
        plan = None
    else:
        meta = running[0]
        pid = meta["trainingPlanId"]
        adaptive = meta.get("trainingPlanCategory") == "FBT_ADAPTIVE"
        detail = (client.get_adaptive_training_plan_by_id(pid) if adaptive
                  else client.get_training_plan_by_id(pid)) or {}
        today = date.today().isoformat()
        phases = [{"phase": p.get("trainingPhase"), "start": p.get("startDate"), "end": p.get("endDate")}
                  for p in detail.get("adaptivePlanPhases") or []]
        current = next((p["phase"] for p in phases if p["start"] <= today <= p["end"]), None)
        workouts, week, typical, wanted = [], None, _typical_speed(), []
        for t in sorted(detail.get("taskList") or [], key=lambda t: (t.get("calendarDate") or "", t.get("workoutOrder") or 0)):
            w = t.get("taskWorkout") or {}
            week = week or t.get("weekId")
            workouts.append({
                "date": t.get("calendarDate"),
                "name": w.get("workoutName") or ("Rest" if w.get("restDay") else "Workout"),
                "description": w.get("workoutDescription") or "",
                "duration_s": w.get("estimatedDurationInSecs"),
                "rest": bool(w.get("restDay")),
                "key": bool(t.get("keyWorkout")),
                "long": bool(t.get("longWkt")),
                "effect": w.get("trainingEffectLabel"),
                "status": w.get("adaptiveCoachingWorkoutStatus"),
            })
            if adaptive and w.get("workoutUuid") and not w.get("restDay"):
                wanted.append((workouts[-1], w["workoutUuid"]))

        def steps(job):
            try:
                job[0].update(_workout_steps(client, job[1], typical))
            except Exception:
                pass       # the card still shows; just without steps
        with ThreadPoolExecutor(max_workers=3) as pool:
            list(pool.map(steps, wanted))
        plan = {
            "id": pid, "name": detail.get("name") or meta.get("name"),
            "adaptive": adaptive,
            "start": (meta.get("startDate") or "")[:10], "end": (meta.get("endDate") or "")[:10],
            "weeks": meta.get("durationInWeeks"), "week": week,
            "phases": phases, "phase": current,
            "workouts": workouts,
        }
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    _write(PLAN_FILE, json.dumps({"fetched_at": datetime.now().isoformat(timespec="seconds"), "plan": plan}, indent=1))
    _remember_workouts((plan or {}).get("workouts") or [])
    return plan


def _remember_workouts(workouts: list[dict], keep_days: int = 120) -> None:
    """Keep each day's planned workouts after Coach moves on to the next week, so a run synced
    later can still be matched to the workout it was for."""
    hist = load_plan_history()
    for w in workouts:
        if w.get("date") and not w.get("rest"):
            day = [x for x in hist.get(w["date"], []) if x.get("name") != w.get("name")]
            hist[w["date"]] = day + [w]
    cutoff = (date.today() - timedelta(days=keep_days)).isoformat()
    _write(PLAN_HISTORY_FILE, json.dumps({d: v for d, v in sorted(hist.items()) if d >= cutoff}, indent=1))


def load_plan_history() -> dict:
    return json.loads(PLAN_HISTORY_FILE.read_text()) if PLAN_HISTORY_FILE.exists() else {}


def plan_stale(max_age_h: float = 3) -> bool:
    """True when the saved plan is older than max_age_h or from before today (Coach re-plans daily)."""
    try:
        fetched = json.loads(PLAN_FILE.read_text())["fetched_at"]
        return datetime.now() - datetime.fromisoformat(fetched) >= timedelta(hours=max_age_h) or fetched[:10] != date.today().isoformat()
    except (OSError, KeyError, ValueError):
        return True


def load_plan(max_age_h: float = 3, refresh: bool = True) -> dict | None:
    """Saved plan, fetched from Garmin when it's stale. With refresh=False, whatever is saved (the page asks for
    that, and refreshes in the background, so it never waits on Garmin); fetched only if nothing is saved yet."""
    if PLAN_FILE.exists() and (not refresh or not plan_stale(max_age_h)):
        return json.loads(PLAN_FILE.read_text())["plan"]
    return fetch_plan()


def _hms(v) -> float | None:
    if isinstance(v, (int, float)):
        return float(v)
    if isinstance(v, str) and ":" in v:
        h, m, s = (v.split(":") + ["0", "0"])[:3] if v.count(":") == 2 else ("0", *v.split(":"))
        return int(h) * 3600 + int(m) * 60 + float(s)
    return None


def fetch_fitness(client=None) -> dict:
    """Garmin's race predictions (today + monthly history) and heart-rate zones."""
    client = client or connect()
    out: dict = {"fetched_at": datetime.now().isoformat(timespec="seconds")}
    keys = {"5k": "time5K", "10k": "time10K", "half": "timeHalfMarathon", "marathon": "timeMarathon"}
    try:
        latest = client.get_race_predictions() or {}
        out["race_predictions"] = {k: _hms(latest.get(v)) for k, v in keys.items()}
        hist = client.get_race_predictions((date.today() - timedelta(days=200)).isoformat(),
                                           date.today().isoformat(), "monthly") or []
        out["race_history"] = [{"date": h.get("calendarDate"), **{k: _hms(h.get(v)) for k, v in keys.items()}}
                               for h in hist if isinstance(h, dict)]
    except Exception:
        out["race_predictions"] = None
    try:
        zones = client.get_heart_rate_zones() or []
        z = next((z for z in zones if z.get("sport") in ("RUNNING", "DEFAULT")), zones[0] if zones else None)
        if z:
            out["hr_zones"] = {k: z.get(k) for k in ("zone1Floor", "zone2Floor", "zone3Floor", "zone4Floor",
                                                    "zone5Floor", "maxHeartRateUsed")}
    except Exception:
        pass
    # fitness metrics, a year of history each, kept as [date, value] pairs
    today, start = date.today().isoformat(), (date.today() - timedelta(days=365)).isoformat()
    try:
        out["vo2max"] = [[g["calendarDate"], g.get("vo2MaxPreciseValue") or g.get("vo2MaxValue")]
                         for g in (m.get("generic") for m in client.get_max_metrics_range(start, today) or [])
                         if g and (g.get("vo2MaxPreciseValue") or g.get("vo2MaxValue"))]
    except Exception:
        pass
    try:
        r = client.connectapi(f"{client.garmin_connect_rhr_url}/{client.display_name}",
                              params={"fromDate": start, "untilDate": today, "metricId": 60})
        out["rhr"] = [[x["calendarDate"], x["value"]]
                      for x in r["allMetrics"]["metricsMap"]["WELLNESS_RESTING_HEART_RATE"] if x.get("value")]
    except Exception:
        pass
    try:
        hrv = (client.get_hrv_data_range((date.today() - timedelta(days=180)).isoformat(), today) or {}).get("hrvSummaries") or []
        out["hrv"] = [[h["calendarDate"], h.get("weeklyAvg"), h.get("lastNightAvg")] for h in hrv if h.get("weeklyAvg")]
        if hrv:
            last = hrv[-1]
            out["hrv_now"] = {k: last.get(k) for k in ("calendarDate", "weeklyAvg", "lastNightAvg", "status", "baseline")}
    except Exception:
        pass
    try:   # Garmin rates VO2max against men's or women's norms ("MALE" / "FEMALE")
        out["sex"] = ((client.get_user_profile() or {}).get("userData") or {}).get("gender")
    except Exception:
        pass
    try:
        fa = client.get_fitnessage_data(today) or {}
        out["fitness_age"] = {k: fa.get(k) for k in ("chronologicalAge", "fitnessAge", "achievableFitnessAge")}
        out["fitness_age_history"] = [[w["calendarDate"], w["values"]["fitnessAge"]]
                                      for w in client.get_fitness_age_weekly(weeks=52) or []
                                      if (w.get("values") or {}).get("fitnessAge")]
    except Exception:
        pass
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    _write(FITNESS_FILE, json.dumps(out, indent=1))
    return out


def fitness_stale(max_age_h: float = 6) -> bool:
    try:
        fetched = json.loads(FITNESS_FILE.read_text())["fetched_at"]
        return datetime.now() - datetime.fromisoformat(fetched) >= timedelta(hours=max_age_h)
    except (OSError, KeyError, ValueError):
        return True


def load_fitness(max_age_h: float = 12, refresh: bool = True) -> dict:
    """Saved fitness data; fetched from Garmin when older than max_age_h, unless refresh=False (then only when
    nothing is saved yet)."""
    if FITNESS_FILE.exists() and (not refresh or not fitness_stale(max_age_h)):
        return json.loads(FITNESS_FILE.read_text())
    try:
        return fetch_fitness()
    except Exception:
        return json.loads(FITNESS_FILE.read_text()) if FITNESS_FILE.exists() else {}


def load_cache() -> dict | None:
    if CACHE_FILE.exists():
        return json.loads(CACHE_FILE.read_text())
    return None


def demo_data(days: int = 365, seed: int = 7) -> dict:
    """Plausible fake training year so the dashboard can be tried without Garmin."""
    rng = random.Random(seed)
    runs, today = [], date.today()
    names = ["Morning Run", "Easy Run", "Tempo Run", "Lunch Run", "Intervals",
             "Park Run", "Recovery Jog", "Hill Repeats"]
    for i in range(days, -1, -1):
        d = today - timedelta(days=i)
        fitness = 1 + 0.25 * (days - i) / days            # slowly getting fitter
        if rng.random() > (0.62 if d.weekday() != 6 else 0.85):
            continue
        long_run = d.weekday() == 6
        km = rng.uniform(12, 22) if long_run else rng.uniform(4, 10)
        km *= 0.9 + 0.1 * fitness
        pace = rng.gauss(330 if not long_run else 350, 18) / fitness ** 0.35  # s/km
        hr = rng.gauss(148 if not long_run else 142, 6)
        h = rng.choice([6, 7, 12, 18]) if not long_run else 8
        runs.append({
            "id": i, "name": "Long Run" if long_run else rng.choice(names),
            "type": "running",
            "start": f"{d.isoformat()} {h:02d}:{rng.randint(0, 59):02d}:00",
            "distance_m": round(km * 1000, 1),
            "duration_s": round(km * pace),
            "elevation_m": round(abs(rng.gauss(60, 40)) * km / 8),
            "avg_hr": round(hr), "max_hr": round(hr + rng.uniform(12, 30)),
            "calories": round(km * 68),
            "cadence": round(rng.gauss(172, 4)),
        })
    return {"athlete": "Demo Runner", "synced_at": datetime.now().isoformat(timespec="seconds"),
            "source": "demo", "runs": runs}
