from io import BytesIO
from pathlib import Path
from urllib.parse import quote, urlsplit
from uuid import uuid4

from flask import current_app, g, has_request_context, url_for
from PIL import Image, ImageOps, ImageSequence, UnidentifiedImageError
from werkzeug.datastructures import FileStorage
from werkzeug.utils import safe_join, secure_filename

from utils.media_storage import (
    MediaStorageError,
    delete_cloudinary_asset,
    is_cloudinary_configured,
    is_production_env,
    parse_cld_auth_ref,
    parse_cloudinary_url,
    upload_to_cloudinary,
)

ALLOWED_EXTENSIONS = {"jpg", "jpeg", "png", "gif", "webp", "mp4", "mov", "m4v", "webm", "ogg", "opus", "mp3", "wav"}
ALLOWED_MIME_PREFIXES = ("image/", "video/", "audio/")
ALLOWED_IMAGE_TYPES = {"jpeg", "png", "gif", "webp"}


def detect_image_type(header_bytes):
    """Pure Python, zero-dependency helper to detect image magic bytes (Python 3.13+ compatible)."""
    if len(header_bytes) < 12:
        return None
    if header_bytes[:3] == b"\xff\xd8\xff":
        return "jpeg"
    if header_bytes[:8] == b"\x89PNG\r\n\x1a\n":
        return "png"
    if header_bytes[:6] in (b"GIF87a", b"GIF89a"):
        return "gif"
    if header_bytes[:4] == b"RIFF" and header_bytes[8:12] == b"WEBP":
        return "webp"
    return None


def ensure_upload_structure(app=None):
    target_app = app or current_app
    if (target_app.config.get("ENVIRONMENT") or "").lower() == "production":
        return
    for folder_key in ("UPLOAD_FOLDER", "AVATAR_FOLDER", "POST_FOLDER", "STORY_FOLDER"):
        Path(target_app.config[folder_key]).mkdir(parents=True, exist_ok=True)


def allowed_file(filename):
    return "." in filename and filename.rsplit(".", 1)[1].lower() in ALLOWED_EXTENSIONS


def strip_image_exif_to_webp(stream) -> bytes:
    """Decode an uploaded image stream, normalize orientation, and re-encode to EXIF-free WebP bytes."""
    stream.seek(0)
    out = BytesIO()
    with Image.open(stream) as source:
        source = ImageOps.exif_transpose(source)
        frames = [frame.copy() for frame in ImageSequence.Iterator(source)] if getattr(source, "is_animated", False) else None
        if frames:
            normalized = [frame.convert("RGBA" if "A" in frame.getbands() else "RGB") for frame in frames]
            normalized[0].save(
                out,
                "WEBP",
                save_all=True,
                append_images=normalized[1:],
                duration=source.info.get("duration", 100),
                loop=source.info.get("loop", 0),
                quality=82,
                method=6,
            )
        else:
            normalized = source.convert("RGBA" if "A" in source.getbands() else "RGB")
            normalized.save(out, "WEBP", quality=82, method=6, optimize=True)
    return out.getvalue()


