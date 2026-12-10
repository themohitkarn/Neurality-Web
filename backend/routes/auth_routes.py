import re
from urllib.parse import urlsplit
from datetime import datetime, timedelta, timezone
from datetime import date
from pathlib import Path

from flask import Blueprint, current_app, g, jsonify, request
from sqlalchemy import bindparam, or_
from sqlalchemy.exc import IntegrityError
from sqlalchemy import inspect as sqlalchemy_inspect

from extensions import db, limiter
from models.user import User
from models.otp_verification import OtpVerification
from models.device_session import DeviceSession
from utils.image_handler import delete_image, save_uploaded_image
from utils.jwt_helper import generate_access_token, generate_refresh_token_in_db, token_required
from utils.otp_helper import generate_and_dispatch_otp, hash_otp
from utils.device_helper import parse_device_name, get_device_location


auth_bp = Blueprint("auth", __name__)

EMAIL_REGEX = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]+$")


def _get_payload():
    return request.form if request.form else (request.get_json(silent=True) or {})


def _turnstile_error_response(payload):
    from utils.turnstile import verify_turnstile
    if verify_turnstile(payload):
        return None
    current_app.logger.warning(
        "Turnstile rejected or missing token.",
        extra={"request_id": getattr(g, "request_id", "unavailable")},
    )
    return jsonify({"message": "Complete the security check and try again."}), 400


@auth_bp.post("/signup")
@limiter.limit("5 per minute")
def signup():
    payload = _get_payload()
    captcha_error = _turnstile_error_response(payload)
    if captcha_error:
        return captcha_error
    username = (payload.get("username") or "").strip()
    email = (payload.get("email") or "").strip().lower()
    phone_number = (payload.get("phone_number") or "").strip()
    verification_id = (payload.get("verification_id") or "").strip()
    full_name = (payload.get("full_name") or "").strip()
    birth_date_raw = (payload.get("birth_date") or "").strip()
    password = payload.get("password") or ""
    bio = (payload.get("bio") or "").strip()
    import json
    allowed_interests = {"art", "books", "design", "food", "gaming", "music", "nature", "photography", "sports", "technology", "travel", "wellness"}
    try:
        raw_interests = payload.get("interests", "[]")
        submitted_interests = json.loads(raw_interests) if isinstance(raw_interests, str) else raw_interests
        interests = sorted({str(item).lower() for item in submitted_interests if str(item).lower() in allowed_interests})[:8]
        raw_suggestions = payload.get("suggested_user_ids", "[]")
        submitted_suggestions = json.loads(raw_suggestions) if isinstance(raw_suggestions, str) else raw_suggestions
        suggested_ids = list({int(item) for item in submitted_suggestions})[:10]
    except (TypeError, ValueError, json.JSONDecodeError):
        interests, suggested_ids = [], []

    if not username or not email or not password:
        return jsonify({"message": "Username, email, and password are required."}), 400

    if len(username) < 3 or len(username) > 50:
        return jsonify({"message": "Username must be between 3 and 50 characters."}), 400

    if not EMAIL_REGEX.match(email):
        return jsonify({"message": "Please provide a valid email address."}), 400

    if len(password) < 12:
        return jsonify({"message": "Password must be at least 12 characters long."}), 400

    if not re.fullmatch(r"[A-Za-z0-9._]{3,30}", username) or username.lower() in {"admin", "administrator", "support", "help", "root", "api", "security"}:
        return jsonify({"message": "Choose a username with 3–30 letters, numbers, dots, or underscores."}), 400

    if len(full_name) > 120:
        return jsonify({"message": "Name must be 120 characters or fewer."}), 400
    try:
        birth_date = date.fromisoformat(birth_date_raw)
    except (TypeError, ValueError):
        return jsonify({"message": "A valid birth date is required."}), 400
    today = date.today()
    age = today.year - birth_date.year - ((today.month, today.day) < (birth_date.month, birth_date.day))
    if birth_date > today or age < 18:
        return jsonify({"message": "You must be at least 18 years old to create an account."}), 400

    signup_identifier = phone_number or email
    verification = OtpVerification.query.filter_by(
        id=verification_id,
        identifier=signup_identifier.lower(),
        purpose="signup",
        is_verified=True,
    ).first() if verification_id else None
    if not verification or verification.expires_at < datetime.utcnow():
        return jsonify({"message": "Verify your email or phone number before creating an account."}), 400

    existing_user = User.query.filter(User.username_lower == username.lower()).first()
    if existing_user:
        return jsonify({"message": "An account with that username already exists."}), 409

    existing_identifier = User.query.filter(
        or_(User.email_lower == email, User.phone_number == phone_number if phone_number else False)
    ).first()
    if existing_identifier:
        return jsonify({"message": "An account already uses this email address or phone number."}), 409

    profile_pic_path = None
    if "profile_pic" in request.files and request.files["profile_pic"].filename:
        try:
            profile_pic_path = save_uploaded_image(request.files["profile_pic"], category="avatars")
        except ValueError as exc:
            return jsonify({"message": str(exc)}), 400

    try:
        user = User(username=username, email=email, phone_number=phone_number or None, full_name=full_name or None, bio=bio or None, profile_pic=profile_pic_path, interests=json.dumps(interests))
        user.set_password(password)
        db.session.add(user)
        db.session.flush()

        if suggested_ids:
            from models.associations import followers as followers_table
            suggested = User.query.filter(User.id.in_(suggested_ids), User.is_private.is_(False)).all()
            for suggested_user in suggested:
                db.session.execute(followers_table.insert().values(follower_id=user.id, followed_id=suggested_user.id))

        client_ip = get_client_ip()
        user_agent = request.headers.get("User-Agent", "")
        device_name = parse_device_name(user_agent)
        location = get_device_location(client_ip)

        session = DeviceSession(
            user_id=user.id,
            ip_address=client_ip,
            user_agent=user_agent,
            device_name=device_name,
            location=location
        )
        db.session.add(session)
        db.session.flush()
        db.session.delete(verification)

        access_token = generate_access_token(user.id, session_id=session.id)
        refresh_token = generate_refresh_token_in_db(user.id, session_id=session.id)

        db.session.commit()
    except IntegrityError:
        db.session.rollback()
        if profile_pic_path:
            try:
                delete_image(profile_pic_path)
            except Exception:
                pass
        return jsonify({"message": "That username, email, or phone number is already in use."}), 409
    except Exception:
        db.session.rollback()
        current_app.logger.error("Signup failed due to an internal error.")

        if profile_pic_path:
            try:
                delete_image(profile_pic_path)
            except Exception:
                pass

        return jsonify({
            "message": "Unable to create account. Please try again."
        }), 500

    response = jsonify(
        {
            "message": "Signup successful.",
            "token": access_token,
            "user": user.to_dict(viewer_id=user.id, include_email=True, include_settings=True),
        }
    )
    if refresh_token:
        response.set_cookie(
            "refresh_token",
            refresh_token,
            httponly=True,
            secure=True,
            samesite="None",
            max_age=30 * 24 * 60 * 60  # 30 days
        )
    return response, 201


