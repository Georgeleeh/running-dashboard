"""What a sync does when Garmin can't be reached part way through: nothing already saved is lost, and what's missing is
fetched next time. Uses a made-up run, a pretend Garmin and a temporary folder, never your own data.

Run with: python -m unittest discover tests"""
import io
import json
import logging
import unittest
import zipfile
from datetime import datetime, timedelta

import tmpdata  # before the app's modules, so they never see the real folder

from garminconnect import (GarminConnectAuthenticationError, GarminConnectConnectionError, GarminConnectNotFoundError,  # noqa: E402
                           GarminConnectTooManyRequestsError)

import garmin_sync  # noqa: E402
import streams  # noqa: E402

logging.disable(logging.CRITICAL)                # the failures here are on purpose


def gpx(km: float = 2.0) -> bytes:
    """A run due north at 3 m/s, with a point every 3 seconds."""
    t0, pts = datetime(2026, 1, 1, 9), []
    for i in range(int(km * 1000 / 9) + 2):
        pts.append(f'<trkpt lat="{51 + i * 9 / 111195:.7f}" lon="0"><time>{(t0 + timedelta(seconds=3 * i)).isoformat()}Z</time></trkpt>')
    return f'<gpx><trk><trkseg>{"".join(pts)}</trkseg></trk></gpx>'.encode()


def zipped(name: str, data: bytes) -> bytes:
    out = io.BytesIO()
    with zipfile.ZipFile(out, "w") as z:
        z.writestr(name, data)
    return out.getvalue()


GOOD = zipped("run.gpx", gpx())


class Garmin:
    """A pretend Garmin: `files` gives each activity's download, or the error to raise."""
    def __init__(self, files=None, default=GOOD):
        self.files, self.default, self.asked = files or {}, default, []

    def download_activity(self, key, dl_fmt=None):
        self.asked.append(key)
        got = self.files.get(key, self.default)
        if isinstance(got, Exception):
            raise got
        return got


def run(i: int, **more) -> dict:
    return {"id": i, "start": f"2026-01-{i:02d} 09:00:00", "distance_m": 2000.0, "duration_s": 667, "type": "running", **more}


class Folder(unittest.TestCase):
    def setUp(self):
        self.assertTrue(str(garmin_sync.DATA_DIR).startswith(tmpdata.FOLDER))      # the real data is never touched
        for f in sorted(garmin_sync.DATA_DIR.rglob("*"), reverse=True):
            f.rmdir() if f.is_dir() else f.unlink()

    def track(self, i):
        f = garmin_sync.TRACKS_DIR / f"{i}.json"
        return json.loads(f.read_text()) if f.exists() else None


