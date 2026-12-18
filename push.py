"""Notifications on your phone (Web Push), for the Run Log app on your Home Screen.

The Pi signs each message with its own key (VAPID, made the first time it's needed and kept in the data folder)
and hands it to the push service your phone's browser chose (Apple's for an iPhone), which delivers it.
iPhones only allow this for a site added to the Home Screen (iOS 16.4+), after you tap "Turn on notifications" in it.
"""
from __future__ import annotations

import base64
import json
import logging
import threading
from datetime import datetime

import garmin_sync

log = logging.getLogger(__name__)

KEY_FILE = garmin_sync.DATA_DIR / "vapid.pem"        # private: never leaves the Pi
SUBS_FILE = garmin_sync.DATA_DIR / "push.json"       # the phones (and browsers) that turned notifications on
_lock = threading.Lock()


def available() -> bool:
    try:
        import pywebpush  # noqa: F401
        return True
    except ImportError:
        return False


def public_key() -> str:
    """The key the page subscribes with (base64url, uncompressed P-256 point). Makes the key pair the first time."""
    from cryptography.hazmat.primitives.serialization import Encoding, PublicFormat
    from py_vapid import Vapid01
    with _lock:
        if KEY_FILE.exists():
            v = Vapid01.from_file(str(KEY_FILE))
        else:
            KEY_FILE.parent.mkdir(parents=True, exist_ok=True)
            v = Vapid01()
            v.generate_keys()
            v.save_key(str(KEY_FILE))
            KEY_FILE.chmod(0o600)
    raw = v.public_key.public_bytes(Encoding.X962, PublicFormat.UncompressedPoint)
    return base64.urlsafe_b64encode(raw).rstrip(b"=").decode()


def _subs() -> list[dict]:
    try:
        return json.loads(SUBS_FILE.read_text()).get("subs", []) if SUBS_FILE.exists() else []
    except ValueError:
        return []


def _save(subs: list[dict]) -> None:
    SUBS_FILE.parent.mkdir(parents=True, exist_ok=True)
    tmp = SUBS_FILE.with_name(".push.json.tmp")
    tmp.write_text(json.dumps({"subs": subs}, indent=1))
    tmp.replace(SUBS_FILE)


def subscribed(endpoint: str | None) -> bool:
    return bool(endpoint) and any(s["sub"].get("endpoint") == endpoint for s in _subs())


def subscribe(sub: dict, contact: str, device: str = "") -> None:
    """Remember a browser's subscription. `contact` (the site's own address) goes in each message's signature, as
    push services ask for a way to reach the sender."""
    if not isinstance(sub, dict) or not str(sub.get("endpoint", "")).startswith("https://") or not sub.get("keys"):
        raise ValueError("That isn't a push subscription")
    with _lock:
        subs = [s for s in _subs() if s["sub"]["endpoint"] != sub["endpoint"]]
        subs.append({"sub": {"endpoint": sub["endpoint"], "keys": sub["keys"]}, "contact": contact, "device": device[:120],
                     "added": datetime.now().isoformat(timespec="seconds")})
        _save(subs)


def unsubscribe(endpoint: str) -> None:
    with _lock:
        _save([s for s in _subs() if s["sub"]["endpoint"] != endpoint])


def notify(title: str, body: str, url: str = "/", only: str | None = None) -> int:
    """Send to every subscribed phone (or just the one with endpoint `only`). Returns how many it reached;
    subscriptions the push service says are gone are forgotten."""
    from pywebpush import WebPushException, webpush
    public_key()                                         # makes the key if this is the first time
    sent, gone = 0, []
    for s in _subs():
        if only and s["sub"]["endpoint"] != only:
            continue
        try:
            webpush(s["sub"], json.dumps({"title": title, "body": body, "url": url}),
                    vapid_private_key=str(KEY_FILE), vapid_claims={"sub": s.get("contact") or "mailto:runlog@localhost"},
                    ttl=7 * 24 * 3600, timeout=20)
            sent += 1
        except WebPushException as e:
            code = getattr(e.response, "status_code", None)
            if code in (404, 410):
                gone.append(s["sub"]["endpoint"])
            log.warning("Push to %s failed: %s", s.get("device") or "a device", e)
        except Exception:
            log.exception("Push failed")
    if gone:
        with _lock:
            _save([s for s in _subs() if s["sub"]["endpoint"] not in gone])
    return sent