def get_client_ip():
    # ProxyFix is configured at the WSGI boundary; do not trust client-supplied forwarding headers here.
    return request.remote_addr or "unknown"

@auth_bp.post("/login")
@limiter.limit("5 per minute")
def login():
    payload = _get_payload()
    captcha_error = _turnstile_error_response(payload)
    if captcha_error:
        return captcha_error
    identifier = (payload.get("identifier") or payload.get("email") or "").strip()
    password = payload.get("password") or ""

    if not identifier or not password:
        return jsonify({"message": "Email or username and password are required."}), 400

    users = User.query.filter(
        or_(User.email_lower == identifier.lower(), User.username_lower == identifier.lower(), User.phone_number == identifier)
    ).limit(2).all()
    if len(users) > 1:
        return jsonify({"message": "This login identifier matches multiple accounts. Contact support to resolve it."}), 409

    now = datetime.now(timezone.utc).replace(tzinfo=None)
    MAX_FAILED_ATTEMPTS = 10

    # Check 15-minute temporary lockout
    locked_users = []
    for u in users:
        if u.lockout_until and now < u.lockout_until:
            locked_users.append(u)
        elif u.lockout_until and now >= u.lockout_until:
            # Lockout expired, reset attempts
            u.failed_login_attempts = 0
            u.lockout_until = None
            db.session.commit()

    if len(locked_users) == len(users) and len(users) > 0:
        return jsonify({"message": "Account temporarily locked for 15 minutes due to multiple failed login attempts."}), 429

    matched_user = None
    for u in users:
        if u.lockout_until and now < u.lockout_until:
            continue
        if u.check_password(password):
            matched_user = u
            break

    if not matched_user:
        for u in users:
            u.failed_login_attempts += 1
            if u.failed_login_attempts >= MAX_FAILED_ATTEMPTS:
                u.lockout_until = now + timedelta(minutes=15)
        db.session.commit()
        return jsonify({"message": "Invalid credentials."}), 401

    user = matched_user

    if getattr(user, "account_type", None) == "banned":
        return jsonify({"message": "This account has been suspended."}), 403

    client_ip = get_client_ip()
    user_agent = request.headers.get("User-Agent", "")

    # Strict New Device Verification
    has_sessions = DeviceSession.query.filter_by(user_id=user.id).count() > 0
    is_recognized = False
    active_session_id = None

    if has_sessions:
        matching_session = DeviceSession.query.filter_by(user_id=user.id, user_agent=user_agent).first()
        if matching_session:
            is_recognized = True
            matching_session.ip_address = client_ip
            matching_session.location = get_device_location(client_ip)
            matching_session.last_active = datetime.utcnow()
            db.session.commit()
            active_session_id = matching_session.id
    else:
        # First session for this user is automatically recognized
        is_recognized = True
        device_name = parse_device_name(user_agent)
        location = get_device_location(client_ip)
        new_session = DeviceSession(
            user_id=user.id,
            ip_address=client_ip,
            user_agent=user_agent,
            device_name=device_name,
            location=location
        )
        db.session.add(new_session)
        db.session.commit()
        active_session_id = new_session.id

    if not is_recognized:
        device_info = {
            "ip": client_ip,
            "device": parse_device_name(request.headers.get("User-Agent", "")),
            "location": get_device_location(client_ip)
        }
        
        res = generate_and_dispatch_otp(identifier, "new_device_login", device_info)
        if not res.get("success") and res.get("status_code") != 200:
            return jsonify({"message": res.get("message", "Unable to send verification code.")}), res.get("status_code", 400)
        
        return jsonify({
            "message": "New device detected. Please verify your login.",
            "requires_verification": True,
            "identifier": user.username
        }), 202

    user.last_ip = client_ip
    user.last_login = datetime.utcnow()
    user.failed_login_attempts = 0
    db.session.commit()

    access_token = generate_access_token(user.id, session_id=active_session_id)
    refresh_token = generate_refresh_token_in_db(user.id, session_id=active_session_id)

    response = jsonify(
        {
            "message": "Login successful.",
            "token": access_token,
            "user": user.to_dict(viewer_id=user.id, include_email=True, include_settings=True),
        }
    )
    if refresh_token:
        response.set_cookie(
            "refresh_token",
            refresh_token,
            httponly=True,
            secure=True,
            samesite="None",
            max_age=30 * 24 * 60 * 60  # 30 days
        )
    return response


