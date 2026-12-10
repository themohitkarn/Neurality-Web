from collections import OrderedDict
from datetime import datetime
import json

from sqlalchemy import or_
from sqlalchemy.exc import IntegrityError
from flask import Blueprint, g, jsonify, request

from extensions import db, limiter
from models.story import Story, StorySeen, StoryReaction
from models.user import User
from utils.image_handler import delete_image, save_uploaded_image
from utils.video_handler import process_uploaded_story_video
from utils.jwt_helper import token_required
from sockets.story_socket import handle_story_created


story_bp = Blueprint("stories", __name__)


@story_bp.post("/create")
@limiter.limit("10 per minute")
@token_required
def create_story():
    image = request.files.get("image")
    media_type = request.form.get("media_type", "image")
    import bleach
    caption = bleach.clean(request.form.get("caption", ""))
    music = request.form.get("music") # Should be JSON string
    text_style = request.form.get("text_style") # Should be JSON string

    if not image or not image.filename:
        return jsonify({"message": "A story media file is required."}), 400

    try:
        if media_type == "video":
            image_path = process_uploaded_story_video(image, access_mode="authenticated")
        else:
            image_path = save_uploaded_image(image, category="stories", access_mode="authenticated")
    except ValueError as exc:
        return jsonify({"message": str(exc)}), 400


    post_id = request.form.get("post_id")
    reel_id = request.form.get("reel_id")
    is_muted = request.form.get("is_muted") == "true"

    try:
        story = Story(
            user_id=g.current_user.id,
            image_path=image_path,
            media_type=media_type,
            caption=caption,
            music=json.loads(music) if music else None,
            text_style=json.loads(text_style) if text_style else None,
            is_muted=is_muted,
            post_id=int(post_id) if post_id else None,
            reel_id=int(reel_id) if reel_id else None
        )
        db.session.add(story)
        db.session.commit()
        
        story_dict = story.to_dict(current_user_id=g.current_user.id)
        handle_story_created(story_dict)
    except Exception:
        db.session.rollback()
        delete_image(image_path)
        from flask import current_app
        current_app.logger.error("Story creation failed due to an internal error.")
        return jsonify({"message": "Unable to create story. Please try again."}), 500

    return jsonify({"message": "Story uploaded successfully.", "story": story.to_dict(current_user_id=g.current_user.id)}), 201


@story_bp.get("/feed")
@token_required
def get_stories():
    from models.social import MutedUser
    from models.associations import followers as followers_table
    from utils.pagination import cursor_page
    following_ids = db.session.query(followers_table.c.followed_id).filter(followers_table.c.follower_id == g.current_user.id)

    # Get active stories (not expired)
    query = Story.query.filter(Story.expires_at > datetime.utcnow())
    muted_ids = db.session.query(MutedUser.muted_user_id).filter_by(user_id=g.current_user.id)
    query = query.filter(~Story.user_id.in_(muted_ids))
    
    # Filter by following or public users
    query = query.join(User, Story.user_id == User.id).filter(
        or_(
            Story.user_id.in_(following_ids),
            Story.user_id == g.current_user.id,
            User.is_private.is_(False)
        )
    )

    try:
        active_stories, next_cursor, limit = cursor_page(query, Story, default_limit=100, max_limit=200)
    except ValueError as exc:
        return jsonify({"message": str(exc)}), 400

    grouped = OrderedDict()
    
    # Ensure current user is first if they have stories
    if any(s.user_id == g.current_user.id for s in active_stories):
        grouped[g.current_user.id] = {
            "user": g.current_user.to_dict(),
            "stories": [],
            "all_seen": True
        }

    for story in active_stories:
        author_id = story.author.id
        story_payload = story.to_dict(current_user_id=g.current_user.id)
        
        if author_id not in grouped:
            grouped[author_id] = {
                "user": story_payload["author"],
                "stories": [],
                "all_seen": True
            }
        
        grouped[author_id]["stories"].append(story_payload)
        if not story_payload["is_seen"]:
            grouped[author_id]["all_seen"] = False

    return jsonify({"stories": list(grouped.values()), "next_cursor": next_cursor, "has_next": next_cursor is not None, "limit": limit})


