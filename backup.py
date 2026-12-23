"""Backups of everything Garmin can't give back: gym logs, goals, run notes, shoes, photos and past plan weeks.

    python backup.py                     make tonight's backup now
    python backup.py list                what's been kept
    python backup.py restore <zip>       put a backup back (yours or one downloaded from More)

Each night (once it's past NIGHT_HOUR, or as soon as the app is next running) the app writes one zip,
BACKUP_DIR/runlog-YYYY-MM-DD.zip, with every data file and route map. The last KEEP_DAYS are kept, and the first of each
month for KEEP_MONTHS months. Photos and videos never change once added, so they're copied once, to BACKUP_DIR/media,
rather than into every zip, and stay there until no kept zip mentions them. The download in More is one zip with the
photos inside.

Never in a backup: Garmin and Strava tokens, the sign-in key and notification keys. Run analysis files (streams) are left
out too, as they're made again from Garmin.
"""
from __future__ import annotations

import json
import logging
import os
import re
import shutil
import sys
import tempfile
import threading
import time
import zipfile
from datetime import datetime
from pathlib import Path

import config

log = logging.getLogger(__name__)

BACKUP_DIR = config.BACKUP_DIR
MEDIA_COPY = BACKUP_DIR / "media"
NIGHT_HOUR = 3
KEEP_DAYS, KEEP_MONTHS, KEEP_BEFORE_RESTORE = 14, 12, 3
# Files that sit next to the code when the app isn't in Docker (config.SETTINGS_DIR)
SETTINGS = {"races.json", "pace_exclude.json", "skipped.json", "run_notes.json", "shoes.json", "new_runs.json", "goals.json"}
PRIVATE = {"push.json", "strava-tokens.json", config.STRAVA_TOKENS.name}     # keys and tokens stay out
NIGHTLY = re.compile(r"^runlog-(\d{4}-\d\d-\d\d)\.zip$")
BEFORE = re.compile(r"^runlog-before-restore-[\d-]+\.zip$")
SAFE = re.compile(r"^(?:(?:tracks|media)/)?\w[\w.-]*$")       # the only names a restore will write
_lock = threading.Lock()
_error: dict = {}                    # why the last try failed, until one works


def _files() -> dict[str, Path]:
    """What goes in the zip, by the name it has there."""
    out = {f.name: f for f in sorted(config.DATA_DIR.glob("*.json"))}
    out |= {n: config.SETTINGS_DIR / n for n in sorted(SETTINGS)}
    out |= {f"tracks/{f.name}": f for f in sorted((config.DATA_DIR / "tracks").glob("*.json"))}
    return {n: f for n, f in out.items() if n not in PRIVATE and not f.name.startswith(".") and f.is_file()}


def _read(path: Path) -> bytes:
    """A data file's contents. One that isn't whole may be being written this moment, so it gets another go."""
    for _ in range(5):
        raw = path.read_bytes()
        try:
            json.loads(raw)
            return raw
        except ValueError:
            time.sleep(0.2)
    log.warning("%s isn't valid JSON: backed up as it is", path.name)
    return raw


def _photos(index: bytes | None) -> set[str]:
    """The photo and video files a media.json mentions."""
    items = json.loads(index or b"{}").get("items", {})
    names = {i.get(k) for group in items.values() for i in group for k in ("file", "thumb")}
    return {n for n in names if n and SAFE.match(n)}


def _write_zip(out, photos: bool) -> bytes | None:
    """Write the data files (and the photos too, if asked) to `out`. Returns the media.json that went in."""
    index = None
    with zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED) as z:
        for name, path in _files().items():
            raw = _read(path)
            if name == "media.json":
                index = raw
            z.writestr(name, raw)
        for name in sorted(_photos(index)) if photos else ():
            src = config.DATA_DIR / "media" / name
            if src.is_file():                          # already compressed, so stored as they are
                z.write(src, f"media/{name}", zipfile.ZIP_STORED)
            else:
                log.warning("Photo %s is missing, so it isn't in the backup", name)
    return index


