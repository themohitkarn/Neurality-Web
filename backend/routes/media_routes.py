from datetime import datetime
from pathlib import Path
from urllib.parse import unquote, urlsplit

from flask import Blueprint, Response, abort, current_app, request, send_file
from itsdangerous import BadSignature, SignatureExpired, URLSafeTimedSerializer
from sqlalchemy import and_, or_
from werkzeug.utils import safe_join

from extensions import db
from models.media_asset import MediaAsset
from models.post import Post
from models.reel import Reel
from models.social import BlockedUser, CloseFriend, PostImage, StoryHighlight
from models.story import Story
from models.user import User
from utils.media_storage import (
    MediaStorageError,
    generate_authenticated_signed_url,
    parse_cld_auth_ref,
)

media_bp = Blueprint("media", __name__)


def _signer():
    return URLSafeTimedSerializer(current_app.config["SECRET_KEY"], salt="neurality-media-url-v1")


def _blocked(owner_id, viewer_id):
    if not viewer_id or owner_id == viewer_id:
        return False
    return (
        BlockedUser.query.filter(
            or_(
                and_(BlockedUser.blocker_id == owner_id, BlockedUser.blocked_id == viewer_id),
                and_(BlockedUser.blocker_id == viewer_id, BlockedUser.blocked_id == owner_id),
            )
        ).first()
        is not None
    )


def _profile_visible(owner, viewer_id):
    return not _blocked(owner.id, viewer_id) and owner.can_view_profile(viewer_id)


def _asset_owner(media_key):
    user = User.query.filter_by(profile_pic=media_key).first()
    if user:
        return user, "avatar", None

    post = Post.query.filter(or_(Post.image_path == media_key, Post.audio_path == media_key)).first()
    if post:
        return post.author, "post", post

    image = PostImage.query.filter_by(image_path=media_key).first()
    if image:
        return image.post.author, "post", image.post

    story = Story.query.filter_by(image_path=media_key).first()
    if story:
        return story.author, "story", story

    highlight = StoryHighlight.query.filter_by(cover_image=media_key).first()
    if highlight:
        return highlight.user, "highlight", highlight

    video_key = media_key.removeprefix("videos/")
    reel = Reel.query.filter(
        or_(
            Reel.video_path == media_key,
            Reel.thumbnail_path == media_key,
            Reel.video_path == video_key,
            Reel.thumbnail_path == video_key,
        )
    ).first()
    if reel:
        return reel.author, "reel", reel

    asset = MediaAsset.query.filter_by(media_key=media_key).first()
    if asset:
        return asset.owner, "dm" if asset.conversation_id else "upload", asset

    return None, None, None


def _is_private_cache(owner, kind):
    return (
        kind == "dm"
        or kind == "upload"
        or owner.is_private
        or (kind == "story" and (owner.story_privacy or "everyone") != "everyone")
        or kind == "story"
    )


def _apply_media_headers(response, owner, kind):
    response.headers["X-Content-Type-Options"] = "nosniff"
    if _is_private_cache(owner, kind):
        response.headers["Cache-Control"] = "private, no-store, max-age=0"
    else:
        response.headers["Cache-Control"] = "public, max-age=300, s-maxage=300, stale-while-revalidate=60"
    return response


def _stream_remote_url(signed_url, owner, kind):
    import requests

    try:
        upstream = requests.get(signed_url, stream=True, timeout=(3, 20), allow_redirects=False)
    except requests.RequestException:
        abort(502)
    if upstream.status_code != 200:
        upstream.close()
        abort(404)
    response = Response(
        upstream.iter_content(64 * 1024),
        content_type=upstream.headers.get("Content-Type", "application/octet-stream"),
    )
    response.call_on_close(upstream.close)
    return _apply_media_headers(response, owner, kind)


def _allowed(owner, kind, resource, viewer_id, viewer_ids=None):
    if not owner or _blocked(owner.id, viewer_id):
        return False
    if kind in {"avatar", "post", "highlight", "reel"}:
        return _profile_visible(owner, viewer_id)
    if kind == "upload":
        return viewer_id == owner.id
    if kind == "dm":
        if not viewer_ids or viewer_id not in viewer_ids:
            return False
        membership = db.session.execute(
            db.text("SELECT 1 FROM conversation_members WHERE conversation_id = :cid AND user_id = :uid LIMIT 1"),
            {"cid": resource.conversation_id, "uid": viewer_id},
        ).first()
        return membership is not None
    if kind == "story":
        if resource.expires_at <= datetime.utcnow():
            return False
        privacy = owner.story_privacy or "everyone"
        if viewer_id == owner.id:
            return True
        if privacy == "everyone":
            return not owner.is_private
        if privacy == "followers":
            return owner.is_followed_by(viewer_id)
        if privacy == "close_friends" and viewer_id:
            return CloseFriend.query.filter_by(user_id=owner.id, friend_id=viewer_id).first() is not None
    return False


def _resolve_file(media_key):
    if not media_key or ".." in Path(unquote(media_key)).parts or media_key.startswith(("/", "\\")):
        return None
    if media_key.startswith("videos/"):
        root = Path(current_app.config["VIDEO_FOLDER"]).resolve()
        relative = media_key[len("videos/") :]
    else:
        root = Path(current_app.config["UPLOAD_FOLDER"]).resolve()
        relative = media_key
    joined = safe_join(str(root), relative)
    if not joined:
        return None
    path = Path(joined).resolve()
    try:
        path.relative_to(root)
    except ValueError:
        return None
    return path if path.is_file() else None


@media_bp.get("/remote")
def serve_remote_media():
    remote_url = request.args.get("url", "")
    parsed = urlsplit(remote_url)
    token = request.args.get("token", "")
    try:
        payload = _signer().loads(token, max_age=current_app.config.get("MEDIA_URL_MAX_AGE_SECONDS", 300))
    except (BadSignature, SignatureExpired):
        abort(403)
    if parsed.scheme != "https" or parsed.hostname != "res.cloudinary.com" or payload.get("key") != remote_url:
        abort(403)

    owner, kind, resource = _asset_owner(remote_url)
    if not _allowed(owner, kind, resource, payload.get("viewer_id"), payload.get("viewer_ids")):
        abort(403)

    target_url = remote_url
    if "/authenticated/" in parsed.path:
        try:
            target_url = generate_authenticated_signed_url(remote_url)
        except MediaStorageError:
            abort(503)

    return _stream_remote_url(target_url, owner, kind)


@media_bp.get("/<path:media_key>")
def serve_media(media_key):
    token = request.args.get("token", "")
    viewer_id = None
    viewer_ids = None
    if token:
        try:
            payload = _signer().loads(
                token,
                max_age=current_app.config.get("MEDIA_URL_MAX_AGE_SECONDS", 300),
            )
        except (BadSignature, SignatureExpired):
            abort(403)
        if payload.get("key") != media_key:
            abort(403)
        viewer_id = payload.get("viewer_id")
        viewer_ids = payload.get("viewer_ids")

    owner, kind, resource = _asset_owner(media_key)
    if not _allowed(owner, kind, resource, viewer_id, viewer_ids):
        abort(403)

    if parse_cld_auth_ref(media_key):
        try:
            signed_url = generate_authenticated_signed_url(media_key)
        except MediaStorageError:
            abort(503)
        return _stream_remote_url(signed_url, owner, kind)

    file_path = _resolve_file(media_key)
    if not file_path:
        abort(404)

    response = send_file(file_path, conditional=True, etag=True, max_age=300)
    return _apply_media_headers(response, owner, kind)
