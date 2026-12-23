"""Import this before any of the app's modules: it points them at one temporary folder, so tests never see your own data."""
import os
import sys
import tempfile
from pathlib import Path

_tmp = tempfile.TemporaryDirectory()
FOLDER = _tmp.name
os.environ["RUNLOG_DATA"] = FOLDER
for name in ("RUNLOG_BACKUPS", "GARMINTOKENS", "STRAVA_TOKENS"):
    os.environ.pop(name, None)
sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
