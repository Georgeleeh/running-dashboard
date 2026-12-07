"""Garmin running dashboard.

    python app.py            # real data (run `python login.py` first)
    python app.py --demo     # fake data, no Garmin account needed
"""

from __future__ import annotations

import argparse
import logging

from flask import Flask, jsonify, render_template, request

import json
from datetime import datetime, timedelta
from pathlib import Path

import garmin_sync
import predictions
import strava_sync

RACES_FILE = Path(__file__).parent / "races.json"

app = Flask(__name__)
app.config["DEMO"] = False
log = logging.getLogger(__name__)


@app.get("/")
def index():
    return render_template("index.html", demo=app.config["DEMO"])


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
    garmin_sync.apply_pace_exclusions(payload)
    overrides = _race_overrides()
    for r in payload["runs"]:
        r["all_out"], r["all_out_source"] = predictions.all_out_status(r, overrides)
    payload["tag_labels"] = strava_sync.TAG_LABELS
    payload["strava"] = info
    return payload


def _race_overrides() -> dict:
    return json.loads(RACES_FILE.read_text()) if RACES_FILE.exists() else {}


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
    if app.config["DEMO"]:
        return jsonify(garmin_sync.demo_data())
    cached = garmin_sync.load_cache()
    if cached:
        return jsonify(_with_extras(cached))
    return sync()


@app.get("/api/predictions")
def race_predictions():
    """Race predictions, training paces, easy-pace trend and how they were worked out."""
    if app.config["DEMO"]:
        payload = garmin_sync.demo_data()
        fitness = {}
    else:
        cached = garmin_sync.load_cache()
        if not cached:
            return jsonify({"error": "No runs yet. Sync first."}), 404
        payload = _with_extras(cached)
        fitness = garmin_sync.load_fitness()
    runs = payload["runs"]
    overrides = _race_overrides()
    now = datetime.now()
    result = predictions.predict(runs, now, overrides)

    # how the headline prediction has moved: month by month over the last 6 months
    history = []
    for months_back in range(6, -1, -1):
        when = now - timedelta(days=30.4 * months_back)
        p = predictions.predict(runs, when, overrides)
        history.append({"date": when.strftime("%Y-%m-%d"),
                        **{k: v.get("personal") or v.get("vdot") for k, v in p["predictions"].items()}})

    # backtest: predict each all-out race from data before it, compare with what you ran
    backtest = []
    for r in [r for r in runs if predictions.is_race(r, overrides)]:
        when = predictions._date(r)
        before = [x for x in runs if predictions._date(x) < when]
        _, used = predictions.endurance_curve(before + [r], [r], predictions.forced_ids([r], overrides))
        p = predictions.predict(runs, when, overrides)
        res = predictions.race_result(r)
        if not p["reference"] or not res:
            continue
        d, actual = res
        v = predictions.vdot_time(p["reference"]["vdot"], d)
        c = p["endurance_c"]
        pers = predictions.vdot_time(p["reference"]["vdot"] * predictions.endurance_ratio(c, d), d) if c is not None else v
        backtest.append({"id": r["id"], "title": r.get("title") or r.get("name"), "date": r["start"][:10], "distance_m": d,
                         "actual": actual, "vdot": v, "personal": pers, "all_out": bool(used)})

    zones = fitness.get("hr_zones") or {}
    hr_ceiling = zones.get("zone4Floor") or (0.8 * max((r.get("max_hr") or 0) for r in runs) or None)
    plan = None
    try:
        plan = garmin_sync.load_plan() if not app.config["DEMO"] else None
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

    return jsonify({
        **result,
        "history": history,
        "vdot_history": vdot_history,
        "fitness": {k: fitness.get(k) for k in ("vo2max", "rhr", "hrv", "hrv_now", "fitness_age", "fitness_age_history", "fetched_at")},
        "backtest": backtest,
        "garmin": fitness.get("race_predictions"),
        "garmin_history": fitness.get("race_history"),
        "hr_ceiling": hr_ceiling,
        "easy_ids": [r["id"] for r in runs if predictions.is_easy(r, hr_ceiling)],
        "easy_trend": trend,
        "race_day": plan.get("end") if plan else None,
    })


@app.get("/api/plan")
def plan():
    """Active training plan and this week's suggested workouts (null when none)."""
    if app.config["DEMO"]:
        return jsonify({"plan": None})
    try:
        return jsonify({"plan": garmin_sync.load_plan()})
    except Exception as e:
        log.exception("Fetching training plan failed")
        return jsonify({"plan": None, "error": str(e)})


@app.post("/api/sync")
def sync():
    if app.config["DEMO"]:
        return jsonify(garmin_sync.demo_data())
    try:
        payload = garmin_sync.sync_from_garmin()
    except Exception as e:  # surface a readable error in the UI
        log.exception("Garmin sync failed")
        return jsonify({"error": str(e)}), 502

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
    try:  # best efforts for new runs: download their files from Garmin
        if garmin_sync.fetch_efforts(payload["runs"]):
            garmin_sync.apply_efforts(payload["runs"])
    except Exception:
        log.exception("Fetching best efforts failed")
    try:  # Coach adapts the week as you train, so refresh the plan on every sync
        garmin_sync.fetch_plan()
    except Exception:
        log.exception("Fetching training plan failed")
    try:
        garmin_sync.fetch_fitness()
    except Exception:
        log.exception("Fetching Garmin race predictions failed")
    return jsonify(payload)


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--demo", action="store_true", help="use generated sample data")
    parser.add_argument("--port", type=int, default=5050)
    args = parser.parse_args()
    app.config["DEMO"] = args.demo
    # Bound to localhost only: the dashboard exposes your Garmin data.
    app.run(host="127.0.0.1", port=args.port, debug=False)