@auth_bp.post("/google-login")
@limiter.limit("10 per minute")
def google_login():
    payload = _get_payload()
    captcha_error = _turnstile_error_response(payload)
    if captcha_error:
        return captcha_error
    id_token = (payload.get("id_token") or "").strip()
    if not id_token:
        return jsonify({"message": "Google sign-in token is required."}), 400
    from utils.notifications import init_firebase
    if not init_firebase():
        return jsonify({"message": "Google sign-in is not configured on this server."}), 503
    try:
        from firebase_admin import auth as firebase_auth
        claims = firebase_auth.verify_id_token(id_token, check_revoked=True)
    except Exception:
        return jsonify({"message": "Google sign-in could not be verified."}), 401
    email = (claims.get("email") or "").strip().lower()
    if not email or not claims.get("email_verified"):
        return jsonify({"message": "Use a verified Google email address."}), 401
    user = User.query.filter(User.email_lower == email).first()
    if not user:
        return jsonify({"message": "No account uses this Google email. Create an account first."}), 404
    if getattr(user, "account_type", None) == "banned":
        return jsonify({"message": "This account has been suspended."}), 403

    client_ip = get_client_ip()
    session = DeviceSession(user_id=user.id, ip_address=client_ip,
                            user_agent=request.headers.get("User-Agent", ""),
                            device_name=parse_device_name(request.headers.get("User-Agent", "")),
                            location=get_device_location(client_ip))
    user.last_ip = client_ip
    user.last_login = datetime.utcnow()
    db.session.add(session)
    db.session.commit()
    response = jsonify({"message": "Login successful.", "token": generate_access_token(user.id, session_id=session.id),
                        "user": user.to_dict(viewer_id=user.id, include_email=True, include_settings=True)})
    refresh_token = generate_refresh_token_in_db(user.id, session_id=session.id)
    if refresh_token:
        response.set_cookie("refresh_token", refresh_token, httponly=True, secure=True, samesite="None", max_age=30 * 24 * 60 * 60)
    return response


@auth_bp.post("/google-signup")
@limiter.limit("5 per minute")
def google_signup():
    payload = _get_payload()
    captcha_error = _turnstile_error_response(payload)
    if captcha_error:
        return captcha_error
    id_token = (payload.get("id_token") or "").strip()
    username = (payload.get("username") or "").strip()
    birth_date_raw = (payload.get("birth_date") or "").strip()
    if not id_token or not username or not birth_date_raw:
        return jsonify({"message": "Google token, username, and birth date are required."}), 400
    if not re.fullmatch(r"[A-Za-z0-9._]{3,30}", username) or username.lower() in {"admin", "administrator", "support", "help", "root", "api", "security"}:
        return jsonify({"message": "Choose a username with 3–30 letters, numbers, dots, or underscores."}), 400
    try:
        birth_date = date.fromisoformat(birth_date_raw)
    except ValueError:
        return jsonify({"message": "A valid birth date is required."}), 400
    today = date.today()
    age = today.year - birth_date.year - ((today.month, today.day) < (birth_date.month, birth_date.day))
    if birth_date > today or age < 18:
        return jsonify({"message": "You must be at least 18 years old to create an account."}), 400
    from utils.notifications import init_firebase
    if not init_firebase():
        return jsonify({"message": "Google sign-in is not configured on this server."}), 503
    try:
        from firebase_admin import auth as firebase_auth
        claims = firebase_auth.verify_id_token(id_token, check_revoked=True)
    except Exception:
        return jsonify({"message": "Google sign-in could not be verified."}), 401
    email = (claims.get("email") or "").strip().lower()
    if not email or not claims.get("email_verified"):
        return jsonify({"message": "Use a verified Google email address."}), 401
    if User.query.filter(User.email_lower == email).first():
        return jsonify({"message": "An account already uses this Google email. Log in instead."}), 409
    if User.query.filter(User.username_lower == username.lower()).first():
        return jsonify({"message": "That username is already in use."}), 409
    user = User(username=username, email=email, full_name=(claims.get("name") or "")[:120] or None)
    import json
    allowed_interests = {"art", "books", "design", "food", "gaming", "music", "nature", "photography", "sports", "technology", "travel", "wellness"}
    interests = sorted({str(item).lower() for item in (payload.get("interests") or []) if str(item).lower() in allowed_interests})[:8]
    try:
        suggested_ids = list({int(item) for item in (payload.get("suggested_user_ids") or [])})[:10]
    except (TypeError, ValueError):
        suggested_ids = []
    user.interests = json.dumps(interests)
    import secrets
    user.set_password(secrets.token_urlsafe(48))
    db.session.add(user)
    try:
        db.session.flush()
        if suggested_ids:
            from models.associations import followers as followers_table
            suggested = User.query.filter(User.id.in_(suggested_ids), User.is_private.is_(False)).all()
            for suggested_user in suggested:
                db.session.execute(followers_table.insert().values(follower_id=user.id, followed_id=suggested_user.id))
        client_ip = get_client_ip()
        session = DeviceSession(user_id=user.id, ip_address=client_ip,
                                user_agent=request.headers.get("User-Agent", ""),
                                device_name=parse_device_name(request.headers.get("User-Agent", "")),
                                location=get_device_location(client_ip))
        db.session.add(session)
        db.session.commit()
    except IntegrityError:
        db.session.rollback()
        return jsonify({"message": "That username or email is already in use."}), 409
    except Exception:
        db.session.rollback()
        current_app.logger.error("Google signup failed due to an internal error.")
        return jsonify({"message": "Unable to create account. Please try again."}), 500
    refresh_token = generate_refresh_token_in_db(user.id, session_id=session.id)
    db.session.commit()
    response = jsonify({"message": "Signup successful.", "token": generate_access_token(user.id, session_id=session.id),
                        "user": user.to_dict(viewer_id=user.id, include_email=True, include_settings=True)})
    if refresh_token:
        response.set_cookie("refresh_token", refresh_token, httponly=True, secure=True, samesite="None", max_age=30 * 24 * 60 * 60)
    return response, 201

