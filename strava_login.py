"""One-time Strava connection.

Run this in your own terminal:  python strava_login.py

1. Asks for your Strava API app's Client ID and Client Secret
   (from https://www.strava.com/settings/api).
2. Opens Strava in your browser so you can approve read access to your activities.
3. Strava redirects back to a tiny server on localhost, which swaps the one-time code for
   tokens and saves them to ~/.strava/tokens.json (readable only by you).
"""

from __future__ import annotations

import getpass
import http.server
import secrets
import sys
import threading
import urllib.parse
import webbrowser

import strava_sync

PORT = 8721
REDIRECT = f"http://localhost:{PORT}/callback"
SCOPE = "read,activity:read_all"   # read_all so private runs' titles/descriptions are included


def main() -> int:
    print("Strava connection\n")
    client_id = input("Client ID: ").strip()
    client_secret = getpass.getpass("Client Secret (hidden): ").strip()
    state = secrets.token_urlsafe(16)
    result: dict = {}

    class Handler(http.server.BaseHTTPRequestHandler):
        def do_GET(self):
            q = urllib.parse.parse_qs(urllib.parse.urlparse(self.path).query)
            if not self.path.startswith("/callback"):
                self.send_response(404); self.end_headers(); return
            if q.get("state", [""])[0] != state:
                result["error"] = "State mismatch - please try again."
            elif "error" in q:
                result["error"] = f"Strava said: {q['error'][0]}"
            elif "activity:read_all" not in q.get("scope", [""])[0]:
                result["error"] = "Please leave 'View data about your private activities' ticked and try again."
            else:
                result["code"] = q["code"][0]
            msg = result.get("error") or "Strava connected - you can close this tab and go back to the terminal."
            self.send_response(200)
            self.send_header("Content-Type", "text/html; charset=utf-8")
            self.end_headers()
            self.wfile.write(f"<h2 style='font-family:sans-serif'>{msg}</h2>".encode())
            threading.Thread(target=self.server.shutdown, daemon=True).start()

        def log_message(self, *a):
            pass

    url = strava_sync.AUTH_URL + "?" + urllib.parse.urlencode({
        "client_id": client_id, "redirect_uri": REDIRECT, "response_type": "code",
        "approval_prompt": "auto", "scope": SCOPE, "state": state})
    server = http.server.HTTPServer(("127.0.0.1", PORT), Handler)
    print("\nOpening Strava in your browser. If it doesn't open, visit:\n" + url + "\n")
    webbrowser.open(url)
    server.serve_forever()

    if "error" in result:
        print(result["error"])
        return 1
    try:
        tok = strava_sync.exchange_code(client_id, client_secret, result["code"])
    except Exception as e:
        print(f"Couldn't get tokens from Strava: {e}\nCheck the Client ID / Secret and try again.")
        return 1
    print(f"Connected to Strava as {tok['athlete'] or 'you'}. Tokens saved to {strava_sync.TOKEN_FILE}")
    print("Now click Sync in the dashboard.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
