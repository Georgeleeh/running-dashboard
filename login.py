"""One-time Garmin Connect sign-in.

Run this in your own terminal:  python login.py

It asks for your Garmin email + password (and an MFA code if your account has
two-step verification), exchanges them for OAuth tokens, and saves ONLY the
tokens to ~/.garminconnect. Your password is never written to disk. The web
app then reuses (and auto-refreshes) those tokens.
"""

from __future__ import annotations

import getpass
import sys

from garminconnect import (
    Garmin,
    GarminConnectAuthenticationError,
    GarminConnectConnectionError,
    GarminConnectTooManyRequestsError,
)

from garmin_sync import TOKENSTORE


def main() -> int:
    print("Garmin Connect sign-in")
    print(f"Tokens will be saved to {TOKENSTORE}\n")

    email = input("Garmin email: ").strip()
    password = getpass.getpass("Garmin password (hidden): ")

    def prompt_mfa() -> str:
        return input("MFA code (check your email / authenticator app): ").strip()

    client = Garmin(email=email, password=password, prompt_mfa=prompt_mfa)
    TOKENSTORE.mkdir(mode=0o700, parents=True, exist_ok=True)
    try:
        client.login(str(TOKENSTORE))
        # login() dumps tokens when a tokenstore path is given; dump again to be sure.
        client.client.dump(str(TOKENSTORE))
    except GarminConnectTooManyRequestsError:
        print("\nGarmin is rate-limiting logins. Wait 15-30 minutes and try again.")
        return 1
    except GarminConnectAuthenticationError as e:
        print(f"\nSign-in failed: {e}")
        return 1
    except GarminConnectConnectionError as e:
        print(f"\nCouldn't reach Garmin: {e}")
        return 1

    name = client.get_full_name() or "runner"
    print(f"\nSigned in as {name}. Tokens saved - you can now run: python app.py")
    return 0


if __name__ == "__main__":
    sys.exit(main())
