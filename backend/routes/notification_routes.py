from flask import Blueprint, g, jsonify, request

from extensions import db
from models.social import MutedUser, Notification
from utils.jwt_helper import internal_api_required, token_required


notification_bp = Blueprint("notifications", __name__)
notification_bp.strict_slashes = False


def create_notification(user_id, actor_id, type_, target_type=None, target_id=None, body=None):
    """Helper to create and store a notification. Skips if actor == recipient."""
    if user_id == actor_id:
        return None

    notification = Notification(
        user_id=user_id,
        actor_id=actor_id,
        type=type_,
        target_type=target_type,
        target_id=target_id,
        body=body,
    )
    db.session.add(notification)
    return notification


@notification_bp.get("/")
@token_required
def get_notifications():
    page = max(int(request.args.get("page", 1)), 1)
    per_page = min(max(int(request.args.get("per_page", 20)), 1), 50)

    muted_ids = db.session.query(MutedUser.muted_user_id).filter_by(user_id=g.current_user.id)
    visible_query = Notification.query.filter_by(user_id=g.current_user.id).filter(
        (Notification.actor_id.is_(None)) | (~Notification.actor_id.in_(muted_ids))
    )
    unread_count = visible_query.filter(Notification.is_read.is_(False)).count()

    from sqlalchemy.orm import joinedload
    pagination = (
        visible_query
        .options(joinedload(Notification.actor))
        .order_by(Notification.created_at.desc())
        .paginate(page=page, per_page=per_page, error_out=False)
    )

    return jsonify({
        "notifications": [n.to_dict() for n in pagination.items],
        "unread_count": unread_count,
        "page": page,
        "has_next": pagination.has_next,
    })


@notification_bp.post("/read")
@token_required
def mark_as_read():
    """Mark specific notifications or all as read."""
    data = request.get_json(silent=True) or {}
    notification_ids = data.get("ids")

    query = Notification.query.filter_by(user_id=g.current_user.id, is_read=False)

    if notification_ids:
        query = query.filter(Notification.id.in_(notification_ids))

    count = query.update({"is_read": True}, synchronize_session=False)
    db.session.commit()

    return jsonify({"message": f"Marked {count} notifications as read.", "count": count})


@notification_bp.get("/unread-count")
@token_required
def unread_count():
    muted_ids = db.session.query(MutedUser.muted_user_id).filter_by(user_id=g.current_user.id)
    count = Notification.query.filter_by(user_id=g.current_user.id, is_read=False).filter(
        (Notification.actor_id.is_(None)) | (~Notification.actor_id.in_(muted_ids))
    ).count()
    return jsonify({"unread_count": count})

@notification_bp.post("/internal/send-push")
@internal_api_required
def internal_send_push():
    data = request.get_json(silent=True) or {}
    user_id = data.get("user_id")
    title = data.get("title")
    body = data.get("body")
    type_ = data.get("type")

    if not user_id:
        return jsonify({"success": False, "message": "user_id is required."}), 400
    
    from models import User
    from utils.notifications import send_push_notification
    
    user = db.session.get(User, user_id)
    if user and user.fcm_token:
        send_push_notification(
            user.fcm_token, 
            title, 
            body, 
            data={"type": type_}
        )
        return jsonify({"success": True})
        
    return jsonify({"success": False, "reason": "User not found or no token"}), 404
