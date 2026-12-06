from datetime import datetime

from flask import Blueprint, g, jsonify, request
from sqlalchemy import func, or_, and_

from extensions import db, socketio
from models.user import User
from models.post import Post
from models.reel import Reel
from utils.jwt_helper import token_required
# from routes.chat_routes import _room_name, _serialize_chat_user # Deprecated

# DEPRECATED: This blueprint is partially legacy.
# The 'send-share' logic has been migrated to the Node.js realtime-server (/api/chat/share).
# User search and social discovery routes currently remain here as part of the Social Graph.

share_bp = Blueprint("share", __name__)


@share_bp.get("/search-users")
@token_required
def search_users():
    query = (request.args.get("q") or "").strip()
    if not query:
        return jsonify({"users": []})

    from models.social import BlockedUser
    blocked_ids = db.session.query(BlockedUser.blocked_id.label("user_id")).filter(
        BlockedUser.blocker_id == g.current_user.id
    ).union(
        db.session.query(BlockedUser.blocker_id.label("user_id")).filter(
            BlockedUser.blocked_id == g.current_user.id
        )
    )

    users = (
        User.query.filter(
            ~User.id.in_(blocked_ids), User.id != g.current_user.id,
            or_(
                func.lower(User.username).like(f"%{query.lower()}%"),
                func.lower(func.coalesce(User.full_name, "")).like(f"%{query.lower()}%"),
            )
        )
        .order_by(User.verified.desc(), User.username.asc())
        .limit(10)
        .all()
    )
    return jsonify({"users": [user.to_dict(viewer_id=g.current_user.id, include_email=False) for user in users]})


@share_bp.get("/recent-chats")
@token_required
def recent_chats():
    try:
        rows = db.session.execute(db.text("""
            SELECT member.user_id, MAX(message.created_at) AS last_message_at
            FROM conversation_members AS member
            JOIN conversations AS conversation ON conversation.id = member.conversation_id
            JOIN messages AS message ON message.conversation_id = conversation.id
            WHERE member.conversation_id IN (
                SELECT own.conversation_id FROM conversation_members AS own WHERE own.user_id = :user_id
            ) AND member.user_id <> :user_id AND conversation.type = 'direct'
            GROUP BY member.user_id
            ORDER BY last_message_at DESC
            LIMIT 15
        """), {"user_id": g.current_user.id}).mappings().all()
    except Exception:
        db.session.rollback()
        return jsonify({"users": []})
    users_by_id = {user.id: user for user in User.query.filter(User.id.in_([row["user_id"] for row in rows])).all()} if rows else {}
    payload = []
    for row in rows:
        user = users_by_id.get(row["user_id"])
        if user:
            serialized = user.to_dict(viewer_id=g.current_user.id, include_email=False)
            serialized["has_conversation"] = True
            serialized["last_message_at"] = row["last_message_at"].isoformat() if row["last_message_at"] else None
            payload.append(serialized)
    return jsonify({"users": payload})


@share_bp.get("/following")
@token_required
def following_users():
    following = g.current_user.following.order_by(User.username.asc()).limit(20).all()
    return jsonify({"users": [user.to_dict(viewer_id=g.current_user.id, include_email=False) for user in following]})


@share_bp.get("/suggested-users")
@token_required
def suggested_users():
    from models.social import BlockedUser
    blocked_ids = db.session.query(BlockedUser.blocked_id.label("user_id")).filter(
        BlockedUser.blocker_id == g.current_user.id
    ).union(
        db.session.query(BlockedUser.blocker_id.label("user_id")).filter(
            BlockedUser.blocked_id == g.current_user.id
        )
    )

    # Users not followed by current user
    from models.associations import followers as followers_table
    following_ids = db.session.query(followers_table.c.followed_id).filter(followers_table.c.follower_id == g.current_user.id)
    suggested = (
        User.query.filter(User.id != g.current_user.id, ~User.id.in_(blocked_ids), ~User.id.in_(following_ids))
        .order_by(func.random())
        .limit(10)
        .all()
    )
    return jsonify({"users": [user.to_dict(viewer_id=g.current_user.id, include_email=False) for user in suggested]})


@share_bp.post("/send-share")
@token_required
def send_share():
    return jsonify({
        "message": "This endpoint is deprecated. Please use the Node.js realtime-server sharing endpoint.",
        "status": "moved_permanently"
    }), 410 # Gone / Moved
