"""
Dry-run safe migration script to move legacy local media files to Cloudinary.

Usage:
    python scripts/migrate_local_media_to_cloudinary.py           # dry-run only
    python scripts/migrate_local_media_to_cloudinary.py --execute # upload & update DB
"""

import argparse
import os
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from sqlalchemy import inspect as sa_inspect, text

from app import create_app
from extensions import db
from models.media_asset import MediaAsset
from models.post import Post
from models.reel import Reel
from models.social import PostImage, StoryHighlight
from models.story import Story
from models.user import User
from utils.image_handler import strip_image_exif_to_webp
from utils.media_storage import (
    is_cloudinary_configured,
    parse_cld_auth_ref,
    upload_to_cloudinary,
)

VIDEO_EXTS = {".mp4", ".mov", ".m4v", ".webm", ".mkv", ".avi", ".mpeg", ".mpg", ".3gp", ".ogv"}
AUDIO_EXTS = {".mp3", ".wav", ".ogg", ".opus", ".m4a"}
IMAGE_EXTS = {".jpg", ".jpeg", ".png", ".gif", ".webp"}


def _is_remote(key):
    if not key:
        return True
    s = str(key).replace("\\", "/").strip()
    return s.startswith(("http://", "https://")) or parse_cld_auth_ref(s) is not None


def _resolve_local_path(app, key, is_reel_asset=False):
    normalized = str(key).replace("\\", "/").strip()
    if normalized.startswith("/static/uploads/"):
        return Path(app.config["UPLOAD_FOLDER"]) / normalized.removeprefix("/static/uploads/")
    if normalized.startswith("videos/"):
        return Path(app.config["VIDEO_FOLDER"]) / normalized.removeprefix("videos/")
    if is_reel_asset:
        return Path(app.config["VIDEO_FOLDER"]) / normalized
    return Path(app.config["UPLOAD_FOLDER"]) / normalized


def _infer_media_kind(local_path: Path):
    ext = local_path.suffix.lower()
    if ext in VIDEO_EXTS:
        return "video", ext.lstrip("."), True
    if ext in AUDIO_EXTS:
        return "video", ext.lstrip("."), False
    return "image", ext.lstrip(".") or "webp", False


def _collect_targets(app):
    targets = []

    for user in User.query.filter(User.profile_pic.isnot(None)).all():
        if not _is_remote(user.profile_pic):
            targets.append(("user.profile_pic", user, "profile_pic", user.profile_pic, "avatars", "upload", False))

    for post in Post.query.all():
        mode = "authenticated" if (post.author and post.author.is_private) else "upload"
        if post.image_path and not _is_remote(post.image_path):
            targets.append(("post.image_path", post, "image_path", post.image_path, "posts", mode, False))
        if post.audio_path and not _is_remote(post.audio_path):
            targets.append(("post.audio_path", post, "audio_path", post.audio_path, "posts", mode, False))

    for img in PostImage.query.all():
        if img.image_path and not _is_remote(img.image_path):
            mode = "authenticated" if (img.post and img.post.author and img.post.author.is_private) else "upload"
            targets.append(("post_image.image_path", img, "image_path", img.image_path, "posts", mode, False))

    for reel in Reel.query.all():
        mode = "authenticated" if (reel.author and reel.author.is_private) else "upload"
        if reel.video_path and not _is_remote(reel.video_path):
            targets.append(("reel.video_path", reel, "video_path", reel.video_path, "reels", mode, True))
        if reel.thumbnail_path and not _is_remote(reel.thumbnail_path):
            targets.append(("reel.thumbnail_path", reel, "thumbnail_path", reel.thumbnail_path, "thumbnails", mode, True))

    for story in Story.query.all():
        if story.image_path and not _is_remote(story.image_path):
            targets.append(("story.image_path", story, "image_path", story.image_path, "stories", "authenticated", False))

    for hl in StoryHighlight.query.all():
        if hl.cover_image and not _is_remote(hl.cover_image):
            mode = "authenticated" if (hl.user and hl.user.is_private) else "upload"
            targets.append(("highlight.cover_image", hl, "cover_image", hl.cover_image, "highlights", mode, False))

    for asset in MediaAsset.query.all():
        if asset.media_key and not _is_remote(asset.media_key):
            folder = "chat" if asset.conversation_id else "uploads"
            targets.append(("media_asset.media_key", asset, "media_key", asset.media_key, folder, "authenticated", False))

    return targets


