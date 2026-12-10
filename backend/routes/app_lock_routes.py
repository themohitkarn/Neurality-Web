import json
import math
import re
import secrets
from datetime import datetime, timedelta

import argon2
from argon2.exceptions import InvalidHashError, VerificationError, VerifyMismatchError
from flask import Blueprint, current_app, g, jsonify, request
from sqlalchemy.exc import IntegrityError
from webauthn import (
    generate_authentication_options,
    generate_registration_options,
    verify_authentication_response,
    verify_registration_response,
)
from webauthn.helpers import base64url_to_bytes, bytes_to_base64url, options_to_json_dict
from webauthn.helpers.exceptions import WebAuthnException
from webauthn.helpers.structs import (
    AuthenticatorSelectionCriteria,
    AuthenticatorTransport,
    PublicKeyCredentialDescriptor,
    ResidentKeyRequirement,
    UserVerificationRequirement,
)

from extensions import db, limiter
from models.user import User
from models.webauthn_credential import WebAuthnCredential
from utils.jwt_helper import token_required
from utils.redis_service import RedisService

app_lock_bp = Blueprint("app_lock", __name__)

PIN_REGEX = re.compile(r"^\d{4,8}$")
CHALLENGE_ID_REGEX = re.compile(r"^[A-Za-z0-9_-]{8,128}$")
MAX_FAILED_ATTEMPTS = 5
BASE_LOCKOUT_SECONDS = 30
MAX_LOCKOUT_SECONDS = 3600

PIN_HASHER = argon2.PasswordHasher(
    time_cost=3,
    memory_cost=65536,
    parallelism=1,
    hash_len=32,
    salt_len=16,
    type=argon2.Type.ID,
)

VALID_TRANSPORTS = {item.value: item for item in AuthenticatorTransport}


def _utc_iso(dt):
    if not dt:
        return None
    return dt.isoformat() + "Z" if not dt.tzinfo else dt.isoformat()


def _parse_theme_metadata(user):
    if not user.theme_metadata:
        return {}
    try:
        parsed = json.loads(user.theme_metadata)
        return parsed if isinstance(parsed, dict) else {}
    except Exception:
        return {}


def _set_biometric_lock_flag(user, enabled):
    meta = _parse_theme_metadata(user)
    meta["biometric_lock_enabled"] = bool(enabled)
    user.theme_metadata = json.dumps(meta)


def _clear_lockout_state(user):
    user.app_lock_failed_attempts = 0
    user.app_lock_lockout_count = 0
    user.app_lock_lockout_until = None


def _get_active_lockout_seconds(user, now):
    if not user.app_lock_lockout_until:
        return 0
    if user.app_lock_lockout_until <= now:
        return 0
    return max(1, math.ceil((user.app_lock_lockout_until - now).total_seconds()))


def _maybe_disable_unconfigured_lock(user):
    remaining_passkeys = WebAuthnCredential.query.filter_by(user_id=user.id).count()
    if not user.app_lock_pin_hash and remaining_passkeys == 0:
        _set_biometric_lock_flag(user, False)
        _clear_lockout_state(user)
    return remaining_passkeys


def _get_locked_user(user_id):
    return db.session.query(User).filter(User.id == user_id).with_for_update().first()


def _get_webauthn_config():
    rp_id = (current_app.config.get("WEBAUTHN_RP_ID") or "").strip()
    rp_name = (current_app.config.get("WEBAUTHN_RP_NAME") or "Neurality").strip() or "Neurality"
    raw_origins = current_app.config.get("WEBAUTHN_ORIGINS") or []
    origins = [
        origin.strip().rstrip("/")
        for origin in raw_origins
        if isinstance(origin, str) and origin.strip()
    ]
    ttl = int(current_app.config.get("WEBAUTHN_CHALLENGE_TTL_SECONDS") or 300)
    return rp_id, rp_name, origins, max(60, ttl)


def _check_request_origin(allowed_origins):
    req_origin = (request.headers.get("Origin") or "").strip().rstrip("/")
    if req_origin and req_origin not in allowed_origins:
        return False
    return True


