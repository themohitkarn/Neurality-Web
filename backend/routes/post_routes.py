from sqlalchemy import or_
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import joinedload
from sqlalchemy.orm.exc import StaleDataError

from flask import Blueprint, current_app, g, jsonify, request

from extensions import db, limiter
from ml.recommender import recommend_posts_for_user
from models.post import Post
from models.user import User
from models.social import PostImage, BlockedUser, HiddenContent, MutedUser
from utils.image_handler import delete_image, save_uploaded_image
from utils.media_storage import MediaStorageError
from utils.jwt_helper import token_required


post_bp = Blueprint("posts", __name__)


@post_bp.get("/public/<int:post_id>")
def get_public_post(post_id):
    post = Post.query.options(joinedload(Post.author)).filter_by(id=post_id).first()
    if not post or post.author.is_private:
        return jsonify({"message": "Post not found."}), 404
    return jsonify({"post": post.to_dict(current_user_id=None, include_comments=False)})


@post_bp.post("/create")
@limiter.limit("5 per minute")
@token_required
def create_post():
    import bleach
    caption = bleach.clean((request.form.get("caption") or "").strip())
    media_type = request.form.get("media_type", "image")
    is_muted = request.form.get("is_muted") == "true"
    location = request.form.get("location", "")
    width = request.form.get("width")
    height = request.form.get("height")
    aspect_ratio = request.form.get("aspect_ratio")
    orientation = request.form.get("orientation")

    # Support both single 'image' and multiple 'images' fields
    images = request.files.getlist("images")
    single = request.files.get("image")
    if single and single.filename:
        images = [single] + [f for f in images if f.filename]
    else:
        images = [f for f in images if f.filename]

    if not images:
        return jsonify({"message": "At least one media file is required."}), 400

    # Save the first image as the primary (backwards compatible)
    access_mode = "authenticated" if g.current_user.is_private else "upload"
    saved_paths = []
    try:
        for img_file in images:
            path = save_uploaded_image(img_file, category="posts", access_mode=access_mode)
            saved_paths.append(path)
    except ValueError as exc:
        for p in saved_paths:
            delete_image(p)
        return jsonify({"message": str(exc)}), 400
    except MediaStorageError:
        for p in saved_paths:
            delete_image(p)
        raise

    # Save audio if present
    audio_path = None
    audio_file = request.files.get("audio")
    if audio_file and audio_file.filename:
        try:
            audio_path = save_uploaded_image(audio_file, category="posts", access_mode=access_mode)
        except ValueError:
            current_app.logger.warning("Post audio upload rejected due to invalid media.")
            for p in saved_paths:
                delete_image(p)
            return jsonify({"message": "Invalid or unsupported audio file."}), 400
        except MediaStorageError:
            for p in saved_paths:
                delete_image(p)
            raise

    try:
        post = Post(
            user_id=g.current_user.id,
            image_path=saved_paths[0],
            audio_path=audio_path,
            media_type=media_type,
            width=int(width) if width else None,
            height=int(height) if height else None,
            aspect_ratio=aspect_ratio,
            orientation=orientation,
            is_muted=is_muted,
            caption=caption or None,
        )
        db.session.add(post)
        db.session.flush()  # Get post.id before adding carousel images

        # If multiple images, create carousel entries
        if len(saved_paths) > 1:
            for idx, path in enumerate(saved_paths):
                carousel_img = PostImage(
                    post_id=post.id,
                    image_path=path,
                    media_type="image",
                    position=idx,
                )
                db.session.add(carousel_img)

        db.session.commit()
    except Exception:
        db.session.rollback()
        for p in saved_paths:
            delete_image(p)
        from flask import current_app
        current_app.logger.error("Post creation failed due to an internal error.")
        return jsonify({"message": "Unable to create post. Please try again."}), 500

    return jsonify({"message": "Post created successfully.", "post": post.to_dict(g.current_user.id)}), 201


