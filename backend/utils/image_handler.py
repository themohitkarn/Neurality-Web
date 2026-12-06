from pathlib import Path
from uuid import uuid4

from flask import current_app, has_request_context, url_for
from PIL import Image, ImageOps, ImageSequence, UnidentifiedImageError
from werkzeug.datastructures import FileStorage
from werkzeug.utils import secure_filename
from urllib.parse import quote


ALLOWED_EXTENSIONS = {"jpg", "jpeg", "png", "gif", "webp", "mp4", "mov", "m4v", "webm", "ogg", "opus", "mp3", "wav"}
ALLOWED_MIME_PREFIXES = ("image/", "video/", "audio/")
ALLOWED_IMAGE_TYPES = {"jpeg", "png", "gif", "webp"}


def detect_image_type(header_bytes):
    """Pure Python, zero-dependency helper to detect image magic bytes (Python 3.13+ compatible)."""
    if len(header_bytes) < 12:
        return None
    # JPEG Check
    if header_bytes[:3] == b"\xff\xd8\xff":
        return "jpeg"
    # PNG Check
    if header_bytes[:8] == b"\x89PNG\r\n\x1a\n":
        return "png"
    # GIF Check
    if header_bytes[:6] in (b"GIF87a", b"GIF89a"):
        return "gif"
    # WEBP Check
    if header_bytes[:4] == b"RIFF" and header_bytes[8:12] == b"WEBP":
        return "webp"
    return None


def ensure_upload_structure(app=None):
    target_app = app or current_app
    for folder_key in ("UPLOAD_FOLDER", "AVATAR_FOLDER", "POST_FOLDER", "STORY_FOLDER"):
        Path(target_app.config[folder_key]).mkdir(parents=True, exist_ok=True)


def allowed_file(filename):
    return "." in filename and filename.rsplit(".", 1)[1].lower() in ALLOWED_EXTENSIONS


def save_uploaded_image(file_storage: FileStorage, category="posts"):
    if not file_storage or not file_storage.filename:
        raise ValueError("Please select a media file.")

    filename = secure_filename(file_storage.filename)
    if not allowed_file(filename):
        raise ValueError("Unsupported file type. Allowed types: jpg, jpeg, png, gif, webp, mp4, mov, webm.")

    mimetype = file_storage.mimetype or ""
    if not mimetype.startswith(ALLOWED_MIME_PREFIXES):
        raise ValueError("Only image and video uploads are allowed.")

    is_video = mimetype.startswith("video/")
    is_audio = mimetype.startswith("audio/")
    
    # For images, we do extra validation with pure magic byte matching
    if not is_video and not is_audio:
        header_bytes = file_storage.stream.read(512)
        file_storage.stream.seek(0)
        detected_type = detect_image_type(header_bytes)
        if detected_type not in ALLOWED_IMAGE_TYPES:
            raise ValueError("The uploaded file is not a valid image.")

    category_map = {
        "avatars": current_app.config["AVATAR_FOLDER"],
        "posts": current_app.config["POST_FOLDER"],
        "stories": current_app.config["STORY_FOLDER"],
    }
    target_folder = Path(category_map.get(category, current_app.config["POST_FOLDER"]))
    target_folder.mkdir(parents=True, exist_ok=True)

    extension = filename.rsplit(".", 1)[1].lower()
    if category == "avatars" and (is_video or is_audio):
        raise ValueError("Profile photos must be an image.")

    # Check the uploaded part itself against a category-specific size before writing it to disk.
    stream = file_storage.stream
    stream.seek(0, 2)
    upload_size = stream.tell()
    stream.seek(0)
    if category == "avatars":
        max_size = 5 * 1024 * 1024
    elif is_video:
        max_size = int(current_app.config.get("MAX_VIDEO_UPLOAD_MB", 150)) * 1024 * 1024
    else:
        max_size = 15 * 1024 * 1024
    if upload_size > max_size:
        raise ValueError("This file exceeds the upload size limit.")

    if not is_video and not is_audio:
        extension_types = {"jpg": "jpeg", "jpeg": "jpeg", "png": "png", "gif": "gif", "webp": "webp"}
        if extension_types.get(extension) != detected_type:
            raise ValueError("The file extension does not match the image format.")

    generated_name = f"{uuid4().hex}.webp" if not is_video and not is_audio else f"{uuid4().hex}.{extension}"
    destination = target_folder / generated_name
    if not is_video and not is_audio:
        try:
            file_storage.stream.seek(0)
            with Image.open(file_storage.stream) as source:
                source = ImageOps.exif_transpose(source)
                frames = [frame.copy() for frame in ImageSequence.Iterator(source)] if getattr(source, "is_animated", False) else None
                if frames:
                    normalized = [frame.convert("RGBA" if "A" in frame.getbands() else "RGB") for frame in frames]
                    normalized[0].save(
                        destination, "WEBP", save_all=True, append_images=normalized[1:],
                        duration=source.info.get("duration", 100), loop=source.info.get("loop", 0),
                        quality=82, method=6,
                    )
                else:
                    normalized = source.convert("RGBA" if "A" in source.getbands() else "RGB")
                    normalized.save(destination, "WEBP", quality=82, method=6, optimize=True)
        except (UnidentifiedImageError, OSError, ValueError) as exc:
            raise ValueError("The uploaded file is not a valid image.") from exc
    else:
        file_storage.save(destination)

    return f"{category}/{generated_name}"


