from datetime import datetime, timedelta, timezone
from functools import wraps

import jwt
from flask import current_app, g, jsonify, request


import hashlib
import hmac
import os
import secrets
import uuid

def hash_token(token):
    return hashlib.sha256(token.encode()).hexdigest()

def generate_access_token(user_id, session_id=None, token_version=None):
    if token_version is None:
        try:
            from extensions import db
            from models.user import User
            user = db.session.get(User, user_id)
            token_version = getattr(user, "token_version", 1) if user else 1
        except Exception:
            token_version = 1

    now = datetime.now(timezone.utc)
    payload = {
        "iss": "neurality",
        "aud": "neurality-api",
        "sub": str(user_id),
        "user_id": user_id,
        "ver": token_version,
        "jti": str(uuid.uuid4()),
        "iat": now,
        "nbf": now,
        "exp": now + timedelta(minutes=15),
    }
    if session_id:
        payload["sid"] = session_id
        payload["session_id"] = session_id
    return jwt.encode(payload, current_app.config["JWT_SECRET_KEY"], algorithm="HS256")


def generate_refresh_token_in_db(user_id, session_id):
    from extensions import db
    from models.device_session import DeviceSession

    token = secrets.token_hex(32)
    session = db.session.get(DeviceSession, session_id)
    if session:
        session.refresh_token = hash_token(token)
        session.expires_at = datetime.utcnow() + timedelta(days=30)
        db.session.flush()
        return token
    return None


def rotate_refresh_token(old_token):
    from extensions import db
    from models.device_session import DeviceSession
    from models.user import User
    from utils.redis_service import RedisService

    old_hash = hash_token(old_token)

    # 1. Check if this is a reused / already revoked refresh token (Token Reuse Attack)
    revoked_info = RedisService.get(f"neurality:revoked_refresh_token:{old_hash}")
    if revoked_info:
        user_id = revoked_info.get("user_id")
        session_id = revoked_info.get("session_id")
        current_app.logger.warning(
            f"[SECURITY BREACH ALERT] Refresh token reuse detected! User ID: {user_id}, Session ID: {session_id}. "
            f"Revoking token family & session immediately."
        )
        if session_id:
            session = db.session.get(DeviceSession, session_id)
            if session:
                db.session.delete(session)
                db.session.commit()
        return None, None

    # 2. Find active session matching old token
    session = DeviceSession.query.filter_by(refresh_token=old_hash).first()
    if not session:
        return None, None

    now = datetime.now(timezone.utc).replace(tzinfo=None)
    if session.expires_at and session.expires_at <= now:
        db.session.delete(session)
        db.session.commit()
        return None, None

    # 3. Store old token in Redis revoked list with 24-hour TTL for reuse detection
    RedisService.set(
        f"neurality:revoked_refresh_token:{old_hash}",
        {"user_id": session.user_id, "session_id": session.id},
        ttl=86400
    )

    # 4. Rotate token to prevent replay attacks
    new_token = secrets.token_hex(32)
    session.refresh_token = hash_token(new_token)
    session.last_active = datetime.now(timezone.utc).replace(tzinfo=None)
    session.expires_at = now + timedelta(days=30)
    db.session.commit()

    # 5. Fetch user to check ban status & token_version
    user = db.session.get(User, session.user_id)
    if not user or getattr(user, "account_type", None) == "banned":
        db.session.delete(session)
        db.session.commit()
        return None, None
    token_ver = getattr(user, "token_version", 1)

    new_access_token = generate_access_token(session.user_id, session_id=session.id, token_version=token_ver)
    return new_access_token, new_token


def generate_password_reset_token(user_id):
    """Generates a secure, 10-minute single-use password reset token with standard claims."""
    now = datetime.now(timezone.utc)
    payload = {
        "iss": "neurality",
        "aud": "neurality-password-reset",
        "sub": str(user_id),
        "user_id": user_id,
        "purpose": "password_reset",
        "jti": str(uuid.uuid4()),
        "iat": now,
        "nbf": now,
        "exp": now + timedelta(minutes=10),
    }
    return jwt.encode(payload, current_app.config["JWT_SECRET_KEY"], algorithm="HS256")


