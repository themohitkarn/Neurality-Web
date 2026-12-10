import re
from datetime import datetime

from flask import Blueprint, current_app, g, jsonify, request
from sqlalchemy import func, or_
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm.exc import StaleDataError

from extensions import db
from models.post import Post
from models.user import User
from utils.follow_rules import (
    FOLLOW_REQUEST_ACCEPTED,
    FOLLOW_REQUEST_REJECTED,
    get_follow_access_state,
    list_follow_requests_for_user,
    toggle_follow_user,
    respond_to_follow_request as apply_follow_request_response,
)
from utils.image_handler import delete_image, save_uploaded_image
from utils.jwt_helper import get_current_user_optional, token_required


user_bp = Blueprint("users", __name__)
EMAIL_REGEX = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]+$")
ALLOWED_THEME_PREFERENCES = {"system", "light", "dark"}
ALLOWED_ACCOUNT_TYPES = {"personal", "professional", "creator"}


@user_bp.get("/onboarding/suggestions")
def onboarding_suggestions():
    users = User.query.filter(User.is_private.is_(False)).order_by(func.random()).limit(10).all()
    return jsonify({"users": [user.to_dict(include_email=False) for user in users]})


def _get_payload():
    return request.form if request.form else (request.get_json(silent=True) or {})


def _bool_value(value, default=False):
    if isinstance(value, bool):
        return value
    if value is None:
        return default
    if isinstance(value, (int, float)):
        return bool(value)

    normalized = str(value).strip().lower()
    if normalized in {"true", "1", "yes", "on"}:
        return True
    if normalized in {"false", "0", "no", "off"}:
        return False
    return default


def _normalize_website(value):
    website = (value or "").strip()
    if not website:
        return None
    if not re.match(r"^https?://", website, re.IGNORECASE):
        website = f"https://{website}"
    return website


def _attach_follow_access(data, viewer, target):
    if not viewer or not target or viewer.id == target.id:
        data["follow_request_status"] = None
        data["follow_request_direction"] = None
        data["follow_request_id"] = None
        data["can_follow_directly"] = False
        data["can_request_follow"] = False
        return data

    follow_access = get_follow_access_state(viewer, target)
    data["follow_request_status"] = follow_access["follow_request_status"]
    data["follow_request_direction"] = follow_access["follow_request_direction"]
    data["follow_request_id"] = follow_access["follow_request_id"]
    data["can_follow_directly"] = follow_access["can_follow_directly"]
    data["can_request_follow"] = follow_access["can_request_follow"]
    return data


@user_bp.get("/search")
def search_users():
    query = (request.args.get("q") or "").strip()
    if not query:
        return jsonify({"users": []})

    viewer = get_current_user_optional()
    viewer_id = viewer.id if viewer else None
    
    blocked_ids = None
    if viewer:
        from models.social import BlockedUser
        blocked_ids = db.session.query(BlockedUser.blocked_id.label("user_id")).filter(
            BlockedUser.blocker_id == viewer.id
        ).union(
            db.session.query(BlockedUser.blocker_id.label("user_id")).filter(
                BlockedUser.blocked_id == viewer.id
            )
        )

    q_lower = query.lower()
    # Fast indexed prefix search first, fallback to contains search
    users = (
        User.query.filter(
            or_(
                User.username_lower.like(f"{q_lower}%"),
                func.lower(func.coalesce(User.full_name, "")).like(f"{q_lower}%"),
            )
        )
    )
    if blocked_ids is not None:
        users = users.filter(~User.id.in_(blocked_ids), User.id != viewer.id)

    results = users.order_by(User.username.asc()).limit(8).all()

    # If prefix search yielded fewer than 4 results, complement with substring search
    if len(results) < 4:
        found_ids = {u.id for u in results}
        sub_users = User.query.filter(
            or_(
                User.username_lower.like(f"%{q_lower}%"),
                func.lower(func.coalesce(User.full_name, "")).like(f"%{q_lower}%"),
            ),
            ~User.id.in_(found_ids)
        )
        if blocked_ids is not None:
            sub_users = sub_users.filter(~User.id.in_(blocked_ids), User.id != viewer.id)
        results.extend(sub_users.order_by(User.username.asc()).limit(8 - len(results)).all())

    return jsonify({"users": [user.to_dict(viewer_id=viewer_id, include_email=False) for user in results]})