def _copy(src: Path, dst: Path) -> None:
    """Copy a file so that `dst` is only ever missing or whole."""
    tmp = dst.with_name(f".{dst.name}.tmp")
    try:
        shutil.copyfile(src, tmp)
        os.replace(tmp, dst)
    finally:
        tmp.unlink(missing_ok=True)


def _save(name: str) -> Path:
    """One zip in BACKUP_DIR, checked before it takes its name, and any photos not copied yet."""
    MEDIA_COPY.mkdir(parents=True, exist_ok=True)
    fd, tmp = tempfile.mkstemp(prefix=".backup-", suffix=".tmp", dir=BACKUP_DIR)
    try:
        with os.fdopen(fd, "wb") as f:
            index = _write_zip(f, photos=False)
            f.flush()
            os.fsync(f.fileno())
        with zipfile.ZipFile(tmp) as z:
            bad = z.testzip()
        if bad:
            raise OSError(f"{bad} didn't write properly")
        for photo in _photos(index):
            src, dst = config.DATA_DIR / "media" / photo, MEDIA_COPY / photo
            if not dst.exists() and src.is_file():
                _copy(src, dst)
        os.replace(tmp, BACKUP_DIR / name)
    finally:
        Path(tmp).unlink(missing_ok=True)
    return BACKUP_DIR / name


def _kept() -> list[Path]:
    """The nightly backups, newest first."""
    return sorted((f for f in BACKUP_DIR.glob("runlog-*.zip") if NIGHTLY.match(f.name)), reverse=True) if BACKUP_DIR.is_dir() else []


def _tidy() -> None:
    """Delete backups past their time, then copied photos that no remaining backup mentions."""
    nightly = _kept()
    months: dict[str, Path] = {}
    for f in nightly:                                  # newest first, so each month ends up with its earliest
        months[f.name[7:14]] = f
    keep = {*nightly[:KEEP_DAYS], *[months[m] for m in sorted(months, reverse=True)[:KEEP_MONTHS]]}
    before = sorted((f for f in BACKUP_DIR.glob("runlog-before-restore-*.zip") if BEFORE.match(f.name)), reverse=True)
    for f in [*(f for f in nightly if f not in keep), *before[KEEP_BEFORE_RESTORE:]]:
        f.unlink()
    wanted: set[str] = set()
    for f in [*keep, *before[:KEEP_BEFORE_RESTORE]]:   # one that can't be read stops here, before any photo goes
        with zipfile.ZipFile(f) as z:
            if "media.json" in z.namelist():
                wanted |= _photos(z.read("media.json"))
    for f in MEDIA_COPY.iterdir():
        if f.is_file() and f.name not in wanted:
            f.unlink()


def run() -> Path:
    """Make today's backup (replacing an earlier one from today) and tidy up old ones."""
    with _lock:
        try:
            out = _save(f"runlog-{datetime.now().date().isoformat()}.zip")
        except Exception as e:
            _error.update(message=str(e) or type(e).__name__)
            raise
        _error.clear()
        try:
            _tidy()
        except Exception:
            log.exception("Tidying old backups failed (the new one is fine)")
        return out


def due(now: datetime | None = None) -> bool:
    """Is there no backup at all, or none from today and it's past NIGHT_HOUR?"""
    now, kept = now or datetime.now(), _kept()
    return not kept or (now.hour >= NIGHT_HOUR and NIGHTLY.match(kept[0].name)[1] < now.date().isoformat())


def loop() -> None:
    """In the background while the app runs. A backup that fails is tried again in an hour."""
    time.sleep(30)
    while True:
        try:
            if due():
                started = time.time()
                out = run()
                log.info("Backed up to %s in %.1f s", out, time.time() - started)
        except Exception:
            log.exception("Backup failed")
        time.sleep(3600)


