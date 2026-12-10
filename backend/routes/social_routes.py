from flask import Blueprint, current_app, g, jsonify, request
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm.exc import StaleDataError

from extensions import db, limiter
from models.post import Post
from models.social import BlockedUser, HiddenContent, MutedUser, PinnedPost, PinnedReel, Report, RestrictedUser, SavedPost
from models.user import User
from utils.jwt_helper import token_required


social_bp = Blueprint("social", __name__)
social_bp.strict_slashes = False


# ─── Save/Bookmark Posts ───


@social_bp.post("/posts/<int:post_id>/save")
@token_required
def toggle_save_post(post_id):
    post = db.session.get(Post, post_id)
    if not post:
        return jsonify({"message": "Post not found."}), 404

    existing = SavedPost.query.filter_by(user_id=g.current_user.id, post_id=post_id).first()
    if existing:
        SavedPost.query.filter_by(user_id=g.current_user.id, post_id=post_id).delete()
        db.session.commit()
        return jsonify({"message": "Post unsaved.", "saved": False})
    else:
        saved = SavedPost(user_id=g.current_user.id, post_id=post_id)
        db.session.add(saved)
        try:
            db.session.commit()
            return jsonify({"message": "Post saved.", "saved": True})
        except IntegrityError:
            db.session.rollback()
            is_saved = SavedPost.query.filter_by(user_id=g.current_user.id, post_id=post_id).first() is not None
            return jsonify({"message": "Post saved." if is_saved else "Post unsaved.", "saved": is_saved})


@social_bp.get("/saved")
@token_required
def get_saved_posts():
    page = max(int(request.args.get("page", 1)), 1)
    per_page = min(max(int(request.args.get("per_page", 12)), 1), 30)

    pagination = (
        SavedPost.query.filter_by(user_id=g.current_user.id)
        .order_by(SavedPost.created_at.desc())
        .paginate(page=page, per_page=per_page, error_out=False)
    )

    posts = [sp.post.to_dict(current_user_id=g.current_user.id) for sp in pagination.items if sp.post]
    reels = [sp.reel.to_dict(current_user_id=g.current_user.id) for sp in pagination.items if sp.reel]
    return jsonify({"posts": posts, "reels": reels, "page": page, "has_next": pagination.has_next})


# ─── Pin Posts ───


@social_bp.post("/posts/<int:post_id>/pin")
@token_required
def toggle_pin_post(post_id):
    post = db.session.get(Post, post_id)
    if not post:
        return jsonify({"message": "Post not found."}), 404
    if post.user_id != g.current_user.id:
        return jsonify({"message": "You can only pin your own posts."}), 403

    # Lock the user's row so concurrent pin requests serialize safely against the 3-pin limit.
    db.session.query(User.id).filter_by(id=g.current_user.id).with_for_update().first()

    existing = PinnedPost.query.filter_by(user_id=g.current_user.id, post_id=post_id).first()
    if existing:
        PinnedPost.query.filter_by(user_id=g.current_user.id, post_id=post_id).delete()
        db.session.commit()
        return jsonify({"message": "Post unpinned.", "pinned": False})

    # Limit to 3 pinned posts
    pinned_count = PinnedPost.query.filter_by(user_id=g.current_user.id).count()
    if pinned_count >= 3:
        db.session.rollback()
        return jsonify({"message": "You can only pin up to 3 posts."}), 400

    pinned = PinnedPost(user_id=g.current_user.id, post_id=post_id, position=pinned_count)
    db.session.add(pinned)
    try:
        db.session.commit()
        return jsonify({"message": "Post pinned.", "pinned": True})
    except (IntegrityError, StaleDataError):
        db.session.rollback()
        is_pinned = PinnedPost.query.filter_by(user_id=g.current_user.id, post_id=post_id).first() is not None
        if is_pinned:
            return jsonify({"message": "Post pinned.", "pinned": True})
        return jsonify({"message": "You can only pin up to 3 posts."}), 400


# ─── Block/Unblock Users ───


@social_bp.post("/users/<int:user_id>/block")
@token_required
def toggle_block(user_id):
    if user_id == g.current_user.id:
        return jsonify({"message": "You cannot block yourself."}), 400

    target = db.session.get(User, user_id)
    if not target:
        return jsonify({"message": "User not found."}), 404

    existing = BlockedUser.query.filter_by(blocker_id=g.current_user.id, blocked_id=user_id).first()
    if existing:
        BlockedUser.query.filter_by(blocker_id=g.current_user.id, blocked_id=user_id).delete()
        try:
            db.session.commit()
        except (IntegrityError, StaleDataError):
            db.session.rollback()
        return jsonify({"message": f"Unblocked {target.username}.", "blocked": False})
    else:
        block = BlockedUser(blocker_id=g.current_user.id, blocked_id=user_id)
        db.session.add(block)

        # Also unfollow each other
        if g.current_user.following.filter(User.id == target.id).first():
            g.current_user.following.remove(target)
        if target.following.filter(User.id == g.current_user.id).first():
            target.following.remove(g.current_user)

        try:
            db.session.commit()
        except (IntegrityError, StaleDataError):
            db.session.rollback()
            is_blocked = BlockedUser.query.filter_by(blocker_id=g.current_user.id, blocked_id=user_id).first() is not None
            return jsonify({"message": f"Blocked {target.username}." if is_blocked else f"Unblocked {target.username}.", "blocked": is_blocked})
        return jsonify({"message": f"Blocked {target.username}.", "blocked": True})