@user_bp.get("/<int:user_id>")
def get_user_profile(user_id):
    user = db.session.get(User, user_id)
    if not user:
        return jsonify({"message": "User not found."}), 404

    viewer = get_current_user_optional()
    viewer_id = viewer.id if viewer else None
    
    is_blocked_by_viewer = False
    is_blocked_by_target = False
    
    if viewer:
        from models.social import BlockedUser
        is_blocked_by_viewer = BlockedUser.query.filter_by(blocker_id=viewer.id, blocked_id=user.id).first() is not None
        is_blocked_by_target = BlockedUser.query.filter_by(blocker_id=user.id, blocked_id=viewer.id).first() is not None
        
        if is_blocked_by_viewer or is_blocked_by_target:
            return jsonify({"message": "User not found."}), 404

    data = user.to_dict(viewer_id=viewer_id, include_email=viewer_id == user.id, include_posts=False)
    can_view_posts = user.can_view_profile(viewer_id)
    data["requires_follow"] = bool(user.is_private and not can_view_posts)
    data["posts"] = []
    data["stories"] = []
    
    if viewer:
        data = _attach_follow_access(data, viewer, user)
        
    data["is_blocked"] = False
    data["blocked_by_them"] = False

    if can_view_posts:
        from sqlalchemy.orm import joinedload
        from utils.pagination import cursor_page
        try:
            posts, posts_cursor, limit = cursor_page(
                Post.query.options(joinedload(Post.author)).filter_by(user_id=user.id),
                Post, default_limit=18, max_limit=50,
            )
        except ValueError as exc:
            return jsonify({"message": str(exc)}), 400
        from models.post import serialize_posts
        data["posts"] = serialize_posts(posts, current_user_id=viewer_id, include_comments=False)
        data["posts_next_cursor"] = posts_cursor
        data["posts_has_next"] = posts_cursor is not None
        from models.story import Story
        data["stories"] = [story.to_dict(current_user_id=viewer_id) for story in (
            Story.query.filter(Story.user_id == user.id, Story.expires_at > datetime.utcnow())
            .order_by(Story.created_at.desc()).limit(50).all()
        )]
    return jsonify({"user": data})


@user_bp.get("/<int:user_id>/connections")
@token_required
def get_user_connections(user_id):
    user = db.session.get(User, user_id)
    if not user:
        return jsonify({"message": "User not found."}), 404

    relation_type = (request.args.get("type") or "followers").strip().lower()
    if relation_type not in {"followers", "following"}:
        return jsonify({"message": "type must be followers or following."}), 400

    if user.is_private and user.id != g.current_user.id and not user.is_followed_by(g.current_user.id):
        return jsonify({"message": "Follow this user to view their social graph."}), 403

    relation_query = user.followers if relation_type == "followers" else user.following
    from utils.pagination import cursor_page
    try:
        related_users, next_cursor, limit = cursor_page(
            relation_query, User, sort_key="username", direction="asc", default_limit=30, max_limit=100,
        )
    except ValueError as exc:
        return jsonify({"message": str(exc)}), 400

    return jsonify(
        {
            "type": relation_type,
            "users": [item.to_dict(viewer_id=g.current_user.id, include_email=False) for item in related_users],
            "next_cursor": next_cursor,
            "has_next": next_cursor is not None,
            "limit": limit,
        }
    )


@user_bp.get("/me")
@token_required
def get_current_profile():
    return jsonify(
        {
            "user": g.current_user.to_dict(
                viewer_id=g.current_user.id,
                include_email=True,
                include_posts=True,
                include_settings=True,
            )
        }
    )