@post_bp.get("/feed")
@token_required
def get_feed():
    from utils.redis_service import RedisService
    cursor = request.args.get("cursor")
    from utils.pagination import cursor_page

    # Cache only the first cursor page.
    cache_key = f"neurality:feed:{g.current_user.id}:first"
    if not cursor:
        cached_feed = RedisService.get(cache_key)
        if cached_feed:
            return jsonify(cached_feed)

    from models.associations import followers as followers_table
    following_ids = db.session.query(followers_table.c.followed_id).filter(followers_table.c.follower_id == g.current_user.id)

    # Filter out blocked/blocking users and hidden posts
    blocked_ids = db.session.query(BlockedUser.blocked_id).filter_by(blocker_id=g.current_user.id)
    blocker_ids = db.session.query(BlockedUser.blocker_id).filter_by(blocked_id=g.current_user.id)
    muted_ids = db.session.query(MutedUser.muted_user_id).filter_by(user_id=g.current_user.id)

    hidden_post_ids = db.session.query(HiddenContent.post_id).filter_by(user_id=g.current_user.id).filter(HiddenContent.post_id.isnot(None))

    query = Post.query
    query = query.filter(~Post.user_id.in_(blocked_ids)).filter(~Post.user_id.in_(blocker_ids)).filter(~Post.user_id.in_(muted_ids))
    query = query.filter(~Post.id.in_(hidden_post_ids))

    query_filtered = query.filter(or_(Post.user_id == g.current_user.id, Post.user_id.in_(following_ids)))
    if db.session.query(query_filtered.exists()).scalar():
        query = query_filtered
    else:
        query = query.join(User, Post.user_id == User.id).filter(
            or_(User.is_private.is_(False), User.id == g.current_user.id, User.id.in_(following_ids))
        )

    from sqlalchemy.orm import joinedload
    query = query.options(joinedload(Post.author))

    try:
        items, next_cursor, per_page = cursor_page(query, Post, default_limit=10, max_limit=50)
    except ValueError as exc:
        return jsonify({"message": str(exc)}), 400
    from models.post import serialize_posts
    response_data = {
        "posts": serialize_posts(items, current_user_id=g.current_user.id, include_comments=False),
        "per_page": per_page,
        "has_next": next_cursor is not None,
        "next_cursor": next_cursor
    }

    # Cache page 1 feed in Redis for 60 seconds
    if not cursor:
        RedisService.set(cache_key, response_data, ttl=60)

    return jsonify(response_data)


@post_bp.post("/like/<int:post_id>")
@limiter.limit("60 per minute")
@token_required
def toggle_like(post_id):
    from routes.notification_routes import create_notification
    from utils.redis_service import RedisService

    # Redis-based Anti-Spam burst detection (limit: max 10 likes in 10 seconds)
    like_burst_count = RedisService.increment_spam_counter(g.current_user.id, "post_like", window_seconds=10)
    if like_burst_count > 10:
        return jsonify({"message": "Suspicious rapid like activity detected. Slow down!"}), 429

    post = db.session.get(Post, post_id)
    if not post:
        return jsonify({"message": "Post not found."}), 404

    existing_like = g.current_user.liked_posts.filter(Post.id == post.id).first()
    if existing_like:
        g.current_user.liked_posts.remove(post)
        liked = False
        message = "Post unliked."
    else:
        g.current_user.liked_posts.append(post)
        liked = True
        message = "Post liked."
        create_notification(
            user_id=post.user_id,
            actor_id=g.current_user.id,
            type_="like",
            target_type="post",
            target_id=post.id,
        )

    try:
        db.session.commit()
    except (IntegrityError, StaleDataError):
        db.session.rollback()
        liked = g.current_user.liked_posts.filter(Post.id == post.id).count() > 0
        message = "Post liked." if liked else "Post unliked."

    return jsonify(
        {
            "message": message,
            "liked": liked,
            "likes_count": post.liked_by.count(),
        }
    )