@auth_bp.post("/login-verify")
@limiter.limit("5 per minute")
def login_verify():
    payload = _get_payload()
    captcha_error = _turnstile_error_response(payload)
    if captcha_error:
        return captcha_error
    identifier = (payload.get("identifier") or "").strip()
    otp = (payload.get("otp") or "").strip()
    
    if not identifier or not otp:
        return jsonify({"message": "Identifier and OTP are required."}), 400

    # 1. Uniquely resolve the user by username first, falling back to email or phone number
    user = User.query.filter(User.username_lower == identifier.lower()).first()
    if not user:
        user = User.query.filter(
            or_(User.email_lower == identifier.lower(), User.phone_number == identifier)
        ).first()

    if not user:
        return jsonify({"message": "User not found."}), 404

    if getattr(user, "account_type", None) == "banned":
        return jsonify({"message": "This account has been suspended."}), 403

    # 2. Gather all active identifiers for this user to locate the pending OTP
    allowed_identifiers = [user.username]
    if user.email:
        allowed_identifiers.append(user.email.lower())
    if user.phone_number:
        allowed_identifiers.append(user.phone_number)

    verification = OtpVerification.query.filter(
        OtpVerification.identifier.in_(allowed_identifiers),
        OtpVerification.purpose == "new_device_login",
        OtpVerification.is_verified == False
    ).order_by(OtpVerification.created_at.desc()).first()

    if not verification:
        return jsonify({"message": "No pending verification code found."}), 404

    if verification.expires_at < datetime.utcnow():
        return jsonify({"message": "Verification code has expired."}), 400

    if verification.attempts >= 5:
        return jsonify({"message": "Verification code locked due to too many failed attempts. Please request a new code."}), 429

    # Compare hashed OTP
    if verification.otp != hash_otp(otp):
        verification.attempts += 1
        db.session.commit()
        remaining = 5 - verification.attempts
        return jsonify({"message": f"Invalid verification code. {remaining} attempts remaining." if remaining > 0 else "Code locked due to too many failed attempts."}), 400

    verification.is_verified = True

    client_ip = get_client_ip()
    user_agent = request.headers.get("User-Agent", "")
    device_name = parse_device_name(user_agent)
    location = get_device_location(client_ip)

    # Avoid creating duplicate sessions for the same user agent
    session = DeviceSession.query.filter_by(user_id=user.id, user_agent=user_agent).first()
    if not session:
        session = DeviceSession(
            user_id=user.id,
            ip_address=client_ip,
            user_agent=user_agent,
            device_name=device_name,
            location=location
        )
        db.session.add(session)
    else:
        session.ip_address = client_ip
        session.location = location
        session.last_active = datetime.utcnow()

    user.last_ip = client_ip
    user.last_login = datetime.utcnow()
    user.failed_login_attempts = 0
    db.session.commit()

    access_token = generate_access_token(user.id, session_id=session.id)
    refresh_token = generate_refresh_token_in_db(user.id, session_id=session.id)

    response = jsonify(
        {
            "message": "Login successful.",
            "token": access_token,
            "user": user.to_dict(viewer_id=user.id, include_email=True, include_settings=True),
        }
    )
    if refresh_token:
        response.set_cookie(
            "refresh_token",
            refresh_token,
            httponly=True,
            secure=True,
            samesite="None",
            max_age=30 * 24 * 60 * 60  # 30 days
        )
    return response


@auth_bp.get("/me")
@token_required
def me():
    return jsonify(
        {
            "user": g.current_user.to_dict(
                viewer_id=g.current_user.id,
                include_email=True,
                include_settings=True,
            )
        }
    )