@user_bp.put("/me")
@token_required
def update_current_profile():
    payload = _get_payload()
    username = (payload.get("username") or g.current_user.username or "").strip()
    email = (payload.get("email") or g.current_user.email or "").strip().lower()
    full_name = (payload.get("full_name") or "").strip()
    bio = (payload.get("bio") or "").strip()
    website = _normalize_website(payload.get("website"))
    location = (payload.get("location") or "").strip()
    remove_profile_pic = _bool_value(payload.get("remove_profile_pic"), default=False)

    if not username:
        return jsonify({"message": "Username is required."}), 400

    if len(username) < 3 or len(username) > 50:
        return jsonify({"message": "Username must be between 3 and 50 characters."}), 400

    if not email or not EMAIL_REGEX.match(email):
        return jsonify({"message": "Please provide a valid email address."}), 400

    if len(full_name) > 120:
        return jsonify({"message": "Full name must be 120 characters or fewer."}), 400

    if len(bio) > 255:
        return jsonify({"message": "Bio must be 255 characters or fewer."}), 400

    if location and len(location) > 120:
        return jsonify({"message": "Location must be 120 characters or fewer."}), 400

    conflicting_user = User.query.filter(
        or_(User.username_lower == username.lower(), User.email_lower == email),
        User.id != g.current_user.id,
    ).first()
    if conflicting_user:
        return jsonify({"message": "That username or email is already in use."}), 409

    old_profile_pic = g.current_user.profile_pic
    new_profile_pic = None

    if "profile_pic" in request.files and request.files["profile_pic"].filename:
        try:
            new_profile_pic = save_uploaded_image(request.files["profile_pic"], category="avatars")
        except ValueError as exc:
            return jsonify({"message": str(exc)}), 400

    if remove_profile_pic:
        g.current_user.profile_pic = None

    if new_profile_pic:
        g.current_user.profile_pic = new_profile_pic

    g.current_user.username = username
    g.current_user.email = email
    g.current_user.full_name = full_name or None
    g.current_user.bio = bio or None
    g.current_user.website = website
    g.current_user.location = location or None

    try:
        db.session.commit()
    except IntegrityError:
        db.session.rollback()
        if new_profile_pic:
            delete_image(new_profile_pic)
        return jsonify({"message": "That username or email is already in use."}), 409
    except Exception:
        db.session.rollback()
        current_app.logger.exception("Failed to update user profile.")
        if new_profile_pic:
            delete_image(new_profile_pic)
        return jsonify({"message": "Unable to update profile."}), 500

    if new_profile_pic and old_profile_pic and old_profile_pic != new_profile_pic:
        delete_image(old_profile_pic)
    elif remove_profile_pic and old_profile_pic and not new_profile_pic:
        delete_image(old_profile_pic)

    return jsonify(
        {
            "message": "Profile updated successfully.",
            "user": g.current_user.to_dict(
                viewer_id=g.current_user.id,
                include_email=True,
                include_settings=True,
            ),
        }
    )


@user_bp.get("/settings")
@token_required
def get_settings():
    return jsonify(
        {
            "user": g.current_user.to_dict(
                viewer_id=g.current_user.id,
                include_email=True,
                include_settings=True,
            )
        }
    )


@user_bp.post("/fcm-token")
@token_required
def register_fcm_token():
    payload = request.get_json(silent=True) or {}
    token = payload.get("token")
    if not token:
        return jsonify({"message": "Token is required."}), 400
    
    g.current_user.fcm_token = token
    db.session.commit()
    return jsonify({"message": "Token saved successfully."}), 200