def _build_descriptors(credentials):
    descriptors = []
    for cred in credentials:
        try:
            cred_bytes = base64url_to_bytes(cred.credential_id)
        except Exception:
            continue
        transports = None
        if cred.transports:
            try:
                raw_transports = json.loads(cred.transports)
                if isinstance(raw_transports, list):
                    mapped = [
                        VALID_TRANSPORTS[t]
                        for t in raw_transports
                        if isinstance(t, str) and t in VALID_TRANSPORTS
                    ]
                    if mapped:
                        transports = mapped
            except Exception:
                transports = None
        descriptors.append(PublicKeyCredentialDescriptor(id=cred_bytes, transports=transports))
    return descriptors


def _challenge_key(flow, user_id, challenge_id):
    return f"webauthn:challenge:{flow}:{user_id}:{challenge_id}"


def _issue_challenge(flow, user_id, challenge_bytes, rp_id, origins, ttl):
    challenge_id = secrets.token_urlsafe(24)
    key = _challenge_key(flow, user_id, challenge_id)
    RedisService.set(
        key,
        {
            "challenge": bytes_to_base64url(challenge_bytes),
            "rp_id": rp_id,
            "origins": origins,
        },
        ttl=ttl,
    )
    return challenge_id


def _consume_challenge(flow, user_id, challenge_id):
    if not isinstance(challenge_id, str) or not CHALLENGE_ID_REGEX.fullmatch(challenge_id):
        return None
    key = _challenge_key(flow, user_id, challenge_id)
    data = RedisService.get(key)
    RedisService.delete(key)
    return data if isinstance(data, dict) else None


def _build_status_payload(user):
    now = datetime.utcnow()
    retry_after = _get_active_lockout_seconds(user, now)
    meta = _parse_theme_metadata(user)
    passkeys = (
        WebAuthnCredential.query.filter_by(user_id=user.id)
        .order_by(WebAuthnCredential.created_at.desc())
        .all()
    )
    rp_id, _, origins, _ = _get_webauthn_config()
    return {
        "has_pin": bool(user.app_lock_pin_hash),
        "passkeys": [p.to_dict() for p in passkeys],
        "passkey_count": len(passkeys),
        "biometric_lock_enabled": bool(meta.get("biometric_lock_enabled", False)),
        "failed_attempts": int(user.app_lock_failed_attempts or 0),
        "lockout_count": int(user.app_lock_lockout_count or 0),
        "locked_until": _utc_iso(user.app_lock_lockout_until) if retry_after > 0 else None,
        "is_locked_out": retry_after > 0,
        "retry_after_seconds": retry_after,
        "attempts_remaining": max(0, MAX_FAILED_ATTEMPTS - int(user.app_lock_failed_attempts or 0))
        if retry_after == 0
        else 0,
        "webauthn_configured": bool(rp_id and origins),
    }


@app_lock_bp.get("/status")
@token_required
@limiter.limit("60 per minute")
def get_app_lock_status():
    return jsonify(_build_status_payload(g.current_user))


@app_lock_bp.post("/pin/set")
@token_required
@limiter.limit("10 per minute")
def set_app_lock_pin():
    payload = request.get_json(silent=True) or {}
    pin = payload.get("pin")
    enable_lock = payload.get("enable_lock", True)

    if not isinstance(pin, str) or not PIN_REGEX.fullmatch(pin):
        return jsonify({"message": "PIN must be 4 to 8 numeric digits."}), 400
    if not isinstance(enable_lock, bool):
        return jsonify({"message": "Invalid enable_lock value."}), 400

    try:
        user = _get_locked_user(g.current_user.id)
        if not user:
            return jsonify({"message": "Account not found."}), 404
        if user.app_lock_pin_hash:
            return jsonify({"message": "An App Lock PIN is already set. Use change PIN instead."}), 409

        user.app_lock_pin_hash = PIN_HASHER.hash(pin)
        _clear_lockout_state(user)
        if enable_lock:
            _set_biometric_lock_flag(user, True)
        db.session.commit()
    except Exception:
        db.session.rollback()
        current_app.logger.exception("Failed to set app-lock PIN.")
        return jsonify({"message": "Unable to save App Lock PIN."}), 500

    return jsonify(
        {
            "message": "App Lock PIN enabled.",
            "status": _build_status_payload(user),
            "user": user.to_dict(viewer_id=user.id, include_email=True, include_settings=True),
        }
    ), 201


