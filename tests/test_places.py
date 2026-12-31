"""Matching routes to towns, countries and points of interest, and what happens when OpenStreetMap fails. Made-up places
and a pretend OpenStreetMap, never your own routes.

Run with: python -m unittest discover tests"""
import json
import logging
import shutil
import unittest
from unittest import mock

import tmpdata  # noqa: F401  (before the app's modules, so they never see the real folder)

import requests  # noqa: E402

import garmin_sync  # noqa: E402
import places  # noqa: E402

logging.disable(logging.CRITICAL)                # the failures here are on purpose

M = 1 / 111_195                                  # a metre north, in degrees
LAT, LON = 10.043, 0.05                          # nowhere near anyone's home


def node(i, lat, lon, **tags):
    return {"type": "node", "id": i, "lat": lat, "lon": lon, "tags": tags}


def way(i, pts, **tags):
    return {"type": "way", "id": i, "geometry": [{"lat": a, "lon": b} for a, b in pts], "tags": tags}


def box(lat, lon, m):
    d = m * M
    return [(lat - d, lon - d), (lat - d, lon + d), (lat + d, lon + d), (lat + d, lon - d), (lat - d, lon - d)]


ANSWER = [
    node(1, LAT, LON, place="town", name="Midton"),
    node(2, LAT + 5000 * M, LON, place="village", name="Farley"),
    {"type": "area", "id": 9, "tags": {"name": "United Kingdom", "ISO3166-1": "GB"}}, {"type": "node", "id": 1}, {"type": "node", "id": 2},
    {"type": "area", "id": 8, "tags": {"name": "Alba / Scotland", "ISO3166-2": "GB-SCT"}}, {"type": "node", "id": 1}, {"type": "node", "id": 2},
    node(3, LAT + 1000 * M, LON + 50 * M, historic="castle", name="Near Castle"),
    node(4, LAT + 1000 * M, LON + 300 * M, historic="castle", name="Far Castle"),
    node(5, LAT, LON, historic="archaeological_site", name="Tumulus"),
    way(11, box(LAT + 1000 * M, LON + 150 * M + 500 * M, 500), aeroway="aerodrome", name="Midton Airport", iata="MID"),
    node(10, LAT, LON, man_made="pier", name="D / E"),
    way(6, box(LAT + 1000 * M, LON, 900), leisure="nature_reserve", name="Big Reserve"),
    way(7, [(LAT + 500 * M, LON), (LAT + 520 * M, LON)], historic="citywalls", name="City Walls"),
    way(8, [(LAT + 540 * M, LON), (LAT + 560 * M, LON)], historic="citywalls", name="City Walls"),
]


def answers(body, status=200):
    r = requests.Response()
    r.status_code, r._content = status, json.dumps(body).encode()
    return r