@user_bp.put("/settings")
@token_required
def update_settings():
    payload = request.get_json(silent=True) or {}
    theme_preference = (payload.get("theme_preference") or g.current_user.theme_preference or "system").strip().lower()
    account_type = (payload.get("account_type") or g.current_user.account_type or "personal").strip().lower()
    
    ALLOWED_THEMES = {"system", "light", "dark", "amoled", "custom"}
    if theme_preference not in ALLOWED_THEMES:
        return jsonify({"message": "Theme preference must be system, light, dark, amoled, or custom."}), 400
    if account_type not in ALLOWED_ACCOUNT_TYPES:
        return jsonify({"message": "Account type must be personal, professional, or creator."}), 400

    g.current_user.theme_preference = theme_preference
    g.current_user.is_private = _bool_value(payload.get("is_private"), default=g.current_user.is_private)
    g.current_user.account_type = account_type
    g.current_user.allow_message_requests = _bool_value(
        payload.get("allow_message_requests"),
        default=g.current_user.allow_message_requests,
    )
    g.current_user.show_activity_status = _bool_value(
        payload.get("show_activity_status"),
        default=g.current_user.show_activity_status,
    )
    g.current_user.email_notifications = _bool_value(
        payload.get("email_notifications"),
        default=g.current_user.email_notifications,
    )
    g.current_user.push_notifications = _bool_value(
        payload.get("push_notifications"),
        default=g.current_user.push_notifications,
    )
    g.current_user.autoplay_reels = _bool_value(
        payload.get("autoplay_reels"),
        default=g.current_user.autoplay_reels,
    )
    g.current_user.reduce_data_usage = _bool_value(
        payload.get("reduce_data_usage"),
        default=g.current_user.reduce_data_usage,
    )
    g.current_user.read_receipts_enabled = _bool_value(
        payload.get("read_receipts_enabled"),
        default=g.current_user.read_receipts_enabled,
    )
    g.current_user.typing_indicators_enabled = _bool_value(
        payload.get("typing_indicators_enabled"),
        default=g.current_user.typing_indicators_enabled,
    )

    # Granular privacy controls
    allowed_privacy = {"everyone", "followers", "nobody"}
    allowed_story_privacy = {"everyone", "followers", "close_friends"}

    who_can_comment = (payload.get("who_can_comment") or "").strip().lower()
    if who_can_comment and who_can_comment in allowed_privacy:
        g.current_user.who_can_comment = who_can_comment

    who_can_tag = (payload.get("who_can_tag") or "").strip().lower()
    if who_can_tag and who_can_tag in allowed_privacy:
        g.current_user.who_can_tag = who_can_tag

    story_privacy = (payload.get("story_privacy") or "").strip().lower()
    if story_privacy and story_privacy in allowed_story_privacy:
        g.current_user.story_privacy = story_privacy

    # Dynamically persist any extra theme/ui/flag metadata into theme_metadata
    import json
    meta = {}
    if g.current_user.theme_metadata:
        try:
            meta = json.loads(g.current_user.theme_metadata)
        except Exception:
            pass

    model_columns = {
        "theme_preference", "is_private", "account_type", "allow_message_requests",
        "show_activity_status", "email_notifications", "push_notifications",
        "autoplay_reels", "reduce_data_usage", "read_receipts_enabled",
        "typing_indicators_enabled", "who_can_comment", "who_can_tag", "story_privacy"
    }

    ALLOWED_META_KEYS = {
        "accent_color", "custom_bg", "custom_bg_card", "custom_bg_elevated",
        "custom_border", "custom_text", "custom_accent", "custom_accent_end",
        "amoled_mode", "ui_density", "font_size", "animation_intensity",
        "compact_mode", "sidebar_collapsed", "notification_sound", "message_preview",
        "biometric_lock_enabled", "app_lock_timeout", "language",
        "haptic_feedback", "animation_speed", "chat_wallpaper",
        "default_chat_theme", "default_disappearing_timer", "notif_sound",
        "notif_vibration", "notif_likes", "notif_follows", "notif_comments",
        "notif_reels", "notif_messages", "notif_mentions", "notif_stories",
        "device_camera_enabled", "device_microphone_enabled", "device_notifications_enabled",
        "device_permission_camera", "device_permission_mic",
        "device_permission_storage", "device_permission_location",
        "hidden_words", "content_autoplay", "content_datasaver",
        "content_hqmedia", "content_airecom", "content_nsfw",
        "content_sensitivity", "recommendation_tuning",
        "app_lang", "app_archive_save", "app_tablet_layout",
        "flag_early_access", "flag_dm_reactions_v2", "flag_ai_translation",
        "flag_webrtc_calling_v2", "flag_beta_rollout_10", "flag_beta_reels_engine",
        "flag_smart_preload", "flag_ai_feed_ranker", "flag_new_profile_layout",
    }

    BOOL_META_KEYS = {
        "biometric_lock_enabled", "haptic_feedback", "amoled_mode",
        "compact_mode", "sidebar_collapsed", "message_preview",
        "notif_vibration", "notif_likes", "notif_follows", "notif_comments",
        "notif_reels", "notif_messages", "notif_mentions", "notif_stories",
        "device_camera_enabled", "device_microphone_enabled", "device_notifications_enabled",
        "device_permission_camera", "device_permission_mic",
        "device_permission_storage", "device_permission_location",
        "content_autoplay", "content_datasaver", "content_hqmedia",
        "content_airecom", "content_nsfw", "app_archive_save", "app_tablet_layout",
        "flag_early_access", "flag_dm_reactions_v2", "flag_ai_translation",
        "flag_webrtc_calling_v2", "flag_beta_rollout_10", "flag_beta_reels_engine",
        "flag_smart_preload", "flag_ai_feed_ranker", "flag_new_profile_layout",
    }

    STRING_META_KEYS = {
        "accent_color", "custom_bg", "custom_bg_card", "custom_bg_elevated",
        "custom_border", "custom_text", "custom_accent", "custom_accent_end",
        "font_size", "animation_intensity", "animation_speed", "language",
        "chat_wallpaper", "notif_sound", "notification_sound",
        "content_sensitivity", "recommendation_tuning", "app_lang",
    }

    for key, val in payload.items():
        if key not in model_columns and key in ALLOWED_META_KEYS:
            if key == "default_chat_theme" and (not isinstance(val, str) or val not in {"default", "matcha", "lavender", "ocean", "sunset"}):
                return jsonify({"message": "The selected chat theme is invalid."}), 400
            if key == "default_disappearing_timer" and (isinstance(val, bool) or val not in {0, 60, 3600, 86400, 604800}):
                return jsonify({"message": "The disappearing timer value is invalid."}), 400
            if key == "ui_density" and (not isinstance(val, str) or val not in {"default", "compact", "cozy"}):
                return jsonify({"message": "The UI density option is invalid."}), 400
            if key == "hidden_words":
                if not isinstance(val, list) or len(val) > 50 or any(not isinstance(w, str) or not w.strip() or len(w.strip()) > 40 for w in val):
                    return jsonify({"message": "Hidden words must be a list of up to 50 short keywords."}), 400
                meta[key] = [w.strip().lower() for w in val]
                continue
            if key in BOOL_META_KEYS and not isinstance(val, bool):
                return jsonify({"message": "The setting value is invalid."}), 400
            if key == "biometric_lock_enabled" and val is True:
                from models.webauthn_credential import WebAuthnCredential
                has_passkey = WebAuthnCredential.query.filter_by(user_id=g.current_user.id).count() > 0
                if not g.current_user.app_lock_pin_hash and not has_passkey:
                    return jsonify({"message": "Set an App Lock PIN or register a Passkey before enabling App Lock."}), 400
            if key in STRING_META_KEYS and (not isinstance(val, str) or len(val) > 80):
                return jsonify({"message": "The setting value is invalid."}), 400
            if key == "app_lock_timeout" and (isinstance(val, bool) or not isinstance(val, int) or val < 0 or val > 86400):
                return jsonify({"message": "The lock timeout value is invalid."}), 400
            meta[key] = val

    g.current_user.theme_metadata = json.dumps(meta)

    try:
        db.session.commit()
    except Exception:
        db.session.rollback()
        current_app.logger.exception("Failed to update user settings.")
        return jsonify({"message": "Unable to update settings."}), 500

    return jsonify(
        {
            "message": "Settings updated successfully.",
            "user": g.current_user.to_dict(
                viewer_id=g.current_user.id,
                include_email=True,
                include_settings=True,
            ),
        }
    )