@app_lock_bp.post("/pin/change")
@token_required
@limiter.limit("10 per minute")
def change_app_lock_pin():
    payload = request.get_json(silent=True) or {}
    password = payload.get("password")
    new_pin = payload.get("new_pin")

    if not isinstance(password, str) or not password:
        return jsonify({"message": "Your account password is required to change the PIN."}), 400
    if not isinstance(new_pin, str) or not PIN_REGEX.fullmatch(new_pin):
        return jsonify({"message": "New PIN must be 4 to 8 numeric digits."}), 400

    if not g.current_user.check_password(password):
        return jsonify({"message": "Incorrect account password."}), 401

    try:
        user = _get_locked_user(g.current_user.id)
        if not user:
            return jsonify({"message": "Account not found."}), 404
        if not user.app_lock_pin_hash:
            return jsonify({"message": "No App Lock PIN is currently set."}), 400

        user.app_lock_pin_hash = PIN_HASHER.hash(new_pin)
        _clear_lockout_state(user)
        db.session.commit()
    except Exception:
        db.session.rollback()
        current_app.logger.exception("Failed to change app-lock PIN.")
        return jsonify({"message": "Unable to change App Lock PIN."}), 500

    return jsonify(
        {
            "message": "App Lock PIN updated successfully.",
            "status": _build_status_payload(user),
            "user": user.to_dict(viewer_id=user.id, include_email=True, include_settings=True),
        }
    )


@app_lock_bp.post("/pin/remove")
@token_required
@limiter.limit("10 per minute")
def remove_app_lock_pin():
    payload = request.get_json(silent=True) or {}
    password = payload.get("password")

    if not isinstance(password, str) or not password:
        return jsonify({"message": "Your account password is required to remove the PIN."}), 400
    if not g.current_user.check_password(password):
        return jsonify({"message": "Incorrect account password."}), 401

    try:
        user = _get_locked_user(g.current_user.id)
        if not user:
            return jsonify({"message": "Account not found."}), 404
        if not user.app_lock_pin_hash:
            return jsonify({"message": "No App Lock PIN is currently set."}), 400

        user.app_lock_pin_hash = None
        _clear_lockout_state(user)
        _maybe_disable_unconfigured_lock(user)
        db.session.commit()
    except Exception:
        db.session.rollback()
        current_app.logger.exception("Failed to remove app-lock PIN.")
        return jsonify({"message": "Unable to remove App Lock PIN."}), 500

    return jsonify(
        {
            "message": "App Lock PIN removed.",
            "status": _build_status_payload(user),
            "user": user.to_dict(viewer_id=user.id, include_email=True, include_settings=True),
        }
    )