def verify_password_reset_token(token):
    """Verifies a password reset token and checks single-use status in Redis."""
    from utils.redis_service import RedisService
    try:
        payload = jwt.decode(
            token,
            current_app.config["JWT_SECRET_KEY"],
            algorithms=["HS256"],
            options={"verify_aud": False}
        )
        if payload.get("purpose") != "password_reset":
            return None
        
        jti = payload.get("jti")
        if jti and RedisService.get(f"neurality:used_reset_jti:{jti}"):
            return None
            
        return payload
    except jwt.ExpiredSignatureError:
        return None
    except jwt.InvalidTokenError:
        return None


def invalidate_password_reset_token(jti):
    """Marks a password reset token as used in Redis."""
    from utils.redis_service import RedisService
    if jti:
        RedisService.set(f"neurality:used_reset_jti:{jti}", True, ttl=1800)


def generate_token(user_id, session_id=None):
    return generate_access_token(user_id, session_id)


def decode_token(token):
    try:
        return jwt.decode(
            token,
            current_app.config["JWT_SECRET_KEY"],
            algorithms=["HS256"],
            options={"verify_aud": False}
        )
    except jwt.ExpiredSignatureError:
        return None
    except jwt.InvalidTokenError:
        return None


def extract_bearer_token():
    authorization = request.headers.get("Authorization", "")
    if authorization.startswith("Bearer "):
        return authorization.split(" ", 1)[1].strip()
    return None


def get_current_user_optional():
    from extensions import db
    from models.user import User
    from models.device_session import DeviceSession

    token = extract_bearer_token()
    if not token:
        return None

    payload = decode_token(token)
    if not payload:
        return None

    user_id = payload.get("user_id") or (int(payload["sub"]) if payload.get("sub") else None)
    if not user_id:
        return None

    session_id = payload.get("sid") or payload.get("session_id")
    if session_id:
        session_exists = db.session.get(DeviceSession, session_id)
        if not session_exists or (session_exists.expires_at and session_exists.expires_at <= datetime.utcnow()):
            return None

    user = db.session.get(User, user_id)
    if not user or getattr(user, "account_type", None) == "banned":
        return None

    # Verify token_version
    token_ver = payload.get("ver")
    if token_ver is not None and token_ver != getattr(user, "token_version", 1):
        return None

    g.current_user = user
    return user


def token_required(view_func):
    @wraps(view_func)
    def wrapper(*args, **kwargs):
        if request.method == "OPTIONS":
            return view_func(*args, **kwargs)

        from extensions import db
        from models.user import User
        from models.device_session import DeviceSession

        token = extract_bearer_token()
        if not token:
            return jsonify({"message": "Missing authorization token."}), 401

        payload = decode_token(token)
        if not payload:
            return jsonify({"message": "Invalid or expired token."}), 401

        user_id = payload.get("user_id") or (int(payload["sub"]) if payload.get("sub") else None)
        if not user_id:
            return jsonify({"message": "Invalid token claims."}), 401

        session_id = payload.get("sid") or payload.get("session_id")
        if session_id:
            session_exists = db.session.get(DeviceSession, session_id)
            if not session_exists or (session_exists.expires_at and session_exists.expires_at <= datetime.utcnow()):
                return jsonify({"message": "Session expired or logged out."}), 401

        user = db.session.get(User, user_id)
        if not user:
            return jsonify({"message": "User not found."}), 404

        if getattr(user, "account_type", None) == "banned":
            return jsonify({"message": "This account has been suspended."}), 403

        # Validate token_version for global instant revocation (e.g. password change / security reset)
        token_ver = payload.get("ver")
        if token_ver is not None and token_ver != getattr(user, "token_version", 1):
            return jsonify({"message": "Session revoked. Please log in again."}), 401

        g.current_user = user
        g.current_session_id = session_id
        return view_func(*args, **kwargs)

    return wrapper


def internal_api_required(view_func):
    """Require a shared X-Internal-Secret header verified in constant time."""
    @wraps(view_func)
    def wrapper(*args, **kwargs):
        if request.method == "OPTIONS":
            return view_func(*args, **kwargs)

        expected_secret = current_app.config.get("INTERNAL_API_SECRET") or os.getenv("INTERNAL_API_SECRET") or ""
        if not expected_secret:
            return jsonify({"message": "Internal endpoint is not configured."}), 503

        provided_secret = request.headers.get("X-Internal-Secret") or ""
        if not provided_secret or not hmac.compare_digest(provided_secret.encode("utf-8"), expected_secret.encode("utf-8")):
            return jsonify({"message": "Unauthorized internal request."}), 401

        return view_func(*args, **kwargs)

    return wrapper