@user_bp.post("/follow/<int:user_id>")
@token_required
def toggle_follow(user_id):
    user_to_follow = db.session.get(User, user_id)
    if not user_to_follow:
        return jsonify({"message": "User not found."}), 404

    if g.current_user.id == user_to_follow.id:
        return jsonify({"message": "You cannot follow yourself."}), 400

    try:
        result = toggle_follow_user(g.current_user, user_to_follow)
        db.session.commit()
    except ValueError as exc:
        db.session.rollback()
        return jsonify({"message": str(exc)}), 400
    except (IntegrityError, StaleDataError):
        db.session.rollback()
        is_following = g.current_user.following.filter(User.id == user_to_follow.id).count() > 0
        access_state = get_follow_access_state(g.current_user, user_to_follow)
        result = {
            "message": "Follow state updated.",
            "following": is_following,
            "follow_requested": access_state["follow_request_status"] == "pending" and access_state["follow_request_direction"] == "outgoing",
        }

    access_state = get_follow_access_state(g.current_user, user_to_follow)

    return jsonify(
        {
            "message": result["message"],
            "following": result["following"],
            "follow_requested": result["follow_requested"],
            "follow_request_status": access_state["follow_request_status"],
            "follow_request_direction": access_state["follow_request_direction"],
            "follow_request_id": access_state["follow_request_id"],
            "followers_count": user_to_follow.followers.count(),
            "following_count": user_to_follow.following.count(),
        }
    )