class NewRunFiles(Folder):
    def test_a_good_download_saves_everything(self):
        garmin_sync.fetch_efforts([run(1)], client=Garmin())
        self.assertAlmostEqual(garmin_sync.load_efforts()["1"]["1k"], 333, delta=5)
        self.assertGreater(len(self.track(1)), 10)
        self.assertTrue(streams.load("1")["t"])

    def test_a_failed_download_is_tried_again(self):
        for err in (GarminConnectConnectionError("down"), GarminConnectTooManyRequestsError("slow down"),
                    GarminConnectAuthenticationError("signed out"), OSError("no network")):
            with self.subTest(type(err).__name__):
                self.setUp()
                garmin_sync.fetch_efforts([run(1)], client=Garmin(default=err))
                self.assertIsNone(self.track(1))                              # not "this run has no map"
                self.assertNotIn("1", garmin_sync.load_efforts())
                garmin_sync.fetch_efforts([run(1)], client=Garmin())
                self.assertIn("1k", garmin_sync.load_efforts()["1"])
                self.assertTrue(self.track(1))

    def test_a_cut_off_download_is_tried_again(self):
        garmin_sync.fetch_efforts([run(1)], client=Garmin(default=GOOD[:200]))
        self.assertIsNone(self.track(1))
        garmin_sync.fetch_efforts([run(1)], client=Garmin())
        self.assertTrue(self.track(1))

    def test_one_failure_does_not_stop_the_other_runs(self):
        garmin_sync.fetch_efforts([run(1), run(2), run(3)], client=Garmin({"2": GarminConnectConnectionError("500")}))
        self.assertTrue(self.track(1) and self.track(3))
        self.assertIsNone(self.track(2))

    def test_it_gives_up_when_garmin_is_down(self):
        g = Garmin(default=GarminConnectConnectionError("down"))
        garmin_sync.fetch_efforts([run(i) for i in range(1, 21)], client=g)
        self.assertLessEqual(len(g.asked), 3)
        g = Garmin(default=GarminConnectTooManyRequestsError("slow down"))
        garmin_sync.fetch_efforts([run(i) for i in range(1, 21)], client=g)
        self.assertEqual(len(g.asked), 1)

    def test_old_failures_do_not_hold_up_a_new_run(self):
        g = Garmin({str(i): GarminConnectConnectionError("500") for i in range(1, 6)})
        garmin_sync.fetch_efforts([run(i) for i in range(1, 7)], client=g)
        self.assertTrue(self.track(6))

    def test_a_run_with_no_usable_file_is_only_asked_for_once(self):
        for got in (GarminConnectNotFoundError("404"), zipped("run.gpx", b"not a gpx file"), zipped("readme.txt", b"hello")):
            with self.subTest(str(got)[:20]):
                self.setUp()
                g = Garmin(default=got)
                garmin_sync.fetch_efforts([run(1)], client=g)
                garmin_sync.fetch_efforts([run(1)], client=g)
                self.assertEqual(len(g.asked), 1)

    def test_a_run_lost_by_the_old_bug_is_recovered(self):
        garmin_sync.save_track("1", [])                                       # what the old code saved after a failure
        garmin_sync.EFFORTS_FILE.write_text(json.dumps({"1": {}}))
        garmin_sync.fetch_efforts([run(1)], client=Garmin())
        self.assertIn("1k", garmin_sync.load_efforts()["1"])
        self.assertTrue(self.track(1))

    def test_a_treadmill_run_is_left_alone(self):
        garmin_sync.save_track("1", [])                                       # no GPS, but its efforts were read
        garmin_sync.EFFORTS_FILE.write_text(json.dumps({"1": {"1k": 333}}))
        g = Garmin()
        garmin_sync.fetch_efforts([run(1, type="treadmill_running")], client=g)
        self.assertEqual(g.asked, [])

    def test_walks(self):
        walk = run(1, type="walking")
        garmin_sync.fetch_walk_tracks([walk], client=Garmin(default=GarminConnectConnectionError("down")))
        self.assertIsNone(self.track(1))
        garmin_sync.fetch_walk_tracks([walk], client=Garmin())
        self.assertTrue(self.track(1))
        g = Garmin(default=GarminConnectNotFoundError("404"))
        for _ in range(2):
            garmin_sync.fetch_walk_tracks([run(2, type="walking")], client=g)
        self.assertEqual(len(g.asked), 1)


class Fitness(Folder):
    """A pretend Garmin whose fitness requests work, apart from the names in `down`."""
    class Client:
        display_name, garmin_connect_rhr_url = "me", "rhr"

        def __init__(self, *down, vo2=50.0):
            self.down, self.vo2 = down, vo2

        def __getattr__(self, name):
            if name.startswith("__"):
                raise AttributeError(name)
            answers = {
                "get_race_predictions": lambda *a: [{"calendarDate": "2026-01-01", "time5K": 1500}] if a else {"time5K": 1500},
                "get_heart_rate_zones": lambda: [{"sport": "RUNNING", "zone1Floor": 100, "maxHeartRateUsed": 190}],
                "get_max_metrics_range": lambda *a: [{"generic": {"calendarDate": "2026-01-01", "vo2MaxPreciseValue": self.vo2}}],
                "connectapi": lambda *a, **k: {"allMetrics": {"metricsMap": {"WELLNESS_RESTING_HEART_RATE": [{"calendarDate": "2026-01-01", "value": 55}]}}},
                "get_hrv_data_range": lambda *a: {"hrvSummaries": [{"calendarDate": "2026-01-01", "weeklyAvg": 43, "lastNightAvg": 50, "status": "BALANCED"}]},
                "get_user_profile": lambda: {"userData": {"gender": "MALE"}},
                "get_fitnessage_data": lambda *a: {"chronologicalAge": 30, "fitnessAge": 25},
                "get_fitness_age_weekly": lambda **k: [{"calendarDate": "2026-01-01", "values": {"fitnessAge": 25}}],
            }

            def call(*a, **k):
                if "all" in self.down or name in self.down:
                    raise GarminConnectConnectionError("down")
                return answers[name](*a, **k)
            return call

    def saved(self):
        return json.loads(garmin_sync.FITNESS_FILE.read_text())

    def test_garmin_being_down_changes_nothing(self):
        garmin_sync.fetch_fitness(self.Client())
        before = self.saved()
        self.assertEqual(before["race_predictions"]["5k"], 1500)
        try:
            garmin_sync.fetch_fitness(self.Client("all"))
        except Exception:
            pass
        self.assertEqual(self.saved(), before)

    def test_one_failed_part_keeps_its_last_value(self):
        garmin_sync.fetch_fitness(self.Client(vo2=50.0))
        for part, keys in (("get_max_metrics_range", ["vo2max"]), ("connectapi", ["rhr"]), ("get_hrv_data_range", ["hrv", "hrv_now"]),
                           ("get_heart_rate_zones", ["hr_zones"]), ("get_race_predictions", ["race_predictions", "race_history"]),
                           ("get_fitnessage_data", ["fitness_age"]), ("get_user_profile", ["sex"])):
            with self.subTest(part):
                before = self.saved()
                garmin_sync.fetch_fitness(self.Client(part, vo2=51.0))
                for k in keys:
                    self.assertEqual(self.saved().get(k), before[k])
                if part != "get_max_metrics_range":
                    self.assertEqual(self.saved()["vo2max"][0][1], 51.0)      # the rest is up to date

    def test_a_failed_part_is_tried_again_sooner(self):
        def age(hours):
            garmin_sync.FITNESS_FILE.write_text(json.dumps({**self.saved(), "fetched_at": (datetime.now() - timedelta(hours=hours)).isoformat()}))
        garmin_sync.fetch_fitness(self.Client())
        age(2)
        self.assertFalse(garmin_sync.fitness_stale(6))
        garmin_sync.fetch_fitness(self.Client("get_hrv_data_range"))
        self.assertFalse(garmin_sync.fitness_stale(6))                        # not on every page load, though
        age(2)
        self.assertTrue(garmin_sync.fitness_stale(6))
        garmin_sync.fetch_fitness(self.Client())
        age(2)
        self.assertFalse(garmin_sync.fitness_stale(6))                        # all there again: back to normal