class Places(unittest.TestCase):
    def setUp(self):
        garmin_sync.TRACKS_DIR.mkdir(parents=True, exist_ok=True)
        self.addCleanup(shutil.rmtree, garmin_sync.TRACKS_DIR, True)
        self.addCleanup(shutil.rmtree, places.SQUARES_DIR, True)
        places._hold["until"] = 0
        places._visits.clear()
        places._touched.clear()
        p = mock.patch.object(places, "PAUSE_S", 0)
        p.start()
        self.addCleanup(p.stop)

    def route(self, key, pts):
        (garmin_sync.TRACKS_DIR / f"{key}.json").write_text(json.dumps([[a, b, 0] for a, b in pts]))
        return {"id": key, "track": key, "start": f"2026-01-0{key} 09:00:00"}

    def north(self, key, metres=1500):
        return self.route(key, [(LAT + m * M, LON) for m in range(0, metres + 1, 100)])

    def fill(self, acts, reply=None):
        with mock.patch.object(places.requests, "post", side_effect=reply or (lambda *a, **k: answers({"elements": ANSWER}))) as post:
            places.fill(acts)
        return post

    def names(self, s):
        return {p["name"] for p in s["places"]}

    def test_finds_what_a_route_passes(self):
        run = self.north("1")
        self.fill([run])
        s = places.summary([run], [])
        self.assertEqual(self.names(s), {"Midton", "Near Castle", "Big Reserve", "City Walls", "Midton Airport"})
        self.assertEqual([c["name"] for c in s["countries"]], ["Scotland"])
        self.assertEqual(s["waiting"], 0)

    def test_inside_a_reserve_far_from_its_edge(self):
        run = self.route("1", [(LAT + 1000 * M, LON), (LAT + 1040 * M, LON)])
        self.fill([run])
        self.assertIn("Big Reserve", self.names(places.summary([run], [])))

    def test_runs_and_walks_are_kept_apart_and_in_order(self):
        run, walk = self.north("2"), self.north("1")
        self.fill([run, walk])
        town = next(p for p in places.summary([run], [walk])["places"] if p["name"] == "Midton")
        self.assertEqual(town["acts"], [["walk:1", "2026-01-01"], ["run:2", "2026-01-02"]])

    def test_national_parks(self):
        """Inside one far bigger than the square, and outside one whose outline goes all the way round."""
        run = self.north("1")
        big, ring = box(LAT, LON, 60_000), box(LAT, LON, 40_000)
        park = lambda i, name, *lines, **more: {"type": "relation", "id": i, "tags": {"type": "boundary", "boundary": "national_park", "name": name, "wikipedia": "en:x", **more},
                                        "members": [{"type": "way", "geometry": [{"lat": a, "lon": b} for a, b in line]} for line in lines]}
        # the first park's outline is in two pieces, as they usually are
        self.fill([run], lambda *a, **k: answers({"elements": [park(1, "Big Park", big[:3], big[2:], boundary="protected_area", designation="national_park"), park(2, "Doughnut Park", big, ring)]}))
        s = places.summary([run], [])
        self.assertEqual([(p["name"], p["kind"], p["wp"]) for p in s["places"]], [("Big Park", "National park", True)])

    def test_an_older_answer_is_used_until_there_is_a_new_one(self):
        run = self.north("1")
        with mock.patch.object(places, "VERSION", places.VERSION - 1):
            self.fill([run])
        s = places.summary([run], [])
        self.assertIn("Midton", self.names(s))
        self.assertEqual(s["waiting"], 1)
        self.assertEqual(self.fill([run]).call_count, 1)
        self.assertEqual(places.summary([run], [])["waiting"], 0)

    def test_a_ticket_office_is_not_a_place(self):
        run = self.north("1")
        named = [node(i, LAT, LON, tourism="attraction", name=n) for i, n in enumerate(("Odd House", "Odd House ticket office", "Exit Gate Museum"), 1)]
        self.fill([run], lambda *a, **k: answers({"elements": named}))
        self.assertEqual(self.names(places.summary([run], [])), {"Odd House", "Exit Gate Museum"})

    def test_the_next_town_along_does_not_count(self):
        run = self.route("1", [(LAT, LON + 1500 * M), (LAT, LON + 1600 * M)])      # 1.4 km from Overton, but well inside the city
        city, town = node(1, LAT, LON, place="city", name="Bigville"), node(2, LAT, LON + 3000 * M, place="town", name="Overton")
        self.fill([run], lambda *a, **k: answers({"elements": [city, town]}))
        self.assertEqual(self.names(places.summary([run], [])), {"Bigville"})

    def test_a_gps_gap_is_not_a_path(self):
        run = self.route("1", [(LAT + 1000 * M, LON - 2000 * M), (LAT + 1000 * M, LON + 2000 * M)])
        self.fill([run])
        self.assertNotIn("Near Castle", self.names(places.summary([run], [])))

    def test_only_the_square_is_sent_and_only_once(self):
        run = self.north("1")
        post = self.fill([run])
        self.assertEqual(post.call_count, 1)
        sent = post.call_args.kwargs["data"]["data"]
        self.assertIn("10.0000,0.0000,10.1000,0.1500", sent)
        self.assertNotIn("out tags geom", sent)           # leaves out the shape of anything made of several parts
        self.assertNotIn(str(LAT), sent)
        self.assertEqual(self.fill([run, self.north("2")]).call_count, 0)

    def test_a_failure_is_never_saved_as_nothing_there(self):
        run = self.north("1")
        for reply in (requests.ConnectionError("down"), [answers({}, 429)], [answers({}, 504)], [answers({"elements": [], "remark": "timed out"})]):
            places._hold["until"] = 0
            self.fill([run], reply)
            self.assertFalse(list(places.SQUARES_DIR.glob("*.json")))
            self.assertGreater(places._hold["until"], 0)
            self.assertEqual(places.summary([run], [])["waiting"], 1)
            self.assertEqual(self.fill([run]).call_count, 0)             # leaves it alone for a while

    def test_stops_at_the_first_failure(self):
        far = self.route("2", [(LAT + 1, LON), (LAT + 1 + 100 * M, LON)])
        self.assertEqual(self.fill([self.north("1"), far], requests.ConnectionError("down")).call_count, 1)


if __name__ == "__main__":
    unittest.main()