def save_uploaded_image(file_storage: FileStorage, category="posts", access_mode="upload"):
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

    if category in {"avatars", "groups"} and (is_video or is_audio):
        raise ValueError("Avatars must be an image.")

    detected_type = None
    if not is_video and not is_audio:
        header_bytes = file_storage.stream.read(512)
        file_storage.stream.seek(0)
        detected_type = detect_image_type(header_bytes)
        if detected_type not in ALLOWED_IMAGE_TYPES:
            raise ValueError("The uploaded file is not a valid image.")

    stream = file_storage.stream
    stream.seek(0, 2)
    upload_size = stream.tell()
    stream.seek(0)
    if category in {"avatars", "groups"}:
        max_size = 5 * 1024 * 1024
    elif is_video:
        max_size = int(current_app.config.get("MAX_VIDEO_UPLOAD_MB", 150)) * 1024 * 1024
    else:
        max_size = 15 * 1024 * 1024
    if upload_size > max_size:
        raise ValueError("This file exceeds the upload size limit.")

    extension = filename.rsplit(".", 1)[1].lower()
    if not is_video and not is_audio:
        extension_types = {"jpg": "jpeg", "jpeg": "jpeg", "png": "png", "gif": "gif", "webp": "webp"}
        if extension_types.get(extension) != detected_type:
            raise ValueError("The file extension does not match the image format.")

    if not is_video and not is_audio:
        try:
            webp_bytes = strip_image_exif_to_webp(file_storage.stream)
        except (UnidentifiedImageError, OSError, ValueError) as exc:
            raise ValueError("The uploaded file is not a valid image.") from exc
    else:
        webp_bytes = None

    if is_cloudinary_configured():
        if webp_bytes is not None:
            return upload_to_cloudinary(
                webp_bytes,
                folder=category,
                resource_type="image",
                fmt="webp",
                access_mode=access_mode,
            )
        file_storage.stream.seek(0)
        raw_bytes = file_storage.stream.read()
        return upload_to_cloudinary(
            raw_bytes,
            folder=category,
            resource_type="video",
            fmt=extension,
            access_mode=access_mode,
            large_file=upload_size > 15 * 1024 * 1024,
        )

    if is_production_env():
        raise MediaStorageError("Cloudinary media storage is required in production.")

    # Non-production offline dev/test fallback
    category_map = {
        "avatars": current_app.config["AVATAR_FOLDER"],
        "posts": current_app.config["POST_FOLDER"],
        "stories": current_app.config["STORY_FOLDER"],
        "chat": Path(current_app.config["UPLOAD_FOLDER"]) / "chat",
        "groups": Path(current_app.config["UPLOAD_FOLDER"]) / "groups",
        "highlights": current_app.config["STORY_FOLDER"],
        "uploads": Path(current_app.config["UPLOAD_FOLDER"]) / "uploads",
    }
    target_folder = Path(category_map.get(category, current_app.config["POST_FOLDER"]))
    target_folder.mkdir(parents=True, exist_ok=True)
    generated_name = f"{uuid4().hex}.webp" if webp_bytes is not None else f"{uuid4().hex}.{extension}"
    destination = target_folder / generated_name
    if webp_bytes is not None:
        destination.write_bytes(webp_bytes)
    else:
        file_storage.stream.seek(0)
        file_storage.save(destination)

    return f"{category}/{generated_name}"


def delete_image(relative_path):
    if not relative_path:
        return

    if parse_cld_auth_ref(relative_path) or parse_cloudinary_url(relative_path):
        delete_cloudinary_asset(relative_path)
        return

    if relative_path.startswith("videos/"):
        from utils.video_handler import delete_video
        return delete_video(relative_path.removeprefix("videos/"))

    upload_root = Path(current_app.config["UPLOAD_FOLDER"]).resolve()
    joined = safe_join(str(upload_root), relative_path.replace("\\", "/"))
    if not joined:
        return
    file_path = Path(joined).resolve()
    try:
        file_path.relative_to(upload_root)
    except ValueError:
        return
    if file_path.exists():
        file_path.unlink()


def build_media_url(relative_path):
    if not relative_path:
        return None

    normalized_path = relative_path.replace("\\", "/")

    if normalized_path.startswith(("http://", "https://")):
        parsed = urlsplit(normalized_path)
        # Authenticated Cloudinary URLs still require ACL proxy; public CDN URLs serve directly.
        if parsed.scheme == "https" and parsed.hostname == "res.cloudinary.com" and "/authenticated/" in parsed.path:
            from itsdangerous import URLSafeTimedSerializer
            viewer_id = getattr(getattr(g, "current_user", None), "id", None) if has_request_context() else None
            token = (
                URLSafeTimedSerializer(current_app.config["SECRET_KEY"], salt="neurality-media-url-v1").dumps(
                    {"key": normalized_path, "viewer_id": viewer_id}
                )
                if has_request_context()
                else ""
            )
            base = url_for("media.serve_remote_media", _external=has_request_context()) if has_request_context() else "/api/media/remote"
            return f"{base}?url={quote(normalized_path, safe='')}&token={token}"
        return normalized_path

    from itsdangerous import URLSafeTimedSerializer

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
