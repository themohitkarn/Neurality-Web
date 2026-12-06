from flask import Blueprint, g, jsonify, request
from extensions import db
from models import MessageRequest, User
from utils.jwt_helper import token_required
from datetime import datetime

chat_request_bp = Blueprint("chat_requests", __name__)

@chat_request_bp.get("/requests")
@token_required
def get_message_requests():
    from utils.pagination import cursor_page
    try:
        incoming, incoming_cursor, limit = cursor_page(
            MessageRequest.query.filter_by(receiver_id=g.current_user.id, status="pending"), MessageRequest,
            default_limit=30, max_limit=100, cursor_param="incoming_cursor",
        )
        outgoing, outgoing_cursor, _ = cursor_page(
            MessageRequest.query.filter_by(sender_id=g.current_user.id, status="pending"), MessageRequest,
            default_limit=30, max_limit=100, cursor_param="outgoing_cursor",
        )
    except ValueError as exc:
        return jsonify({"message": str(exc)}), 400
    
    return jsonify({
        "incoming": [r.to_dict(current_user_id=g.current_user.id) for r in incoming],
        "outgoing": [r.to_dict(current_user_id=g.current_user.id) for r in outgoing],
        "incoming_next_cursor": incoming_cursor,
        "outgoing_next_cursor": outgoing_cursor,
        "has_more_incoming": incoming_cursor is not None,
        "has_more_outgoing": outgoing_cursor is not None,
        "limit": limit,
    })

@chat_request_bp.post("/request")
@token_required
def create_request():
    data = request.get_json(silent=True) or {}
    receiver_id = data.get("receiver_id")
    
    if not receiver_id:
        return jsonify({"message": "receiver_id is required"}), 400
        
    if receiver_id == g.current_user.id:
        return jsonify({"message": "Cannot request yourself"}), 400

    existing = MessageRequest.query.filter_by(
        sender_id=g.current_user.id, 
        receiver_id=receiver_id
    ).first()
    
    if existing:
        return jsonify({"message": "Request already exists", "request": existing.to_dict()}), 200

    new_request = MessageRequest(
        sender_id=g.current_user.id,
        receiver_id=receiver_id,
        status="pending"
    )
    db.session.add(new_request)
    db.session.commit()
    
    return jsonify({"message": "Request sent", "request": new_request.to_dict()}), 201

@chat_request_bp.post("/accept")
@token_required
def accept_request():
    data = request.get_json(silent=True) or {}
    request_id = data.get("request_id")
    
    req = db.session.get(MessageRequest, request_id)
    if not req or req.receiver_id != g.current_user.id:
        return jsonify({"message": "Request not found"}), 404
        
    req.status = "accepted"
    req.responded_at = datetime.utcnow()
    db.session.commit()
    
    return jsonify({"message": "Request accepted", "request": req.to_dict()})

@chat_request_bp.post("/reject")
@token_required
def reject_request():
    data = request.get_json(silent=True) or {}
    request_id = data.get("request_id")
    
    req = db.session.get(MessageRequest, request_id)
    if not req or req.receiver_id != g.current_user.id:
        return jsonify({"message": "Request not found"}), 404
        
    req.status = "rejected"
    req.responded_at = datetime.utcnow()
    db.session.commit()
    
    return jsonify({"message": "Request rejected", "request": req.to_dict()})
@chat_request_bp.post("/upload")
@token_required
def upload_chat_media():
    if "file" not in request.files:
        return jsonify({"message": "No file part"}), 400
    file = request.files["file"]
    conversation_id = (request.form.get("conversation_id") or "").strip()
    if not conversation_id:
        return jsonify({"message": "A conversation is required for chat media."}), 400

    from extensions import db
    membership = db.session.execute(
        db.text("SELECT 1 FROM conversation_members WHERE conversation_id = :cid AND user_id = :uid LIMIT 1"),
        {"cid": conversation_id, "uid": g.current_user.id},
    ).first()
    if not membership:
        return jsonify({"message": "Conversation not found."}), 404

    from utils.image_handler import save_image, build_media_url
    try:
        # Save with 'posts' category which is already set up in image_handler
        path = save_image(file, category="posts")
        from models.media_asset import MediaAsset
        db.session.add(MediaAsset(media_key=path, owner_id=g.current_user.id, conversation_id=conversation_id))
        db.session.commit()
        url = build_media_url(path)
        return jsonify({"url": url, "path": path}), 201
    except ValueError as exc:
        db.session.rollback()
        return jsonify({"message": str(exc)}), 400
    except Exception:
        db.session.rollback()
        from flask import current_app
        current_app.logger.error("Chat media upload failed.")
        return jsonify({"message": "Unable to upload media."}), 500