def status() -> dict:
    """For the Backups row in More."""
    kept = _kept()
    try:
        same_disk = BACKUP_DIR.stat().st_dev == config.DATA_DIR.stat().st_dev
    except OSError:
        same_disk = None
    last = datetime.fromtimestamp(kept[0].stat().st_mtime).isoformat(timespec="seconds") if kept else None
    return {"available": True, "last": last, "count": len(kept), "same_disk": same_disk, "error": _error.get("message")}


def download():
    """Everything as it is now, photos included, in a temporary file that deletes itself when closed."""
    config.DATA_DIR.mkdir(parents=True, exist_ok=True)
    f = tempfile.TemporaryFile(dir=config.DATA_DIR)
    try:
        _write_zip(f, photos=True)
        size = f.tell()
        f.seek(0)
        return f, size
    except Exception:
        f.close()
        raise


def restore(path: Path) -> dict:
    """Put a backup's files back over the current ones, after saving how things are now. Files the backup doesn't have
    are left alone. Nothing is changed unless the whole zip reads properly."""
    with zipfile.ZipFile(path) as z:
        bad = z.testzip()
        if bad:
            raise ValueError(f"{bad} in that zip is damaged")
        names = [n for n in z.namelist() if SAFE.match(n) and n not in PRIVATE and (n.endswith(".json") or n.startswith("media/"))]
        if not names or not {"runs.json", "gym.json", "run_notes.json", "media.json", "goals.json"} & set(names):
            raise ValueError("That isn't a Run Log backup")
        for n in names:
            if n.endswith(".json"):
                try:
                    json.loads(z.read(n))
                except ValueError as e:
                    raise ValueError(f"{n} in that backup isn't readable") from e
        with _lock:
            before = _save(f"runlog-before-restore-{datetime.now():%Y-%m-%d-%H%M%S}.zip") if _files() else None
            media = config.DATA_DIR / "media"
            for d in (config.DATA_DIR / "tracks", media):
                d.mkdir(parents=True, exist_ok=True)
            # photos first, so the list of them never points at one that isn't there yet
            for n in sorted(names, key=lambda n: (not n.startswith("media/"), n)):
                dst = (config.SETTINGS_DIR if n in SETTINGS else config.DATA_DIR) / n
                tmp = dst.with_name(f".{dst.name}.tmp")
                try:
                    with z.open(n) as src, open(tmp, "wb") as out:
                        shutil.copyfileobj(src, out)
                    os.replace(tmp, dst)
                finally:
                    tmp.unlink(missing_ok=True)
            missing = 0
            for photo in _photos(z.read("media.json")) if "media.json" in names else ():
                if (media / photo).exists():
                    continue
                copy = next((d / photo for d in (path.parent / "media", MEDIA_COPY) if (d / photo).is_file()), None)
                if copy:
                    _copy(copy, media / photo)
                else:
                    missing += 1
    return {"files": len(names), "missing_photos": missing, "before": before}


def main(args: list[str]) -> int:
    logging.basicConfig(level=logging.INFO, format="%(message)s")
    if not args:
        print(f"Backed up to {run()}")
    elif args == ["list"]:
        for f in sorted(BACKUP_DIR.glob("runlog-*.zip")):
            print(f"{f}  {f.stat().st_size / 1e6:.1f} MB")
    elif len(args) == 2 and args[0] == "restore":
        try:
            got = restore(Path(args[1]))
        except (OSError, ValueError, zipfile.BadZipFile) as e:
            print(f"Nothing restored: {e}" if not isinstance(e, OSError) else f"Restore stopped: {e}")
            return 1
        print(f"Restored {got['files']} files from {args[1]}.")
        if got["before"]:
            print(f"How things were before is in {got['before']}")
        if got["missing_photos"]:
            print(f"{got['missing_photos']} photo files weren't in the backup or its media folder.")
    else:
        print(__doc__)
        return 2
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
