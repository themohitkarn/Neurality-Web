import os

import requests
from flask import current_app, request


def verify_turnstile(payload):
    secret = current_app.config.get("TURNSTILE_SECRET_KEY") or os.getenv("TURNSTILE_SECRET_KEY")
    token = (payload or {}).get("captcha_token") or (payload or {}).get("cf-turnstile-response")
    if not secret:
        return current_app.config.get("ENVIRONMENT", "development") != "production"
    if not token:
        return False
    try:
        response = requests.post(
            "https://challenges.cloudflare.com/turnstile/v0/siteverify",
            data={"secret": secret, "response": token, "remoteip": request.remote_addr},
            timeout=(3, 5),
        )
        response.raise_for_status()
        return bool(response.json().get("success"))
    except (requests.RequestException, ValueError):
        return False