@auth_bp.post("/change-password")
@token_required
def change_password():
    payload = _get_payload()
    current_password = payload.get("current_password") or ""
    new_password = payload.get("new_password") or ""

    if not current_password or not new_password:
        return jsonify({"message": "Current and new passwords are required."}), 400

    if not g.current_user.check_password(current_password):
        return jsonify({"message": "Current password is incorrect."}), 401

    if len(new_password) < 12:
        return jsonify({"message": "New password must be at least 12 characters."}), 400

    g.current_user.set_password(new_password)
    g.current_user.token_version = (getattr(g.current_user, "token_version", 1) or 1) + 1
    # Revoke all device sessions on password change to force re-authentication
    DeviceSession.query.filter_by(user_id=g.current_user.id).delete()
    db.session.commit()
    return jsonify({"message": "Password changed successfully. All sessions revoked. Please log in again."})


@auth_bp.post("/delete-account")
@token_required
def delete_account():
    payload = _get_payload()
    password = payload.get("password") or ""

    if not g.current_user.check_password(password):
        return jsonify({"message": "Password is incorrect."}), 401

    user_id = g.current_user.id
    from models.post import Post
    from models.story import Story
    from models.reel import Reel
    from models.social import PostImage, StoryHighlight
    from models.media_asset import MediaAsset
    from utils.image_handler import delete_image
    from utils.video_handler import delete_video

    media_paths = {g.current_user.profile_pic}
    media_paths.update(asset.media_key for asset in MediaAsset.query.filter_by(owner_id=user_id).all())
    user_posts = Post.query.filter_by(user_id=user_id).all()
    user_stories = Story.query.filter_by(user_id=user_id).all()
    user_reels = Reel.query.filter_by(user_id=user_id).all()
    cloudinary_video_ids = [reel.cloudinary_public_id for reel in user_reels if reel.cloudinary_public_id]
    post_ids = [post.id for post in user_posts]
    story_ids = [story.id for story in user_stories]
    reel_ids = [reel.id for reel in user_reels]
    for post in user_posts:
        media_paths.update((post.image_path, post.audio_path))
        media_paths.update(image.image_path for image in PostImage.query.filter_by(post_id=post.id).all())
    for story in user_stories:
        media_paths.add(story.image_path)
    for reel in user_reels:
        media_paths.update((reel.video_path, reel.thumbnail_path))
    media_paths.update(
        item.cover_image
        for item in StoryHighlight.query.filter_by(user_id=user_id).all()
        if item.cover_image
    )

    stage = "children"
    try:
        # Clear children that may not be represented by SQLAlchemy relationships.
        child_refs = {
            "posts": {"post_id": post_ids},
            "stories": {"story_id": story_ids},
            "reels": {"reel_id": reel_ids},
        }
        inspector = sqlalchemy_inspect(db.engine)
        preparer = db.engine.dialect.identifier_preparer
        for parent_table, foreign_keys in child_refs.items():
            parent_ids = next(iter(foreign_keys.values()))
            if not parent_ids:
                continue
            for table_name in inspector.get_table_names():
                if table_name == parent_table:
                    continue
                for fk in inspector.get_foreign_keys(table_name):
                    if fk.get("referred_table") == parent_table:
                        for column_name in fk.get("constrained_columns", []):
                            table_sql = preparer.quote(table_name)
                            column_sql = preparer.quote(column_name)
                            db.session.execute(
                                db.text(f"DELETE FROM {table_sql} WHERE {column_sql} IN :ids").bindparams(
                                    bindparam("ids", expanding=True)
                                ),
                                {"ids": parent_ids},
                            )

        stage = "user references"
        from models.social import Notification
        notifications = Notification.query.filter(or_(Notification.user_id == user_id, Notification.actor_id == user_id)).all()
        for notification in notifications:
            db.session.delete(notification)
        db.session.flush()
        # Delete every row in this database with a declared foreign key to the user,
        # including Prisma-backed conversations/messages when they share DATABASE_URL.
        orm_cascade_tables = {"posts", "comments", "stories", "reels", "device_sessions"}
        user_reference_columns = []
        for table_name in inspector.get_table_names():
            if table_name == "users" or table_name in orm_cascade_tables:
                continue
            table_foreign_keys = inspector.get_foreign_keys(table_name)
            for fk in table_foreign_keys:
                if fk.get("referred_table") == "users":
                    for column_name in fk.get("constrained_columns", []):
                        user_reference_columns.append((table_name, column_name))
                        table_sql = preparer.quote(table_name)
                        column_sql = preparer.quote(column_name)
                        db.session.execute(
                            db.text(f"DELETE FROM {table_sql} WHERE {column_sql} = :user_id"),
                            {"user_id": user_id},
                        )

        stage = "delete account row"
        # Bulk deletes above bypass ORM synchronization. Detach stale child rows so
        # loaded backrefs do not turn the deletion into nullable FK updates.
        db.session.expunge_all()
        account = db.session.get(User, user_id)
        db.session.delete(account)
        db.session.flush()
        # Flush ORM cascades, then sweep again so external tables such as the
        # realtime service's messages cannot survive ORM-side side effects.
        for table_name, column_name in user_reference_columns:
            table_sql = preparer.quote(table_name)
            column_sql = preparer.quote(column_name)
            db.session.execute(
                db.text(f"DELETE FROM {table_sql} WHERE {column_sql} = :user_id"),
                {"user_id": user_id},
            )
        db.session.commit()
    except Exception as exc:
        failed_statement = getattr(exc, "statement", "") or ""
        failed_table_match = re.search(r"\b(?:DELETE FROM|UPDATE)\s+[\"`]?([A-Za-z_]+)", failed_statement, re.IGNORECASE)
        failed_table = failed_table_match.group(1) if failed_table_match else "unknown"
        db.session.rollback()
        current_app.logger.error("Account deletion failed at %s on %s (%s).", stage, failed_table, type(exc).__name__)
        return jsonify({"message": "Unable to delete account. Please try again."}), 500

    for media_path in media_paths:
        if not media_path:
            continue
        try:
            if (
                str(media_path).startswith(("videos/", "cld-auth/video/"))
                or "/video/" in str(media_path)
                or Path(str(media_path)).suffix.lower()
                in {".mp4", ".mov", ".m4v", ".webm", ".mkv", ".avi", ".mpeg", ".mpg", ".3gp", ".ogv"}
            ):
                delete_video(str(media_path).removeprefix("videos/"))
            else:
                delete_image(str(media_path))
        except Exception:
            current_app.logger.warning("Could not remove an account media file.")
    for public_id in cloudinary_video_ids:
        try:
            from utils.cloudinary_handler import delete_video_from_cloudinary
            delete_video_from_cloudinary(public_id)
        except Exception:
            current_app.logger.warning("Could not remove an account video from remote storage.")
    return jsonify({"message": "Account deleted successfully."})