@social_bp.get("/blocked")
@token_required
def list_blocked():
    from utils.pagination import cursor_page
    try:
        blocked, next_cursor, limit = cursor_page(
            BlockedUser.query.filter_by(blocker_id=g.current_user.id), BlockedUser,
            default_limit=30, max_limit=100,
        )
    except ValueError as exc:
        return jsonify({"message": str(exc)}), 400
    users = []
    for b in blocked:
        from utils.image_handler import build_media_url
        users.append({
            "id": b.blocked.id,
            "username": b.blocked.username,
            "profile_pic": build_media_url(b.blocked.profile_pic),
        })
    return jsonify({"blocked_users": users, "next_cursor": next_cursor, "has_next": next_cursor is not None, "limit": limit})


# ─── Report System ───


@social_bp.post("/report")
@limiter.limit("10 per minute")
@token_required
def create_report():
    data = request.get_json(silent=True) or {}
    target_type = data.get("target_type")
    target_id = data.get("targetId", data.get("target_id"))
    reason = data.get("reason")

    if not all([target_type, target_id, reason]) or isinstance(target_id, bool):
        return jsonify({"message": "target_type, target_id, and reason are required."}), 400
    try:
        target_id = int(target_id)
    except (TypeError, ValueError):
        return jsonify({"message": "target_id must be a positive integer."}), 400
    if target_id <= 0 or not isinstance(reason, str) or len(reason) > 50:
        return jsonify({"message": "The report details are invalid."}), 400

    valid_types = {"user", "post", "reel", "story", "comment", "message"}
    if target_type not in valid_types:
        return jsonify({"message": f"target_type must be one of: {', '.join(valid_types)}"}), 400

    report = Report(
        reporter_id=g.current_user.id,
        target_type=target_type,
        target_id=target_id,
        reason=reason,
        description=data.get("description", ""),
    )
    db.session.add(report)
    db.session.commit()

    return jsonify({"message": "Report submitted. We'll review it shortly.", "report_id": report.id}), 201


def _relationship_list(model, foreign_key, target_key):
    from sqlalchemy.orm import joinedload
    rows = (model.query.options(joinedload(getattr(model, target_key)))
            .filter(getattr(model, foreign_key) == g.current_user.id)
            .order_by(model.created_at.desc(), model.id.desc()).limit(100).all())
    return [{"id": getattr(row, target_key).id, "username": getattr(row, target_key).username,
             "profile_pic": getattr(row, target_key).to_dict(viewer_id=g.current_user.id).get("profile_pic")}
            for row in rows if getattr(row, target_key)]


@social_bp.get("/muted")
@limiter.limit("60 per minute")
@token_required
def list_muted_users():
    users = _relationship_list(MutedUser, "user_id", "muted_user")
    return jsonify({"users": users, "count": len(users)})


@social_bp.post("/users/<int:user_id>/mute")
@limiter.limit("30 per minute")
@token_required
def mute_user(user_id):
    if user_id == g.current_user.id:
        return jsonify({"message": "You cannot mute yourself."}), 400
    target = db.session.get(User, user_id)
    if not target:
        return jsonify({"message": "User not found."}), 404
    try:
        db.session.add(MutedUser(user_id=g.current_user.id, muted_user_id=user_id))
        db.session.commit()
    except IntegrityError:
        db.session.rollback()
    return jsonify({"message": "Account muted.", "muted": True})


@social_bp.delete("/users/<int:user_id>/mute")
@limiter.limit("30 per minute")
@token_required
def unmute_user(user_id):
    MutedUser.query.filter_by(user_id=g.current_user.id, muted_user_id=user_id).delete()
    db.session.commit()
    return jsonify({"message": "Account unmuted.", "muted": False})


@social_bp.get("/restricted")
@limiter.limit("60 per minute")
@token_required
def list_restricted_users():
    users = _relationship_list(RestrictedUser, "user_id", "restricted_user")
    return jsonify({"users": users, "count": len(users)})


@social_bp.post("/users/<int:user_id>/restrict")
@limiter.limit("30 per minute")
@token_required
def restrict_user(user_id):
    if user_id == g.current_user.id:
        return jsonify({"message": "You cannot restrict yourself."}), 400
    target = db.session.get(User, user_id)
    if not target:
        return jsonify({"message": "User not found."}), 404
    try:
        db.session.add(RestrictedUser(user_id=g.current_user.id, restricted_user_id=user_id))
        db.session.commit()
    except IntegrityError:
        db.session.rollback()
    return jsonify({"message": "Account restricted.", "restricted": True})


@social_bp.delete("/users/<int:user_id>/restrict")
@limiter.limit("30 per minute")
@token_required
def unrestrict_user(user_id):
    RestrictedUser.query.filter_by(user_id=g.current_user.id, restricted_user_id=user_id).delete()
    db.session.commit()
    return jsonify({"message": "Account unrestricted.", "restricted": False})


# ─── Hide Content System ───


@social_bp.post("/hide")
@token_required
def hide_content():
    try:
        data = request.get_json(silent=True) or {}
        post_id = data.get("post_id")
        reel_id = data.get("reel_id")

        if not post_id and not reel_id:
            return jsonify({"message": "post_id or reel_id is required."}), 400

        existing = HiddenContent.query.filter_by(
            user_id=g.current_user.id,
            post_id=post_id,
            reel_id=reel_id
        ).first()

        if existing:
            return jsonify({"message": "Content is already marked as not interested.", "hidden": True}), 200

        hidden = HiddenContent(
            user_id=g.current_user.id,
            post_id=post_id,
            reel_id=reel_id
        )
        db.session.add(hidden)
        db.session.commit()

        return jsonify({"message": "Marked as not interested. We'll show you fewer posts like this.", "hidden": True}), 201
    except Exception:
        db.session.rollback()
        current_app.logger.exception("Failed to hide content.")
        return jsonify({"message": "Unable to hide content."}), 500