@app_lock_bp.post("/pin/verify")
@token_required
@limiter.limit("20 per minute")
def verify_app_lock_pin():
    payload = request.get_json(silent=True) or {}
    pin = payload.get("pin")

    if not isinstance(pin, str) or not PIN_REGEX.fullmatch(pin):
        return jsonify({"message": "PIN must be 4 to 8 numeric digits."}), 400

    now = datetime.utcnow()
    try:
        user = _get_locked_user(g.current_user.id)
        if not user:
            return jsonify({"message": "Account not found."}), 404
        if not user.app_lock_pin_hash:
            return jsonify({"message": "No App Lock PIN is configured for this account."}), 400

        active_wait = _get_active_lockout_seconds(user, now)
        if active_wait > 0:
            db.session.commit()
            return jsonify(
                {
                    "verified": False,
                    "message": f"Too many failed attempts. Try again in {active_wait}s.",
                    "locked_until": _utc_iso(user.app_lock_lockout_until),
                    "retry_after_seconds": active_wait,
                    "attempts_remaining": 0,
                }
            ), 429

        is_valid = False
        try:
            is_valid = PIN_HASHER.verify(user.app_lock_pin_hash, pin)
        except (VerifyMismatchError, VerificationError, InvalidHashError):
            is_valid = False

        if is_valid:
            if PIN_HASHER.check_needs_rehash(user.app_lock_pin_hash):
                user.app_lock_pin_hash = PIN_HASHER.hash(pin)
            _clear_lockout_state(user)
            db.session.commit()
            return jsonify(
                {
                    "verified": True,
                    "message": "Unlocked successfully.",
                    "status": _build_status_payload(user),
                }
            )

        failed = int(user.app_lock_failed_attempts or 0) + 1
        user.app_lock_failed_attempts = failed

        if failed >= MAX_FAILED_ATTEMPTS:
            lockout_count = int(user.app_lock_lockout_count or 0) + 1
            lockout_seconds = min(
                BASE_LOCKOUT_SECONDS * (2 ** (lockout_count - 1)),
                MAX_LOCKOUT_SECONDS,
            )
            user.app_lock_lockout_count = lockout_count
            user.app_lock_lockout_until = now + timedelta(seconds=lockout_seconds)
            db.session.commit()
            return jsonify(
                {
                    "verified": False,
                    "message": f"Too many failed PIN attempts. Locked for {lockout_seconds}s.",
                    "locked_until": _utc_iso(user.app_lock_lockout_until),
                    "retry_after_seconds": lockout_seconds,
                    "attempts_remaining": 0,
                }
            ), 429

        attempts_remaining = MAX_FAILED_ATTEMPTS - failed
        db.session.commit()
        return jsonify(
            {
                "verified": False,
                "message": f"Incorrect PIN. {attempts_remaining} attempt{'s' if attempts_remaining != 1 else ''} remaining.",
                "attempts_remaining": attempts_remaining,
                "failed_attempts": failed,
            }
        ), 401
    except Exception:
        db.session.rollback()
        current_app.logger.exception("Failed to verify app-lock PIN.")
        return jsonify({"message": "Unable to verify App Lock PIN."}), 500


@app_lock_bp.post("/webauthn/register/options")
@token_required
@limiter.limit("15 per minute")
def webauthn_register_options():
    rp_id, rp_name, origins, ttl = _get_webauthn_config()
    if not rp_id or not origins:
        return jsonify({"message": "WebAuthn passkeys are not configured on this server."}), 503
    if not _check_request_origin(origins):
        return jsonify({"message": "Origin is not authorized for WebAuthn passkeys."}), 403

    existing = WebAuthnCredential.query.filter_by(user_id=g.current_user.id).all()
    options = generate_registration_options(
        rp_id=rp_id,
        rp_name=rp_name,
        user_id=str(g.current_user.id).encode("utf-8"),
        user_name=g.current_user.username,
        user_display_name=g.current_user.full_name or g.current_user.username,
        exclude_credentials=_build_descriptors(existing),
        authenticator_selection=AuthenticatorSelectionCriteria(
            resident_key=ResidentKeyRequirement.PREFERRED,
            user_verification=UserVerificationRequirement.PREFERRED,
        ),
    )

    try:
        challenge_id = _issue_challenge(
            "reg", g.current_user.id, options.challenge, rp_id, origins, ttl
        )
    except RuntimeError:
        current_app.logger.exception("Failed to persist WebAuthn registration challenge.")
        return jsonify({"message": "Challenge store temporarily unavailable."}), 503

    return jsonify(
        {
            "challenge_id": challenge_id,
            "options": options_to_json_dict(options),
        }
    )