@auth_bp.post("/check-identity")
@limiter.limit("10 per minute")
def check_identity():
    payload = _get_payload()
    identifier = (payload.get("identifier") or "").strip().lower()
    action = (payload.get("action") or "signup").strip().lower() # signup or login

    if not identifier:
        return jsonify({"message": "Identifier is required."}), 400
    
    # For signup:
    # 1. We ONLY want to block if the username is already taken.
    # 2. Email and phone number are allowed to be reused across multiple accounts.
    if action == "signup":
        if "@" in identifier and not EMAIL_REGEX.match(identifier):
            return jsonify({"message": "Please provide a valid email address."}), 400
        if "@" not in identifier and not re.fullmatch(r"\+[1-9]\d{7,14}", identifier):
            return jsonify({"message": "Use a valid email address or phone number in international format."}), 400
        user_by_username = User.query.filter(User.username_lower == identifier).first()
        if user_by_username:
            return jsonify({"message": "An account with this username already exists."}), 409
        
        existing_contact = User.query.filter(
            or_(User.email_lower == identifier, User.phone_number == identifier)
        ).first()
        if existing_contact:
            return jsonify({"message": "An account already uses this email address or phone number."}), 409

        return jsonify({
            "message": "Identity check passed.",
            "exists": False
        })

    # For login:
    # We still need to find the user by username, email, or phone number to let them log in.
    user = User.query.filter(
        or_(
            User.email_lower == identifier,
            User.username_lower == identifier,
            User.phone_number == identifier
        )
    ).first()

    if action == "login" and not user:
        # Return same message to prevent username/email enumeration
        return jsonify({"message": "Identity check passed.", "exists": True})

    return jsonify({
        "message": "Identity check passed.",
        "exists": True
    })


@auth_bp.get("/username-availability")
@limiter.limit("30 per minute")
def username_availability():
    username = (request.args.get("username") or "").strip()
    reserved = {"admin", "administrator", "support", "help", "root", "api", "security"}
    valid = bool(re.fullmatch(r"[A-Za-z0-9._]{3,30}", username)) and username.lower() not in reserved
    if not valid:
        return jsonify({"available": False, "valid": False})
    exists = User.query.filter(User.username_lower == username.lower()).first() is not None
    return jsonify({"available": not exists, "valid": True})

@auth_bp.post("/send-otp")
@limiter.limit("5 per minute")
def send_otp():
    payload = _get_payload()
    captcha_error = _turnstile_error_response(payload)
    if captcha_error:
        return captcha_error
    identifier = (payload.get("identifier") or "").strip().lower()
    purpose = (payload.get("purpose") or "signup").strip().lower()

    if not identifier:
        return jsonify({"message": "Identifier is required."}), 400

    client_ip = get_client_ip()
    device_info = {
        "ip": client_ip,
        "device": parse_device_name(request.headers.get("User-Agent", "")),
        "location": get_device_location(client_ip)
    }

    res = generate_and_dispatch_otp(identifier, purpose, device_info)
    status_code = res.get("status_code", 200)
    
    res_copy = dict(res)
    res_copy.pop("status_code", None)
    
    return jsonify(res_copy), status_code