@story_bp.post("/<int:story_id>/seen")
@token_required
def mark_story_seen(story_id):
    story = db.session.get(Story, story_id)
    if not story:
        return jsonify({"message": "Story not found."}), 404

    existing = StorySeen.query.filter_by(story_id=story_id, user_id=g.current_user.id).first()
    if not existing:
        seen = StorySeen(story_id=story_id, user_id=g.current_user.id)
        db.session.add(seen)
        try:
            db.session.commit()
        except IntegrityError:
            db.session.rollback()

    return jsonify({"message": "Story marked as seen."})


@story_bp.post("/<int:story_id>/react")
@limiter.limit("30 per minute")
@token_required
def react_to_story(story_id):
    from routes.notification_routes import create_notification

    payload = request.get_json(silent=True) or {}
    emoji = payload.get("emoji")
    if not emoji or not isinstance(emoji, str):
        return jsonify({"message": "Emoji is required."}), 400
    emoji = emoji.strip()[:10]
    if not emoji:
        return jsonify({"message": "Emoji is required."}), 400

    story = db.session.get(Story, story_id)
    if not story:
        return jsonify({"message": "Story not found."}), 404

    existing = StoryReaction.query.filter_by(story_id=story_id, user_id=g.current_user.id).first()
    if existing:
        if existing.emoji != emoji:
            existing.emoji = emoji
            db.session.commit()
        return jsonify({"message": "Reaction saved.", "reaction": existing.to_dict()})

    reaction = StoryReaction(story_id=story_id, user_id=g.current_user.id, emoji=emoji)
    db.session.add(reaction)
    create_notification(
        user_id=story.user_id,
        actor_id=g.current_user.id,
        type_="story_reaction",
        target_type="story",
        target_id=story.id,
        body=emoji,
    )

    try:
        db.session.commit()
    except IntegrityError:
        db.session.rollback()
        existing = StoryReaction.query.filter_by(story_id=story_id, user_id=g.current_user.id).first()
        if existing:
            if existing.emoji != emoji:
                existing.emoji = emoji
                db.session.commit()
            return jsonify({"message": "Reaction saved.", "reaction": existing.to_dict()})
        return jsonify({"message": "Reaction saved."})

    return jsonify({"message": "Reaction added.", "reaction": reaction.to_dict()})


@story_bp.delete("/<int:story_id>")
@token_required
def delete_story(story_id):
    story = Story.query.get_or_404(story_id)
    if story.user_id != g.current_user.id:
        return jsonify({"message": "Unauthorized"}), 403
        
    delete_image(story.image_path)
    db.session.delete(story)
    db.session.commit()
    
    return jsonify({"message": "Story deleted."})


@story_bp.get("/<int:story_id>/viewers")
@token_required
def get_story_viewers(story_id):
    story = db.session.get(Story, story_id)
    if not story:
        return jsonify({"message": "Story not found."}), 404

    if story.user_id != g.current_user.id:
        return jsonify({"message": "Only the story author can view story analytics."}), 403

    from sqlalchemy.orm import joinedload
    from utils.pagination import cursor_page
    try:
        viewers_list, next_cursor, limit = cursor_page(
            StorySeen.query.options(joinedload(StorySeen.user)).filter_by(story_id=story_id),
            StorySeen, default_limit=50, max_limit=100,
        )
    except ValueError as exc:
        return jsonify({"message": str(exc)}), 400

    reactions_map = {r.user_id: r.emoji for r in story.reactions.order_by(StoryReaction.created_at.desc()).limit(100).all()}

    viewers_data = []
    from models.user import User
    for v in viewers_list:
        user = v.user
        if user:
            viewers_data.append({
                "id": user.id,
                "username": user.username,
                "profile_pic": user.to_dict().get("profile_pic"),
                "viewed_at": v.created_at.isoformat() if v.created_at else None,
                "reaction": reactions_map.get(user.id)
            })

    return jsonify({
        "story_id": story_id,
        "views_count": len(viewers_data),
        "viewers": viewers_data
        ,"next_cursor": next_cursor,
        "has_next": next_cursor is not None,
        "limit": limit,
    })