@app_lock_bp.post("/webauthn/register/verify")
@token_required
@limiter.limit("15 per minute")
def webauthn_register_verify():
    rp_id, _, origins, _ = _get_webauthn_config()
    if not rp_id or not origins:
        return jsonify({"message": "WebAuthn passkeys are not configured on this server."}), 503
    if not _check_request_origin(origins):
        return jsonify({"message": "Origin is not authorized for WebAuthn passkeys."}), 403

    payload = request.get_json(silent=True) or {}
    challenge_id = payload.get("challenge_id")
    credential = payload.get("credential")
    device_name = payload.get("device_name")
    enable_lock = payload.get("enable_lock", True)

    if not credential or not isinstance(credential, dict):
        return jsonify({"message": "Invalid WebAuthn credential payload."}), 400
    if not isinstance(enable_lock, bool):
        return jsonify({"message": "Invalid enable_lock value."}), 400
    if device_name is not None and (not isinstance(device_name, str) or len(device_name.strip()) > 120):
        return jsonify({"message": "Passkey device name must be 120 characters or fewer."}), 400

    try:
        challenge_record = _consume_challenge("reg", g.current_user.id, challenge_id)
    except RuntimeError:
        current_app.logger.exception("Failed to read WebAuthn registration challenge.")
        return jsonify({"message": "Challenge store temporarily unavailable."}), 503

    if not challenge_record:
        return jsonify({"message": "Registration challenge expired or invalid."}), 400

    stored_rp_id = challenge_record.get("rp_id")
    stored_origins = challenge_record.get("origins") or []
    if stored_rp_id != rp_id or not set(stored_origins).issubset(set(origins)):
        return jsonify({"message": "WebAuthn configuration mismatch."}), 400

    try:
        expected_challenge = base64url_to_bytes(challenge_record["challenge"])
        verification = verify_registration_response(
            credential=credential,
            expected_challenge=expected_challenge,
            expected_rp_id=rp_id,
            expected_origin=origins,
        )
    except WebAuthnException:
        return jsonify({"message": "Passkey registration verification failed."}), 400
    except Exception:
        current_app.logger.exception("Unexpected error during WebAuthn registration verify.")
        return jsonify({"message": "Passkey registration verification failed."}), 400

    cred_id_b64 = bytes_to_base64url(verification.credential_id)
    transports_raw = None
    if isinstance(credential.get("response"), dict):
        raw_t = credential["response"].get("transports")
        if isinstance(raw_t, list):
            clean_t = [t for t in raw_t if isinstance(t, str) and t in VALID_TRANSPORTS]
            if clean_t:
                transports_raw = json.dumps(clean_t)

    try:
        user = _get_locked_user(g.current_user.id)
        if not user:
            return jsonify({"message": "Account not found."}), 404

        new_cred = WebAuthnCredential(
            user_id=user.id,
            credential_id=cred_id_b64,
            public_key=verification.credential_public_key,
            sign_count=int(verification.sign_count or 0),
            transports=transports_raw,
            device_name=(device_name.strip() if isinstance(device_name, str) and device_name.strip() else "Passkey"),
            backed_up=bool(verification.credential_backed_up),
        )
        db.session.add(new_cred)
        if enable_lock:
            _set_biometric_lock_flag(user, True)
        db.session.commit()
    except IntegrityError:
        db.session.rollback()
        return jsonify({"message": "This passkey is already registered."}), 409
    except Exception:
        db.session.rollback()
        current_app.logger.exception("Failed to save WebAuthn passkey.")
        return jsonify({"message": "Unable to save passkey."}), 500

    return jsonify(
        {
            "message": "Passkey registered successfully.",
            "passkey": new_cred.to_dict(),
            "status": _build_status_payload(user),
            "user": user.to_dict(viewer_id=user.id, include_email=True, include_settings=True),
        }
    ), 201


@app_lock_bp.post("/webauthn/authenticate/options")
@token_required
@limiter.limit("20 per minute")
def webauthn_authenticate_options():
    rp_id, _, origins, ttl = _get_webauthn_config()
    if not rp_id or not origins:
        return jsonify({"message": "WebAuthn passkeys are not configured on this server."}), 503
    if not _check_request_origin(origins):
        return jsonify({"message": "Origin is not authorized for WebAuthn passkeys."}), 403

    credentials = WebAuthnCredential.query.filter_by(user_id=g.current_user.id).all()
    if not credentials:
        return jsonify({"message": "No passkeys registered for this account."}), 404

    options = generate_authentication_options(
        rp_id=rp_id,
        allow_credentials=_build_descriptors(credentials),
        user_verification=UserVerificationRequirement.PREFERRED,
    )

    try:
        challenge_id = _issue_challenge(
            "auth", g.current_user.id, options.challenge, rp_id, origins, ttl
        )
    except RuntimeError:
        current_app.logger.exception("Failed to persist WebAuthn authentication challenge.")
        return jsonify({"message": "Challenge store temporarily unavailable."}), 503

    return jsonify(
        {
            "challenge_id": challenge_id,
            "options": options_to_json_dict(options),
        }
    )


