from flask import Blueprint, g, jsonify, request

from extensions import db, limiter
from models.comment import Comment
from models.post import Post
from models.reel import Reel
from utils.jwt_helper import get_current_user_optional, token_required


comment_bp = Blueprint("comments", __name__)


@comment_bp.post("/add")
@limiter.limit("30 per minute")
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
        reel = db.session.get(Reel, reel_id)
        if not reel:
            return jsonify({"message": "Reel not found."}), 404
        if not reel.comments_enabled:
            return jsonify({"message": "Comments are disabled for this post."}), 403
        comment = Comment(reel_id=reel.id, user_id=g.current_user.id, content=content)
        target_user_id = reel.user_id
        target_type = "reel"
        target_id = reel.id

    from models.social import RestrictedUser
    restricted = RestrictedUser.query.filter_by(user_id=target_user_id, restricted_user_id=g.current_user.id).first() is not None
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
    return jsonify({"message": "Comment added.", "comment": comment.to_dict(g.current_user.id), "hidden_from_others": restricted}), 201


@comment_bp.get("/post/<int:post_id>")
@comment_bp.get("/posts/<int:post_id>/comments")
def get_post_comments(post_id):
    from sqlalchemy.orm import joinedload
    post = db.session.get(Post, post_id)
    viewer = get_current_user_optional()
    if not post or not post.author.can_view_profile(viewer.id if viewer else None):
        return jsonify({"message": "Post not found."}), 404
    from utils.pagination import cursor_page
    from models.social import RestrictedUser
    restricted_ids = db.session.query(RestrictedUser.restricted_user_id).filter(RestrictedUser.user_id == post.user_id)
    comments_query = Comment.query.options(joinedload(Comment.author)).filter_by(post_id=post_id)
    if viewer is None:
        comments_query = comments_query.filter(~Comment.user_id.in_(restricted_ids))
    elif viewer.id != post.user_id:
        comments_query = comments_query.filter((Comment.user_id == viewer.id) | (~Comment.user_id.in_(restricted_ids)))
    try:
        comments, next_cursor, limit = cursor_page(
            comments_query,
            Comment, direction="asc", default_limit=30, max_limit=100,
        )
    except ValueError as exc:
        return jsonify({"message": str(exc)}), 400
    return jsonify({"comments": [c.to_dict(viewer.id if viewer else None) for c in comments], "next_cursor": next_cursor, "has_next": next_cursor is not None, "limit": limit})


@comment_bp.get("/reel/<int:reel_id>")
@comment_bp.get("/reels/<int:reel_id>/comments")
def get_reel_comments(reel_id):
    from sqlalchemy.orm import joinedload
    reel = db.session.get(Reel, reel_id)
    viewer = get_current_user_optional()
    if not reel or not reel.author.can_view_profile(viewer.id if viewer else None):
        return jsonify({"message": "Reel not found."}), 404
    from utils.pagination import cursor_page
    from models.social import RestrictedUser
    restricted_ids = db.session.query(RestrictedUser.restricted_user_id).filter(RestrictedUser.user_id == reel.user_id)
    comments_query = Comment.query.options(joinedload(Comment.author)).filter_by(reel_id=reel_id)
    if viewer is None:
        comments_query = comments_query.filter(~Comment.user_id.in_(restricted_ids))
    elif viewer.id != reel.user_id:
        comments_query = comments_query.filter((Comment.user_id == viewer.id) | (~Comment.user_id.in_(restricted_ids)))
    try:
        comments, next_cursor, limit = cursor_page(
            comments_query,
            Comment, direction="asc", default_limit=30, max_limit=100,
        )
    except ValueError as exc:
        return jsonify({"message": str(exc)}), 400
    return jsonify({"comments": [c.to_dict(viewer.id if viewer else None) for c in comments], "next_cursor": next_cursor, "has_next": next_cursor is not None, "limit": limit})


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
