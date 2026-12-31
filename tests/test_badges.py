"""Keeping where badges go. Made-up places.

Run with: python -m unittest discover tests"""
import json
import unittest

import tmpdata  # noqa: F401  (before the app's modules, so they never see the real folder)

import app  # noqa: E402
import backup  # noqa: E402
import badges  # noqa: E402

HILL, TOWN = "walk|nature|big hill|scotland", "run|town|midton|england"


class Badges(unittest.TestCase):
    def setUp(self):
        badges.FILE.unlink(missing_ok=True)
        self.addCleanup(badges.FILE.unlink, missing_ok=True)
        self.web = app.app.test_client()

    def post(self, changes):
        return self.web.post("/api/badges", json={"changes": changes})

    def test_saving_and_moving(self):
        self.assertEqual(self.web.get("/api/badges").get_json(), {"badges": {}})
        self.assertEqual(self.post({HILL: {"x": 40.04, "y": 60, "r": -6}, TOWN: {"slot": 3}}).status_code, 200)
        saved = self.web.get("/api/badges").get_json()["badges"]
        self.assertEqual({k: saved[HILL][k] for k in "xyr"}, {"x": 40.0, "y": 60, "r": -6})
        self.assertEqual(saved[TOWN]["slot"], 3)
        self.post({TOWN: {"no": True}})
        saved = badges.load()
        self.assertTrue(saved[TOWN]["no"])
        self.assertNotIn("slot", saved[TOWN])
        self.assertIn(HILL, saved)

    def test_the_place_is_kept_too(self):
        place = {"name": "Big Hill", "kind": "Hilltop", "group": "nature", "country": "Scotland"}
        self.post({HILL: {"x": 40, "y": 60, "r": 0, "place": {**place, "other": 1}}})
        self.assertEqual(badges.load()[HILL]["place"], place)
        self.assertEqual(self.post({HILL: {"no": True, "place": {"name": 3}}}).status_code, 400)

    def test_all_or_nothing(self):
        for bad in ({HILL: {"x": 400, "y": 1, "r": 0}}, {HILL: {"x": True, "y": 1, "r": 0}}, {HILL: {"slot": 1}}, {TOWN: {}},
                    {"../etc|x": {"no": True}}, {HILL: None}, {}, [1], None):
            res = self.post({TOWN: {"slot": 1}, **bad} if isinstance(bad, dict) and bad and TOWN not in bad else bad)
            self.assertEqual(res.status_code, 400, bad)
        self.assertEqual(badges.load(), {})

    def test_a_damaged_file_is_not_replaced(self):
        badges.FILE.write_text('{"badges": {"walk')
        app.app.config["PROPAGATE_EXCEPTIONS"] = False
        self.addCleanup(app.app.config.pop, "PROPAGATE_EXCEPTIONS")
        self.assertEqual(self.post({TOWN: {"slot": 1}}).status_code, 500)
        self.assertEqual(badges.FILE.read_text(), '{"badges": {"walk')

    def test_backed_up(self):
        self.post({TOWN: {"slot": 1}})
        self.assertIn("badges.json", backup._files())
        self.assertEqual(json.loads(badges.FILE.read_text())["badges"][TOWN]["slot"], 1)