@app_lock_bp.post("/webauthn/authenticate/verify")
@token_required
@limiter.limit("20 per minute")
def webauthn_authenticate_verify():
    rp_id, _, origins, _ = _get_webauthn_config()
    if not rp_id or not origins:
        return jsonify({"message": "WebAuthn passkeys are not configured on this server."}), 503
    if not _check_request_origin(origins):
        return jsonify({"message": "Origin is not authorized for WebAuthn passkeys."}), 403

    payload = request.get_json(silent=True) or {}
    challenge_id = payload.get("challenge_id")
    credential = payload.get("credential")

    if not credential or not isinstance(credential, dict):
        return jsonify({"message": "Invalid WebAuthn credential payload."}), 400

    try:
        challenge_record = _consume_challenge("auth", g.current_user.id, challenge_id)
    except RuntimeError:
        current_app.logger.exception("Failed to read WebAuthn authentication challenge.")
        return jsonify({"message": "Challenge store temporarily unavailable."}), 503

    if not challenge_record:
        return jsonify({"message": "Authentication challenge expired or invalid."}), 400

    stored_rp_id = challenge_record.get("rp_id")
    stored_origins = challenge_record.get("origins") or []
    if stored_rp_id != rp_id or not set(stored_origins).issubset(set(origins)):
        return jsonify({"message": "WebAuthn configuration mismatch."}), 400

    raw_cred_id = credential.get("id") or credential.get("rawId")
    if not isinstance(raw_cred_id, str) or not raw_cred_id:
        return jsonify({"message": "Missing passkey credential identifier."}), 400

    cred_record = WebAuthnCredential.query.filter_by(
        credential_id=raw_cred_id, user_id=g.current_user.id
    ).first()
    if not cred_record:
        return jsonify({"message": "Passkey not recognized for this account."}), 401

    try:
        expected_challenge = base64url_to_bytes(challenge_record["challenge"])
        verification = verify_authentication_response(
            credential=credential,
            expected_challenge=expected_challenge,
            expected_rp_id=rp_id,
            expected_origin=origins,
            credential_public_key=cred_record.public_key,
            credential_current_sign_count=int(cred_record.sign_count or 0),
        )
    except WebAuthnException:
        return jsonify({"message": "Passkey authentication failed."}), 401
    except Exception:
        current_app.logger.exception("Unexpected error during WebAuthn authenticate verify.")
        return jsonify({"message": "Passkey authentication failed."}), 401

    try:
        user = _get_locked_user(g.current_user.id)
        if not user:
            return jsonify({"message": "Account not found."}), 404
        cred_record.sign_count = int(verification.new_sign_count or 0)
        cred_record.last_used_at = datetime.utcnow()
        _clear_lockout_state(user)
        db.session.commit()
    except Exception:
        db.session.rollback()
        current_app.logger.exception("Failed to update WebAuthn passkey counter.")
        return jsonify({"message": "Unable to complete passkey unlock."}), 500

    return jsonify(
        {
            "verified": True,
            "message": "Passkey verified successfully.",
            "status": _build_status_payload(user),
        }
    )


@app_lock_bp.delete("/webauthn/credentials/<int:cred_id>")
@token_required
@limiter.limit("15 per minute")
def delete_webauthn_credential(cred_id):
    cred = WebAuthnCredential.query.filter_by(
        id=cred_id, user_id=g.current_user.id
    ).first()
    if not cred:
        return jsonify({"message": "Passkey not found."}), 404

    try:
        user = _get_locked_user(g.current_user.id)
        if not user:
            return jsonify({"message": "Account not found."}), 404
        db.session.delete(cred)
        db.session.flush()
        _maybe_disable_unconfigured_lock(user)
        db.session.commit()
    except Exception:
        db.session.rollback()
        current_app.logger.exception("Failed to delete WebAuthn passkey.")
        return jsonify({"message": "Unable to remove passkey."}), 500

    return jsonify(
        {
            "message": "Passkey removed.",
            "status": _build_status_payload(user),
            "user": user.to_dict(viewer_id=user.id, include_email=True, include_settings=True),
        }
    )