@user_bp.get("/follow-requests")
@token_required
def get_follow_requests():
    try:
        incoming, outgoing, incoming_cursor, outgoing_cursor = list_follow_requests_for_user(g.current_user.id)
    except ValueError as exc:
        return jsonify({"message": str(exc)}), 400

    return jsonify(
        {
            "incoming": [item.to_dict(current_user_id=g.current_user.id) for item in incoming],
            "outgoing": [item.to_dict(current_user_id=g.current_user.id) for item in outgoing],
            "incoming_next_cursor": incoming_cursor,
            "outgoing_next_cursor": outgoing_cursor,
            "has_more_incoming": incoming_cursor is not None,
            "has_more_outgoing": outgoing_cursor is not None,
        }
    )


@user_bp.post("/follow-requests/respond")
@token_required
def respond_to_follow_request():
    payload = request.get_json(silent=True) or {}
    request_id = payload.get("request_id")
    action = (payload.get("action") or FOLLOW_REQUEST_ACCEPTED).strip().lower()

    if not request_id:
        return jsonify({"message": "request_id is required."}), 400

    if action not in {FOLLOW_REQUEST_ACCEPTED, FOLLOW_REQUEST_REJECTED}:
        return jsonify({"message": "action must be accepted or rejected."}), 400

    try:
        follow_request = apply_follow_request_response(g.current_user, request_id, action)
        db.session.commit()
    except ValueError as exc:
        db.session.rollback()
        return jsonify({"message": str(exc)}), 400
    except LookupError as exc:
        db.session.rollback()
        return jsonify({"message": str(exc)}), 404
    except PermissionError as exc:
        db.session.rollback()
        return jsonify({"message": str(exc)}), 403
    except RuntimeError as exc:
        db.session.rollback()
        return jsonify({"message": str(exc)}), 400
    except IntegrityError:
        db.session.rollback()
        from models.follow_request import FollowRequest
        follow_request = db.session.get(FollowRequest, request_id)
        if not follow_request:
            return jsonify({"message": "Follow request not found."}), 404

    return jsonify(
        {
            "message": "Follow request accepted." if action == FOLLOW_REQUEST_ACCEPTED else "Follow request rejected.",
            "request": follow_request.to_dict(current_user_id=g.current_user.id),
            "followers_count": g.current_user.followers.count(),
        }
    )