@auth_bp.post("/verify-otp")
@limiter.limit("10 per minute")
def verify_otp():
    payload = _get_payload()
    captcha_error = _turnstile_error_response(payload)
    if captcha_error:
        return captcha_error
    identifier = (payload.get("identifier") or "").strip().lower()
    otp = (payload.get("otp") or "").strip()
    purpose = (payload.get("purpose") or "signup").strip().lower()

    if not identifier or not otp:
        return jsonify({"message": "Identifier and OTP are required."}), 400

    verification = OtpVerification.query.filter_by(
        identifier=identifier, purpose=purpose, is_verified=False
    ).order_by(OtpVerification.created_at.desc()).first()

    if not verification:
        return jsonify({"message": "No pending verification code found."}), 404

    if verification.expires_at < datetime.utcnow():
        return jsonify({"message": "Verification code has expired."}), 400

    if verification.attempts >= 5:
        return jsonify({"message": "Verification code locked due to too many failed attempts. Please request a new code."}), 429

    # Compare hashed OTP
    if verification.otp != hash_otp(otp):
        verification.attempts += 1
        db.session.commit()
        remaining = 5 - verification.attempts
        return jsonify({"message": f"Invalid verification code. {remaining} attempts remaining." if remaining > 0 else "Code locked due to too many failed attempts."}), 400

    verification.is_verified = True
    db.session.commit()

    reset_token = None
    if purpose == "password_reset":
        # Find user by identifier
        user = User.query.filter(
            or_(User.email_lower == identifier, User.username_lower == identifier, User.phone_number == identifier)
        ).first()
        if user:
            from utils.jwt_helper import generate_password_reset_token
            reset_token = generate_password_reset_token(user.id)

    res_data = {
        "message": "OTP verified successfully.",
        "verification_id": verification.id
    }
    if reset_token:
        res_data["reset_token"] = reset_token

    return jsonify(res_data)


@auth_bp.post("/reset-password")
@limiter.limit("5 per minute")
def reset_password():
    payload = _get_payload()
    reset_token = (payload.get("reset_token") or "").strip()
    new_password = (payload.get("new_password") or "").strip()

    if not reset_token or not new_password:
        return jsonify({"message": "Reset token and new password are required."}), 400

    if len(new_password) < 12:
        return jsonify({"message": "New password must be at least 12 characters."}), 400

    from utils.jwt_helper import verify_password_reset_token, invalidate_password_reset_token
    claims = verify_password_reset_token(reset_token)
    if not claims:
        return jsonify({"message": "Invalid or expired reset token."}), 400

    user = db.session.get(User, claims["user_id"])
    if not user:
        return jsonify({"message": "User not found."}), 404

    user.set_password(new_password)
    user.token_version = (getattr(user, "token_version", 1) or 1) + 1
    # Single-use token invalidation
    invalidate_password_reset_token(claims.get("jti"))

    # Revoke all existing sessions for security
    DeviceSession.query.filter_by(user_id=user.id).delete()
    db.session.commit()

    return jsonify({"message": "Password reset successfully. All sessions revoked. Please log in with your new password."})


@auth_bp.get("/sessions")
@token_required
def get_sessions():
    sessions = DeviceSession.query.filter_by(user_id=g.current_user.id).order_by(DeviceSession.last_active.desc()).limit(100).all()
    current_session_id = getattr(g, "current_session_id", None)
    return jsonify([
        {
            **session.to_dict(),
            "is_current": session.id == current_session_id
        }
        for session in sessions
    ])


@auth_bp.post("/sessions/logout-others")
@token_required
def logout_others():
    current_session_id = getattr(g, "current_session_id", None)
    if current_session_id:
        DeviceSession.query.filter(
            DeviceSession.user_id == g.current_user.id,
            DeviceSession.id != current_session_id
        ).delete()
    else:
        DeviceSession.query.filter_by(user_id=g.current_user.id).delete()
        client_ip = get_client_ip()
        user_agent = request.headers.get("User-Agent", "")
        new_sess = DeviceSession(
            user_id=g.current_user.id,
            ip_address=client_ip,
            user_agent=user_agent,
            device_name=parse_device_name(user_agent),
            location=get_device_location(client_ip)
        )
        db.session.add(new_sess)
    db.session.commit()
    return jsonify({"message": "Successfully logged out from all other devices."})


@auth_bp.delete("/sessions/<session_id>")
@token_required
def delete_session(session_id):
    session = DeviceSession.query.filter_by(user_id=g.current_user.id, id=session_id).first()
    if not session:
        return jsonify({"message": "Session not found."}), 404
        
    current_session_id = getattr(g, "current_session_id", None)
    db.session.delete(session)
    db.session.commit()
    
    is_self = (session_id == current_session_id)
    return jsonify({
        "message": "Successfully terminated session.",
        "is_self": is_self
    })


@auth_bp.post("/link-identifier")
@token_required
def link_identifier():
    payload = _get_payload()
    identifier_type = payload.get("type") # "email" or "phone"
    value = (payload.get("value") or "").strip()
    verification_id = (payload.get("verification_id") or "").strip()
    
    if not identifier_type or not value:
        return jsonify({"message": "Identifier type and value are required."}), 400

    # Require OTP verification before linking
    if not verification_id:
        return jsonify({"message": "Please verify this identifier with an OTP first."}), 400

    if identifier_type not in {"email", "phone"}:
        return jsonify({"message": "Invalid identifier type."}), 400
    value = value.lower() if identifier_type == "email" else value
    verification = OtpVerification.query.filter_by(
        id=verification_id,
        identifier=value,
        purpose="link_identifier",
        is_verified=True
    ).first()

    if not verification or verification.expires_at < datetime.utcnow():
        return jsonify({"message": "Invalid or expired verification. Please verify the identifier first."}), 400
        
    if identifier_type == "email":
        value = value.lower()
        if not EMAIL_REGEX.match(value):
            return jsonify({"message": "Invalid email address."}), 400
            
        g.current_user.email = value
    elif identifier_type == "phone":
        g.current_user.phone_number = value
    try:
        db.session.delete(verification)
        db.session.commit()
    except IntegrityError:
        db.session.rollback()
        return jsonify({"message": "This identifier is already linked to another account."}), 409
    return jsonify({
        "message": f"Successfully linked {identifier_type}.",
        "user": g.current_user.to_dict(viewer_id=g.current_user.id, include_email=True, include_settings=True)
    })