class HeartRateSource(Folder):
    HRM200 = {"manufacturer": "GARMIN", "fitProductNumber": 4606, "sourceType": "BLUETOOTH_LOW_ENERGY", "bleDeviceType": "HEART_RATE"}

    class Lookup:
        """A pretend Garmin that answers get_activity with each activity's sensors, or raises the error given."""
        def __init__(self, sensors):
            self.sensors, self.asked = sensors, []

        def get_activity(self, key):
            self.asked.append(key)
            got = self.sensors.get(key, [])
            if isinstance(got, Exception):
                raise got
            return {"metadataDTO": {"manualActivity": False, "sensors": got}}

    def look_up(self, sensors, *ids):
        g = self.Lookup(sensors)
        garmin_sync.fetch_hr_sources([run(i, avg_hr=150, start=f"2026-01-{i:02} 09:00:00") for i in ids], client=g)
        return g

    def test_tells_a_strap_from_the_watch(self):
        pod = {"manufacturer": "GARMIN", "antplusDeviceType": "STRIDE_SPEED_DISTANCE"}
        other = {"manufacturer": "POLAR_ELECTRO", "bleDeviceType": "HEART_RATE"}
        self.look_up({"1": [pod, self.HRM200], "2": None, "3": [pod], "4": [other]}, 1, 2, 3, 4)
        self.assertEqual(garmin_sync.load_hr_sources(), {"1": {"kind": "strap", "name": "HRM 200"}, "2": {"kind": "wrist"},
                                                         "3": {"kind": "wrist"}, "4": {"kind": "sensor"}})
        acts = [run(1, avg_hr=150), run(9, avg_hr=150)]
        garmin_sync.apply_hr_sources(acts)
        self.assertEqual(acts[0]["hr_source"]["name"], "HRM 200")
        self.assertNotIn("hr_source", acts[1])                                 # not looked up yet: says nothing

    def test_each_is_asked_for_once_newest_first(self):
        self.assertEqual(self.look_up({}, 1, 2).asked, ["2", "1"])
        self.assertEqual(self.look_up({}, 1, 2, 3).asked, ["3"])

    def test_a_failure_is_not_taken_for_the_watch(self):
        self.look_up({"2": GarminConnectConnectionError("down")}, 1, 2)
        self.assertEqual(set(garmin_sync.load_hr_sources()), {"1"})
        self.look_up({"2": [self.HRM200]}, 1, 2)
        self.assertEqual(garmin_sync.load_hr_sources()["2"]["kind"], "strap")

    def test_stops_when_garmin_says_slow_down(self):
        self.assertEqual(self.look_up({"3": GarminConnectTooManyRequestsError("429")}, 1, 2, 3).asked, ["3"])

    def test_runs_without_a_heart_rate_are_left_out(self):
        g = self.Lookup({})
        garmin_sync.fetch_hr_sources([run(1), run(2, avg_hr=150, source="strava"), run(3, avg_hr=150, manual=True)], client=g)
        self.assertEqual(g.asked, [])


if __name__ == "__main__":
    unittest.main()
