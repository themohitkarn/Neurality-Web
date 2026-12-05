from flask import Blueprint, g, jsonify, request

from extensions import db
from models.comment import Comment
from models.post import Post
from utils.jwt_helper import token_required


comment_bp = Blueprint("comments", __name__)


@comment_bp.post("/add")
@token_required
def add_comment():
    import bleach
    payload = request.get_json(silent=True) or {}
    post_id = payload.get("post_id")
    reel_id = payload.get("reel_id")
    content = bleach.clean((payload.get("content") or "").strip())

    if not (post_id or reel_id) or not content:
        return jsonify({"message": "Target post_id or reel_id and content are required."}), 400

    if len(content) > 280:
        return jsonify({"message": "Comments must be 280 characters or fewer."}), 400

    target_user_id = None
    target_type = "post"
    target_id = None

    if post_id:
        post = db.session.get(Post, post_id)
        if not post:
            return jsonify({"message": "Post not found."}), 404
        comment = Comment(post_id=post.id, user_id=g.current_user.id, content=content)
        target_user_id = post.user_id
        target_type = "post"
        target_id = post.id
    elif reel_id:
        from models.reel import Reel
        reel = db.session.get(Reel, reel_id)
        if not reel:
            return jsonify({"message": "Reel not found."}), 404
        comment = Comment(reel_id=reel.id, user_id=g.current_user.id, content=content)
        target_user_id = reel.user_id
        target_type = "reel"
        target_id = reel.id

    db.session.add(comment)

    from routes.notification_routes import create_notification
    create_notification(
        user_id=target_user_id,
        actor_id=g.current_user.id,
        type_="comment",
        target_type=target_type,
        target_id=target_id,
        body=content[:100],
    )

    db.session.commit()
    return jsonify({"message": "Comment added.", "comment": comment.to_dict(g.current_user.id)}), 201


@comment_bp.get("/post/<int:post_id>")
@comment_bp.get("/posts/<int:post_id>/comments")
def get_post_comments(post_id):
    from sqlalchemy.orm import joinedload
    comments = (
        Comment.query.options(joinedload(Comment.author))
        .filter_by(post_id=post_id)
        .order_by(Comment.created_at.asc())
        .all()
    )
    current_user_id = getattr(g, "current_user", None).id if hasattr(g, "current_user") and g.current_user else None
    return jsonify({"comments": [c.to_dict(current_user_id) for c in comments]})


@comment_bp.get("/reel/<int:reel_id>")
@comment_bp.get("/reels/<int:reel_id>/comments")
def get_reel_comments(reel_id):
    from sqlalchemy.orm import joinedload
    comments = (
        Comment.query.options(joinedload(Comment.author))
        .filter_by(reel_id=reel_id)
        .order_by(Comment.created_at.asc())
        .all()
    )
    current_user_id = getattr(g, "current_user", None).id if hasattr(g, "current_user") and g.current_user else None
    return jsonify({"comments": [c.to_dict(current_user_id) for c in comments]})


@comment_bp.delete("/<int:comment_id>")
@token_required
def delete_comment(comment_id):
    comment = db.session.get(Comment, comment_id)
    if not comment:
        return jsonify({"message": "Comment not found."}), 404

    if comment.user_id != g.current_user.id:
        return jsonify({"message": "You can only delete your own comments."}), 403

    db.session.delete(comment)
    db.session.commit()
    return jsonify({"message": "Comment deleted successfully."})