def migrate_local_media(app=None, execute=False, delete_local=False):
    flask_app = app or create_app()
    stats = {"dry_run": not execute, "scanned": 0, "migrated": 0, "missing_files": 0, "errors": 0}

    with flask_app.app_context():
        if execute and not is_cloudinary_configured():
            raise RuntimeError("CLOUDINARY_* credentials must be configured before running with --execute.")

        targets = _collect_targets(flask_app)

        # Also inspect group avatars if conversations table shares the database
        conv_rows = []
        inspector = sa_inspect(db.engine)
        if "conversations" in inspector.get_table_names():
            rows = db.session.execute(
                text("SELECT id, avatar FROM conversations WHERE avatar IS NOT NULL")
            ).fetchall()
            for cid, avatar in rows:
                if not _is_remote(avatar):
                    conv_rows.append((cid, avatar))

        stats["scanned"] = len(targets) + len(conv_rows)

        for label, obj, attr, key, folder, access_mode, is_reel_asset in targets:
            local_path = _resolve_local_path(flask_app, key, is_reel_asset=is_reel_asset)
            exists = local_path.is_file()
            if not exists:
                stats["missing_files"] += 1
                print(f"[SKIP:MISSING] {label} id={getattr(obj, 'id', '?')} key={key} path={local_path}")
                continue

            if not execute:
                print(f"[DRY-RUN] {label} id={getattr(obj, 'id', '?')} {key} -> cloudinary/{folder} (type={access_mode})")
                continue

            try:
                resource_type, fmt, large = _infer_media_kind(local_path)
                if resource_type == "image" and local_path.suffix.lower() in IMAGE_EXTS:
                    with local_path.open("rb") as fh:
                        payload = strip_image_exif_to_webp(fh)
                    fmt = "webp"
                    new_ref = upload_to_cloudinary(
                        payload, folder=folder, resource_type="image", fmt=fmt, access_mode=access_mode
                    )
                else:
                    new_ref = upload_to_cloudinary(
                        local_path, folder=folder, resource_type=resource_type, fmt=fmt, access_mode=access_mode, large_file=large
                    )

                setattr(obj, attr, new_ref)
                db.session.commit()
                stats["migrated"] += 1
                if delete_local:
                    local_path.unlink(missing_ok=True)
                print(f"[MIGRATED] {label} id={getattr(obj, 'id', '?')} -> {new_ref}")
            except Exception as exc:
                db.session.rollback()
                stats["errors"] += 1
                print(f"[ERROR] {label} id={getattr(obj, 'id', '?')}: {exc}")

        for cid, avatar in conv_rows:
            local_path = _resolve_local_path(flask_app, avatar, is_reel_asset=False)
            if not local_path.is_file():
                stats["missing_files"] += 1
                print(f"[SKIP:MISSING] conversation.avatar id={cid} key={avatar}")
                continue
            if not execute:
                print(f"[DRY-RUN] conversation.avatar id={cid} {avatar} -> cloudinary/groups (type=upload)")
                continue
            try:
                with local_path.open("rb") as fh:
                    payload = strip_image_exif_to_webp(fh)
                new_url = upload_to_cloudinary(
                    payload, folder="groups", resource_type="image", fmt="webp", access_mode="upload"
                )
                db.session.execute(
                    text("UPDATE conversations SET avatar = :avatar WHERE id = :cid"),
                    {"avatar": new_url, "cid": cid},
                )
                db.session.commit()
                stats["migrated"] += 1
                if delete_local:
                    local_path.unlink(missing_ok=True)
                print(f"[MIGRATED] conversation.avatar id={cid} -> {new_url}")
            except Exception as exc:
                db.session.rollback()
                stats["errors"] += 1
                print(f"[ERROR] conversation.avatar id={cid}: {exc}")

    return stats


def main():
    parser = argparse.ArgumentParser(description="Migrate legacy local media files to Cloudinary.")
    parser.add_argument(
        "--execute",
        action="store_true",
        help="Actually upload files to Cloudinary and update DB rows (default is dry-run).",
    )
    parser.add_argument(
        "--delete-local",
        action="store_true",
        help="Delete local disk file after a verified Cloudinary upload & DB commit.",
    )
    args = parser.parse_args()
    summary = migrate_local_media(execute=args.execute, delete_local=args.delete_local)
    print(f"Summary: {summary}")


if __name__ == "__main__":
    main()
