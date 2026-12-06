"""Rename legacy local media to UUID names and strip image metadata.

Run from backend/ with `python scripts/migrate_media_to_uuid.py --apply` after
backing up the database and media directory. Without --apply it reports a count.
"""
import argparse
from pathlib import Path
from uuid import uuid4
from urllib.parse import urlsplit

from PIL import Image, ImageOps
import requests

from app import create_app
from extensions import db
from models import Post, Reel, Story, User
from models.social import PostImage, StoryHighlight


REFERENCE_FIELDS = (
    (User, "profile_pic", "uploads"),
    (Post, "image_path", "uploads"),
    (Post, "audio_path", "uploads"),
    (PostImage, "image_path", "uploads"),
    (Story, "image_path", "auto"),
    (StoryHighlight, "cover_image", "uploads"),
    (Reel, "video_path", "videos"),
    (Reel, "thumbnail_path", "videos"),
)


def _rename_asset(value, area):
    if not value or value.startswith("data:"):
        return value
    remote = value.startswith(("http://", "https://"))
    if remote:
        parsed = urlsplit(value)
        if parsed.scheme != "https" or parsed.hostname != "res.cloudinary.com":
            return value
        if area == "auto":
            area = "videos" if Path(parsed.path).suffix.lower() in {".mp4", ".mov", ".m4v", ".webm", ".mkv", ".avi", ".mpeg", ".mpg"} else "uploads"
    elif area == "auto":
        area = "videos" if Path(value).suffix.lower() in {".mp4", ".mov", ".m4v", ".webm", ".mkv", ".avi", ".mpeg", ".mpg"} else "uploads"
    if area == "uploads" and value.startswith("videos/"):
        area = "videos"
    if area == "uploads":
        root = Path("static/uploads").resolve()
        relative = f"{uuid4().hex}{Path(urlsplit(value).path).suffix.lower()}" if remote else value.replace("\\", "/")
    else:
        root = Path("static/videos").resolve()
        relative = f"{uuid4().hex}{Path(urlsplit(value).path).suffix.lower()}" if remote else value.removeprefix("videos/").replace("\\", "/")
    if remote:
        source = root / f"download-{uuid4().hex}{Path(urlsplit(value).path).suffix.lower()}"
        try:
            with requests.get(value, stream=True, timeout=(5, 45), allow_redirects=False) as response:
                response.raise_for_status()
                content_length = int(response.headers.get("Content-Length") or 0)
                if content_length > 512 * 1024 * 1024:
                    raise ValueError("Remote media exceeds the 512MB migration limit.")
                with source.open("wb") as output:
                    total = 0
                    for chunk in response.iter_content(1024 * 1024):
                        if chunk:
                            total += len(chunk)
                            if total > 512 * 1024 * 1024:
                                raise ValueError("Remote media exceeds the 512MB migration limit.")
                            output.write(chunk)
        except Exception:
            source.unlink(missing_ok=True)
            raise
    else:
        source = (root / relative).resolve()
    if not remote and (not source.is_relative_to(root) or not source.is_file()):
        return value
    if not remote and source.stem.isalnum() and len(source.stem) == 32 and source.suffix.lower() in {".webp", ".mp4", ".webm", ".mov"}:
        return value

    if remote:
        folder = root
    else:
        folder = source.parent
    if source.suffix.lower() in {".jpg", ".jpeg", ".png", ".gif", ".webp"}:
        destination = folder / f"{uuid4().hex}.webp"
        with Image.open(source) as image:
            normalized = ImageOps.exif_transpose(image).convert("RGBA" if "A" in image.getbands() else "RGB")
            normalized.save(destination, "WEBP", quality=82, method=6, optimize=True)
    else:
        destination = folder / f"{uuid4().hex}{source.suffix.lower()}"
        source.rename(destination)
    source.unlink(missing_ok=True)
    if area == "videos":
        return f"videos/{destination.relative_to(root).as_posix()}"
    return destination.relative_to(root).as_posix()


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--apply", action="store_true", help="rename assets and update DB references")
    args = parser.parse_args()
    app = create_app()
    with app.app_context():
        changes = []
        migrated = {}
        for model, field, area in REFERENCE_FIELDS:
            for row in model.query.filter(getattr(model, field).isnot(None)).yield_per(250):
                old = getattr(row, field)
                row_area = area
                if area == "auto":
                    row_area = "videos" if getattr(row, "media_type", "") == "video" else "uploads"
                if model is Post and field == "image_path" and getattr(row, "media_type", "") == "video":
                    row_area = "videos"
                if old in migrated:
                    new = migrated[old]
                elif args.apply:
                    new = _rename_asset(old, row_area)
                    migrated[old] = new
                else:
                    is_remote = old.startswith("https://") and urlsplit(old).hostname == "res.cloudinary.com"
                    root = Path("static/videos" if row_area == "videos" else "static/uploads").resolve()
                    rel = old.removeprefix("videos/") if row_area == "videos" else old
                    source = (root / rel).resolve()
                    is_canonical = source.stem.isalnum() and len(source.stem) == 32 and source.suffix.lower() in {".webp", ".mp4", ".webm", ".mov"}
                    new = old
                    if is_remote or source.is_file() and not is_canonical:
                        new = "__planned_migration__"
                if old != new:
                    setattr(row, field, new)
                    changes.append((old, new))
        if args.apply:
            db.session.commit()
        print(f"{'Updated' if args.apply else 'Found'} {len(changes)} media references for migration.")
        if not args.apply:
            print("Re-run with --apply after backing up the database and media directory.")


if __name__ == "__main__":
    main()
