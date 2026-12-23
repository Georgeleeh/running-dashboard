"""Backups: what goes in one, how long they're kept, and that a restore gives everything back. Uses made-up files in a
temporary folder, never your own data.

Run with: python -m unittest discover tests"""
import io
import json
import logging
import tempfile
import unittest
import zipfile
from datetime import date, datetime, timedelta
from pathlib import Path
from unittest import mock

import tmpdata  # noqa: F401  (before the app's modules, so they never see the real folder)

import backup  # noqa: E402
import config  # noqa: E402

logging.disable(logging.CRITICAL)                # the failures here are on purpose


def media_index(*ids) -> dict:
    return {"items": {"run:1": [{"id": i, "kind": "photo", "file": f"{i}.jpg", "thumb": f"{i}-t.jpg"} for i in ids]}}


class BackupTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        root = Path(tmp.name)
        self.data, self.settings, self.out = root / "data", root / "code", root / "backups"
        for d in (self.data / "tracks", self.data / "media", self.data / "streams", self.settings):
            d.mkdir(parents=True)
        for target, name, value in ((config, "DATA_DIR", self.data), (config, "SETTINGS_DIR", self.settings),
                                    (backup, "BACKUP_DIR", self.out), (backup, "MEDIA_COPY", self.out / "media")):
            p = mock.patch.object(target, name, value)
            p.start()
            self.addCleanup(p.stop)
        backup._error.clear()
        self.put("gym.json", {"workouts": [1, 2]})
        self.put("runs.json", {"runs": []})
        self.put("tracks/1.json", [[51, 0]])
        self.put("streams/1.json", [])
        self.put("push.json", {"subs": ["secret"]})
        self.put("strava-tokens.json", {"access_token": "secret"})
        (self.data / "secret_key").write_text("secret")
        (self.data / "vapid.pem").write_text("secret")
        (self.settings / "goals.json").write_text('{"goals": ["marathon"]}')
        (self.settings / "package.json").write_text("{}")
        self.photos("a", "b")

    def put(self, name, value):
        (self.data / name).write_text(json.dumps(value))

    def photos(self, *ids):
        for i in ids:
            (self.data / "media" / f"{i}.jpg").write_bytes(b"big " + i.encode())
            (self.data / "media" / f"{i}-t.jpg").write_bytes(b"small " + i.encode())
        self.put("media.json", media_index(*ids))

    def names(self, path):
        with zipfile.ZipFile(path) as z:
            return set(z.namelist())

    def copied(self):
        return {f.name for f in (self.out / "media").iterdir()}

    def test_holds_the_data_but_no_keys(self):
        self.assertEqual(self.names(backup.run()), {"gym.json", "runs.json", "media.json", "goals.json", "tracks/1.json"})
        self.assertEqual(self.copied(), {"a.jpg", "a-t.jpg", "b.jpg", "b-t.jpg"})
        self.assertEqual([f.name for f in self.out.iterdir() if f.name.startswith(".")], [])

    def test_restore_gives_everything_back(self):
        made = backup.run()
        self.put("gym.json", {"workouts": []})
        (self.settings / "goals.json").unlink()
        (self.data / "media" / "a.jpg").unlink()
        self.photos("c")
        got = backup.restore(made)
        self.assertEqual(json.loads((self.data / "gym.json").read_text()), {"workouts": [1, 2]})
        self.assertEqual(json.loads((self.settings / "goals.json").read_text()), {"goals": ["marathon"]})
        self.assertEqual((self.data / "media" / "a.jpg").read_bytes(), b"big a")
        self.assertEqual(json.loads((self.data / "media.json").read_text()), media_index("a", "b"))
        self.assertEqual(got["missing_photos"], 0)
        backup.restore(got["before"])                           # and the restore itself can be undone
        self.assertEqual(json.loads((self.data / "gym.json").read_text()), {"workouts": []})
        self.assertEqual(json.loads((self.data / "media.json").read_text()), media_index("c"))

    def test_download_restores_on_an_empty_server(self):
        f, size = backup.download()
        with f:
            raw = f.read()
        self.assertEqual(len(raw), size)
        self.assertFalse(any("secret" in n or "token" in n or "push" in n for n in self.names(io.BytesIO(raw))))
        new = Path(self.data.parent / "new")
        (new / "in").mkdir(parents=True)
        (new / "in" / "download.zip").write_bytes(raw)
        with mock.patch.object(config, "DATA_DIR", new), mock.patch.object(config, "SETTINGS_DIR", new), \
             mock.patch.object(backup, "MEDIA_COPY", new / "backups" / "media"), mock.patch.object(backup, "BACKUP_DIR", new / "backups"):
            got = backup.restore(new / "in" / "download.zip")
        self.assertIsNone(got["before"])
        self.assertEqual((new / "media" / "b-t.jpg").read_bytes(), b"small b")
        self.assertTrue((new / "goals.json").exists())
        self.assertTrue((new / "tracks" / "1.json").exists())

    def test_keeps_two_weeks_and_the_first_of_each_month(self):
        self.out.mkdir()
        day = date(2026, 12, 23)
        with zipfile.ZipFile(self.out / "x", "w") as z:
            z.writestr("runs.json", "{}")
        for i in range(500):
            (self.out / f"runlog-{day - timedelta(days=i)}.zip").write_bytes((self.out / "x").read_bytes())
        (self.out / "runlog-mine.zip").write_bytes(b"not one of ours")
        (self.out / "media").mkdir()
        backup._tidy()
        left = [f.name[7:17] for f in backup._kept()]
        self.assertEqual(left[:14], [str(day - timedelta(days=i)) for i in range(14)])
        self.assertEqual(left[14:], ["2026-12-01"] + [f"2026-{m:02}-01" for m in range(11, 0, -1)])
        self.assertTrue((self.out / "runlog-mine.zip").exists())

    def test_a_deleted_photo_goes_once_no_backup_mentions_it(self):
        made = backup.run()
        made.rename(self.out / "runlog-2020-01-01.zip")
        self.photos("b")
        backup.run()
        self.assertIn("a.jpg", self.copied())                   # still needed by the older backup
        (self.out / "runlog-2020-01-01.zip").unlink()
        backup.run()
        self.assertEqual(self.copied(), {"b.jpg", "b-t.jpg"})

    def test_no_photo_is_deleted_if_a_backup_cant_be_read(self):
        backup.run()
        (self.out / "runlog-2020-01-01.zip").write_bytes(b"damaged")
        self.photos("b")
        backup.run()
        self.assertIn("a.jpg", self.copied())

    def test_a_bad_zip_changes_nothing(self):
        bad = self.data.parent / "bad.zip"
        for files in ({"gym.json": '{"workouts'}, {"holiday.json": "{}"}, {"../gym.json": "{}"}, {"push.json": "{}"}):
            with zipfile.ZipFile(bad, "w") as z:
                for n, text in files.items():
                    z.writestr(n, text)
            with self.assertRaises(ValueError):
                backup.restore(bad)
        self.assertEqual(json.loads((self.data / "gym.json").read_text()), {"workouts": [1, 2]})
        self.assertFalse((self.data.parent / "gym.json").exists())

    def test_never_writes_outside_the_data_or_over_keys(self):
        with zipfile.ZipFile(self.data.parent / "odd.zip", "w") as z:
            for n in ("gym.json", "../../out.json", "/abs.json", "media/../../x.jpg", "strava-tokens.json", "secret_key"):
                z.writestr(n, "{}")
        self.assertEqual(backup.restore(self.data.parent / "odd.zip")["files"], 1)
        self.assertIn("secret", (self.data / "strava-tokens.json").read_text())
        self.assertEqual((self.data / "secret_key").read_text(), "secret")

    def test_failure_is_reported_and_keeps_the_last_one(self):
        made = backup.run()
        was = made.read_bytes()
        with mock.patch.object(backup, "_write_zip", side_effect=OSError("No space left on device")), self.assertRaises(OSError):
            backup.run()
        self.assertEqual(made.read_bytes(), was)
        self.assertEqual(backup.status()["error"], "No space left on device")
        backup.run()
        self.assertIsNone(backup.status()["error"])

    def test_when_its_due(self):
        self.assertTrue(backup.due(datetime(2026, 12, 23, 1)))            # nothing yet: straight away
        self.out.mkdir()
        (self.out / "runlog-2026-12-22.zip").write_bytes(b"")
        self.assertFalse(backup.due(datetime(2026, 12, 23, 1)))
        self.assertTrue(backup.due(datetime(2026, 12, 23, 3)))
        (self.out / "runlog-2026-12-23.zip").write_bytes(b"")
        self.assertFalse(backup.due(datetime(2026, 12, 23, 9)))


if __name__ == "__main__":
    unittest.main()
