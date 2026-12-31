"""Syncs nobody pressed the button for: when opening the app starts one, and leaving Garmin alone after a failure. Uses a
pretend Garmin and a temporary folder, never your own data.

Run with: python -m unittest discover tests"""
import json
import logging
import threading
import time
import unittest
from datetime import datetime, timedelta
from unittest import mock

import tmpdata  # noqa: F401  (before the app's modules, so they never see the real folder)

from garminconnect import GarminConnectConnectionError, GarminConnectTooManyRequestsError  # noqa: E402

import app  # noqa: E402
import garmin_sync  # noqa: E402

logging.disable(logging.CRITICAL)                # the failures here are on purpose


class BackgroundSync(unittest.TestCase):
    def setUp(self):
        garmin_sync.TOKENSTORE.mkdir(parents=True, exist_ok=True)
        self.addCleanup(garmin_sync.TOKENSTORE.rmdir)
        self.addCleanup(garmin_sync.CACHE_FILE.unlink)
        app._sync_worked()
        self.addCleanup(app._sync_worked)
        self.quiet, self.error = [], None
        for target, name, new in ((app, "run_sync", self.run_sync), (garmin_sync, "plan_stale", lambda *a: False),
                                  (garmin_sync, "fitness_stale", lambda *a: False)):
            p = mock.patch.object(target, name, new)
            p.start()
            self.addCleanup(p.stop)
        self.last_sync(minutes=30)

    def last_sync(self, minutes):
        at = (datetime.now() - timedelta(minutes=minutes)).isoformat(timespec="seconds")
        garmin_sync._write(garmin_sync.CACHE_FILE, json.dumps({"runs": [], "synced_at": at}))     # a page load may be reading it

    def run_sync(self, quiet=False):
        self.quiet.append(quiet)
        if self.error:
            raise self.error
        self.last_sync(0)
        return {"runs": []}

    def open_app(self):
        """Open the app and let any sync it started finish. Returns whether the page was told more is coming."""
        res = app.app.test_client().get("/api/runs")
        self.assertEqual(res.status_code, 200)
        for _ in range(200):
            if not app._finishing:
                break
            time.sleep(0.01)
        self.assertEqual(app._finishing, [])
        return res.headers.get("X-Refreshing") == "1"

    def test_opening_the_app_syncs_if_the_last_one_was_a_while_ago(self):
        self.assertTrue(self.open_app())
        self.assertEqual(self.quiet, [True])
        self.assertFalse(self.open_app())                  # just synced: no need
        self.assertEqual(len(self.quiet), 1)

    def test_opening_it_does_not_wait_for_garmin(self):
        go = threading.Event()
        with mock.patch.object(app, "run_sync", lambda quiet=False: go.wait(5)):
            began = time.time()
            res = app.app.test_client().get("/api/runs")
            self.assertLess(time.time() - began, 1)
            self.assertEqual(res.headers["X-Refreshing"], "1")
            self.assertTrue(app.app.test_client().get("/api/sync").get_json()["working"])
            go.set()
            while app._finishing:
                time.sleep(0.01)

    def test_a_failure_leaves_garmin_alone_for_ten_minutes(self):
        self.error = GarminConnectConnectionError("down")
        self.open_app()
        self.assertFalse(self.open_app())
        self.assertEqual(len(self.quiet), 1)
        app._hold["until"] -= 601
        self.assertTrue(self.open_app())

    def test_too_many_requests_waits_longer_each_time(self):
        self.error = GarminConnectTooManyRequestsError("429")
        for hours in (1, 2, 4, 8, 8):
            self.open_app()
            self.assertAlmostEqual(app._hold["until"] - time.time(), hours * 3600, delta=5)
            app._hold["until"] = 0

    def test_the_button_still_syncs_after_a_failure(self):
        self.error = GarminConnectTooManyRequestsError("429")
        self.open_app()
        self.error = None
        self.assertEqual(app.app.test_client().post("/api/sync").status_code, 200)
        self.assertEqual(self.quiet, [True, False])

    def test_no_sync_without_a_garmin_sign_in(self):
        with mock.patch.object(garmin_sync, "TOKENSTORE", garmin_sync.DATA_DIR / "nothing"):
            self.assertFalse(self.open_app())
        self.assertEqual(self.quiet, [])


class QuietSync(unittest.TestCase):
    def plans_fetched(self, quiet, new_run, stale):
        plans = []
        garmin_sync.CACHE_FILE.write_text(json.dumps({"runs": [{"id": 1}]}))
        self.addCleanup(garmin_sync.CACHE_FILE.unlink, missing_ok=True)
        got = {"runs": [{"id": 1}] + ([{"id": 2}] if new_run else [])}
        with mock.patch.multiple(garmin_sync, connect=lambda: None, fetch_plan=plans.append, plan_stale=lambda *a: stale,
                                 sync_from_garmin=lambda client: got, fitness_stale=lambda *a: False), \
             mock.patch.object(app, "_with_extras", lambda p, note=None: p), mock.patch.object(app, "_finish_sync"), \
             mock.patch.object(app.run_notes, "queue_new_runs", return_value=[]), \
             mock.patch.object(app.run_notes, "pending_runs", return_value=[]):
            app.run_sync(quiet=quiet)
        app._finishing.clear()
        return len(plans)

    def test_the_plan_is_only_fetched_when_it_may_have_changed(self):
        self.assertEqual(self.plans_fetched(quiet=True, new_run=False, stale=False), 0)
        self.assertEqual(self.plans_fetched(quiet=True, new_run=True, stale=False), 1)
        self.assertEqual(self.plans_fetched(quiet=True, new_run=False, stale=True), 1)
        self.assertEqual(self.plans_fetched(quiet=False, new_run=False, stale=False), 1)


if __name__ == "__main__":
    unittest.main()