@auth_bp.post("/link-identifier/otp/send")
@limiter.limit("5 per minute")
@token_required
def send_link_identifier_otp():
    payload = _get_payload()
    identifier_type = payload.get("type")
    value = (payload.get("value") or "").strip()
    if identifier_type not in {"email", "phone"} or not value:
        return jsonify({"message": "Choose a valid email address or phone number."}), 400
    if identifier_type == "email":
        value = value.lower()
        if not EMAIL_REGEX.fullmatch(value):
            return jsonify({"message": "Enter a valid email address."}), 400
        used = User.query.filter(User.email_lower == value, User.id != g.current_user.id).first()
    else:
        if not re.fullmatch(r"\+[1-9]\d{7,14}", value):
            return jsonify({"message": "Enter a phone number in international format."}), 400
        used = User.query.filter(User.phone_number == value, User.id != g.current_user.id).first()
    if used:
        return jsonify({"message": "This identifier is already linked to another account."}), 409

    delivery = generate_and_dispatch_otp(value, "link_identifier", {
        "ip": request.remote_addr,
        "device": parse_device_name(request.headers.get("User-Agent", "")),
        "location": None,
    })
    status_code = delivery.get("status_code", 503)
    return jsonify({"message": delivery.get("message", "Unable to send a verification code.")}), status_code


@auth_bp.post("/link-identifier/otp/verify")
@limiter.limit("10 per minute")
@token_required
def verify_link_identifier_otp():
    payload = _get_payload()
    identifier_type = payload.get("type")
    value = (payload.get("value") or "").strip()
    otp = (payload.get("otp") or "").strip()
    if identifier_type not in {"email", "phone"} or not value or not re.fullmatch(r"\d{6}", otp):
        return jsonify({"message": "Enter the identifier and six-digit verification code."}), 400
    value = value.lower() if identifier_type == "email" else value
    verification = OtpVerification.query.filter_by(identifier=value, purpose="link_identifier", is_verified=False).order_by(OtpVerification.created_at.desc()).first()
    if not verification or verification.expires_at < datetime.utcnow():
        return jsonify({"message": "The code is invalid or expired. Request a new one."}), 400
    if verification.attempts >= 5:
        return jsonify({"message": "Too many attempts. Request a new code."}), 429
    if verification.otp != hash_otp(otp):
        verification.attempts += 1
        db.session.commit()
        return jsonify({"message": "The verification code is incorrect."}), 400
    verification.is_verified = True
    db.session.commit()
    return jsonify({"message": "Identifier verified.", "verification_id": verification.id})


@auth_bp.post("/unlink-identifier")
@token_required
def unlink_identifier():
    payload = _get_payload()
    identifier_type = payload.get("type") # "email" or "phone"
    
    if not identifier_type:
        return jsonify({"message": "Identifier type is required."}), 400
        
    if identifier_type == "email":
        if not g.current_user.phone_number:
            return jsonify({"message": "Cannot unlink email. You must have a phone number linked to preserve access."}), 400
        g.current_user.email = None
    elif identifier_type == "phone":
        if not g.current_user.email:
            return jsonify({"message": "Cannot unlink phone number. You must have an email linked to preserve access."}), 400
        g.current_user.phone_number = None
    else:
        return jsonify({"message": "Invalid identifier type."}), 400
        
    db.session.commit()
    return jsonify({
        "message": f"Successfully unlinked {identifier_type}.",
        "user": g.current_user.to_dict(viewer_id=g.current_user.id, include_email=True, include_settings=True)
    })


@auth_bp.post("/refresh")
def refresh_token():
    origin = request.headers.get("Origin")
    if not origin:
        referer = request.headers.get("Referer")
        origin = f"{urlsplit(referer).scheme}://{urlsplit(referer).netloc}" if referer else None
    origins = current_app.config.get("CORS_ORIGINS", [])
    if not origin or origin.rstrip("/") not in {allowed.rstrip("/") for allowed in origins if allowed != "*"}:
        return jsonify({"message": "Forbidden cross-origin refresh attempt."}), 403

    old_token = request.cookies.get("refresh_token")
    if not old_token:
        return jsonify({"message": "Refresh token missing."}), 401

    from utils.jwt_helper import rotate_refresh_token
    new_access_token, new_refresh_token = rotate_refresh_token(old_token)

    if not new_access_token:
        return jsonify({"message": "Invalid or expired session. Please log in again."}), 401

    response = jsonify({
        "token": new_access_token,
        "message": "Token refreshed successfully."
    })

    response.set_cookie(
        "refresh_token",
        new_refresh_token,
        httponly=True,
        secure=True,
        samesite="None",
        max_age=30 * 24 * 60 * 60  # 30 days
    )
    return response


@auth_bp.post("/logout")
def logout():
    old_token = request.cookies.get("refresh_token")
    if old_token:
        from models.device_session import DeviceSession
        from utils.jwt_helper import hash_token
        session = DeviceSession.query.filter_by(refresh_token=hash_token(old_token)).first()
        if session:
            db.session.delete(session)
            db.session.commit()

    response = jsonify({"message": "Logged out successfully."})
    response.delete_cookie("refresh_token", httponly=True, secure=True, samesite="None")
    return response