def delete_image(relative_path):
    if not relative_path:
        return

    if relative_path.startswith("videos/"):
        from utils.video_handler import delete_video
        return delete_video(relative_path.removeprefix("videos/"))

    file_path = Path(current_app.config["UPLOAD_FOLDER"]) / relative_path
    if file_path.exists():
        file_path.unlink()


def build_media_url(relative_path):
    if not relative_path:
        return None

    normalized_path = relative_path.replace("\\", "/")

    # Legacy Cloudinary links are proxied through ACL checks until migrated to local media.
    if normalized_path.startswith("http"):
        from urllib.parse import urlsplit
        parsed = urlsplit(normalized_path)
        if parsed.scheme == "https" and parsed.hostname == "res.cloudinary.com":
            from itsdangerous import URLSafeTimedSerializer
            from flask import g
            viewer_id = getattr(getattr(g, "current_user", None), "id", None) if has_request_context() else None
            token = URLSafeTimedSerializer(current_app.config["SECRET_KEY"], salt="neurality-media-url-v1").dumps({"key": normalized_path, "viewer_id": viewer_id}) if has_request_context() else ""
            base = url_for("media.serve_remote_media", _external=has_request_context()) if has_request_context() else "/api/media/remote"
            return f"{base}?url={quote(normalized_path, safe='')}&token={token}"
        return normalized_path

    from itsdangerous import URLSafeTimedSerializer
    from flask import g

    viewer_id = getattr(getattr(g, "current_user", None), "id", None) if has_request_context() else None
    media_key = normalized_path
    token = None
    if has_request_context():
        serializer = URLSafeTimedSerializer(current_app.config["SECRET_KEY"], salt="neurality-media-url-v1")
        payload = {"key": media_key, "viewer_id": viewer_id}
        try:
            from models.media_asset import MediaAsset
            asset = MediaAsset.query.filter_by(media_key=media_key).first()
            if asset and asset.conversation_id:
                from extensions import db
                rows = db.session.execute(
                    db.text("SELECT user_id FROM conversation_members WHERE conversation_id = :cid"),
                    {"cid": asset.conversation_id},
                )
                payload["viewer_ids"] = [row[0] for row in rows]
        except Exception:
            payload["viewer_ids"] = []
        token = serializer.dumps(payload)
    base = url_for("media.serve_media", media_key=media_key, _external=has_request_context()) if has_request_context() else f"/api/media/{media_key}"
    return f"{base}?token={token}" if token else base

save_image = save_uploaded_image