@post_bp.post("/repost/<int:post_id>")
@token_required
def toggle_repost_post(post_id):
    from routes.notification_routes import create_notification

    post = db.session.get(Post, post_id)
    if not post:
        return jsonify({"message": "Post not found."}), 404

    existing_repost = g.current_user.reposted_posts.filter(Post.id == post.id).first()
    if existing_repost:
        g.current_user.reposted_posts.remove(post)
        reposted = False
        message = "Post removed from reposts."
    else:
        g.current_user.reposted_posts.append(post)
        reposted = True
        message = "Post reposted."
        create_notification(
            user_id=post.user_id,
            actor_id=g.current_user.id,
            type_="repost",
            target_type="post",
            target_id=post.id,
        )

    try:
        db.session.commit()
    except (IntegrityError, StaleDataError):
        db.session.rollback()
        reposted = g.current_user.reposted_posts.filter(Post.id == post.id).count() > 0
        message = "Post reposted." if reposted else "Post removed from reposts."

    return jsonify(
        {
            "message": message,
            "reposted": reposted,
            "reposts_count": post.reposted_by.count(),
        }
    )


@post_bp.get("/recommended")
@token_required
def get_recommended_posts():
    limit = min(max(int(request.args.get("limit", 6)), 1), 12)
    excluded_ids = {
        uid for (uid,) in db.session.query(MutedUser.muted_user_id).filter_by(user_id=g.current_user.id).all()
    } | {
        uid for (uid,) in db.session.query(BlockedUser.blocked_id).filter_by(blocker_id=g.current_user.id).all()
    } | {
        uid for (uid,) in db.session.query(BlockedUser.blocker_id).filter_by(blocked_id=g.current_user.id).all()
    }
    recommended_posts = recommend_posts_for_user(g.current_user, limit=limit * 3)
    filtered = [post for post in recommended_posts if post.user_id not in excluded_ids][:limit]
    return jsonify({"posts": [post.to_dict(current_user_id=g.current_user.id) for post in filtered]})


@post_bp.delete("/<int:post_id>")
@token_required
def delete_post(post_id):
    post = db.session.get(Post, post_id)
    if not post:
        return jsonify({"message": "Post not found."}), 404

    if post.user_id != g.current_user.id:
        return jsonify({"message": "You are not authorized to delete this post."}), 403

    try:
        # Delete media from storage/cloudinary
        if post.image_path:
            delete_image(post.image_path)
        if post.audio_path:
            delete_image(post.audio_path)
            
        # Also clean up carousel images
        for img in post.carousel_images:
            if img.image_path:
                delete_image(img.image_path)
                
        db.session.delete(post)
        db.session.commit()
        return jsonify({"message": "Post deleted successfully."}), 200
    except Exception:
        db.session.rollback()
        current_app.logger.exception("Post deletion failed.")
        return jsonify({"message": "Unable to delete post."}), 500


@post_bp.post("/save/<int:post_id>")
@token_required
def toggle_save_post(post_id):
    from models.social import SavedPost
    post = db.session.get(Post, post_id)
    if not post:
        return jsonify({"message": "Post not found."}), 404

    existing = SavedPost.query.filter_by(user_id=g.current_user.id, post_id=post_id).first()
    if existing:
        SavedPost.query.filter_by(user_id=g.current_user.id, post_id=post_id).delete()
        try:
            db.session.commit()
        except (IntegrityError, StaleDataError):
            db.session.rollback()
        return jsonify({"message": "Post unsaved.", "saved": False})
    else:
        saved = SavedPost(user_id=g.current_user.id, post_id=post_id)
        db.session.add(saved)
        try:
            db.session.commit()
            return jsonify({"message": "Post saved.", "saved": True})
        except (IntegrityError, StaleDataError):
            db.session.rollback()
            is_saved = SavedPost.query.filter_by(user_id=g.current_user.id, post_id=post_id).first() is not None
            return jsonify({"message": "Post saved." if is_saved else "Post unsaved.", "saved": is_saved})

