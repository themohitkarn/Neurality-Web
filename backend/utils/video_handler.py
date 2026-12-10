import subprocess
import tempfile
from pathlib import Path
from uuid import uuid4

from flask import current_app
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

ALLOWED_VIDEO_EXTENSIONS = {
    "mp4",
    "mov",
    "m4v",
    "webm",
    "mkv",
    "avi",
    "mpeg",
    "mpg",
    "3gp",
    "ogv",
}
ALLOWED_VIDEO_MIME_PREFIXES = ("video/",)


def ensure_video_structure(app=None):
    target_app = app or current_app
    if (target_app.config.get("ENVIRONMENT") or "").lower() == "production":
        return
    for folder_key in ("VIDEO_FOLDER", "REEL_VIDEO_FOLDER", "VIDEO_THUMBNAIL_FOLDER", "VIDEO_TEMP_FOLDER"):
        Path(target_app.config[folder_key]).mkdir(parents=True, exist_ok=True)


def allowed_video_file(filename):
    return "." in filename and filename.rsplit(".", 1)[1].lower() in ALLOWED_VIDEO_EXTENSIONS


def build_video_url(relative_path):
    if not relative_path:
        return None

    normalized_path = relative_path.replace("\\", "/")
    from utils.image_handler import build_media_url

    if normalized_path.startswith(("http://", "https://", "cld-auth/", "videos/")):
        return build_media_url(normalized_path)
    return build_media_url(f"videos/{normalized_path}")


def delete_video(relative_path):
    if not relative_path:
        return

    if parse_cld_auth_ref(relative_path) or parse_cloudinary_url(relative_path):
        delete_cloudinary_asset(relative_path)
        return

    video_root = Path(current_app.config["VIDEO_FOLDER"]).resolve()
    rel = relative_path.replace("\\", "/").removeprefix("videos/")
    joined = safe_join(str(video_root), rel)
    if not joined:
        return
    target = Path(joined).resolve()
    try:
        target.relative_to(video_root)
    except ValueError:
        return
    if target.exists():
        target.unlink()


def _uploaded_size_mb(file_storage: FileStorage):
    stream = file_storage.stream
    current_position = stream.tell()
    stream.seek(0, 2)
    size_bytes = stream.tell()
    stream.seek(current_position)
    return size_bytes / (1024 * 1024)


def _probe_duration_seconds(video_path: Path):
    probe_command = [
        current_app.config["FFPROBE_BINARY"],
        "-v",
        "error",
        "-show_entries",
        "format=duration",
        "-of",
        "default=noprint_wrappers=1:nokey=1",
        str(video_path),
    ]
    result = subprocess.run(probe_command, check=True, capture_output=True, text=True)
    return float((result.stdout or "0").strip() or 0)


def _validate_video_upload(file_storage: FileStorage):
    if not file_storage or not file_storage.filename:
        raise ValueError("Please choose a video file.")

    filename = secure_filename(file_storage.filename)
    if not allowed_video_file(filename):
        raise ValueError("Unsupported video type. Allowed types: mp4, mov, m4v, webm.")

    mimetype = file_storage.mimetype or ""
    if not (mimetype.startswith(ALLOWED_VIDEO_MIME_PREFIXES) or mimetype in {"application/octet-stream", "binary/octet-stream"}):
        raise ValueError("Only video uploads are allowed for reels.")

    upload_size_mb = _uploaded_size_mb(file_storage)
    max_upload_mb = current_app.config["MAX_VIDEO_UPLOAD_MB"]
    if upload_size_mb > max_upload_mb:
        raise ValueError(f"Videos must be {max_upload_mb}MB or smaller.")

    return filename


def _transcode_video_to_dir(file_storage: FileStorage, filename: str, work_dir: Path, make_thumbnail: bool):
    temp_extension = filename.rsplit(".", 1)[1].lower()
    token = uuid4().hex
    temp_path = work_dir / f"{token}_in.{temp_extension}"
    output_video_path = work_dir / f"{token}.mp4"
    output_thumbnail_path = work_dir / f"{token}.jpg"

    file_storage.stream.seek(0)
    file_storage.save(temp_path)

    compress_command = [
        current_app.config["FFMPEG_BINARY"],
        "-y",
        "-i",
        str(temp_path),
        "-map_metadata",
        "-1",
        "-vf",
        "scale='min(720,iw)':-2",
        "-c:v",
        "libx264",
        "-preset",
        "fast",
        "-crf",
        "28",
        "-c:a",
        "aac",
        "-movflags",
        "+faststart",
        str(output_video_path),
    ]
    thumbnail_command = [
        current_app.config["FFMPEG_BINARY"],
        "-y",
        "-i",
        str(output_video_path),
        "-ss",
        "00:00:00.500",
        "-vframes",
        "1",
        str(output_thumbnail_path),
    ]

    try:
        duration_seconds = _probe_duration_seconds(temp_path)
        if duration_seconds > current_app.config["MAX_VIDEO_DURATION_SECONDS"]:
            max_minutes = current_app.config["MAX_VIDEO_DURATION_SECONDS"] // 60
            raise ValueError(f"Reels can be up to {max_minutes} minutes long.")

        subprocess.run(compress_command, check=True, capture_output=True, text=True)
        if make_thumbnail:
            subprocess.run(thumbnail_command, check=True, capture_output=True, text=True)
    except FileNotFoundError as exc:
        raise ValueError("ffmpeg/ffprobe is required to upload videos, but it was not found on this server.") from exc
    except subprocess.CalledProcessError as exc:
        stderr_output = (exc.stderr or "").strip() or "Unknown ffmpeg error."
        raise ValueError(f"ffmpeg could not process the uploaded video: {stderr_output}") from exc

    return token, output_video_path, output_thumbnail_path if make_thumbnail else None


def process_uploaded_video(file_storage: FileStorage, access_mode="upload"):
    filename = _validate_video_upload(file_storage)
    use_cloud = is_cloudinary_configured()
    if not use_cloud and is_production_env():
        raise MediaStorageError("Cloudinary media storage is required in production.")

    if use_cloud:
        with tempfile.TemporaryDirectory() as tmp_dir:
            _, out_vid, out_thumb = _transcode_video_to_dir(
                file_storage, filename, Path(tmp_dir), make_thumbnail=True
            )
            video_ref = upload_to_cloudinary(
                out_vid,
                folder="reels",
                resource_type="video",
                fmt="mp4",
                access_mode=access_mode,
                large_file=True,
            )
            try:
                thumb_ref = upload_to_cloudinary(
                    out_thumb,
                    folder="thumbnails",
                    resource_type="image",
                    fmt="jpg",
                    access_mode=access_mode,
                )
            except Exception:
                delete_cloudinary_asset(video_ref)
                raise
            return {
                "video_path": video_ref,
                "thumbnail_path": thumb_ref,
            }

    temp_folder = Path(current_app.config["VIDEO_TEMP_FOLDER"])
    reel_folder = Path(current_app.config["REEL_VIDEO_FOLDER"])
    thumbnail_folder = Path(current_app.config["VIDEO_THUMBNAIL_FOLDER"])
    temp_folder.mkdir(parents=True, exist_ok=True)
    reel_folder.mkdir(parents=True, exist_ok=True)
    thumbnail_folder.mkdir(parents=True, exist_ok=True)

    with tempfile.TemporaryDirectory(dir=temp_folder) as tmp_dir:
        token, out_vid, out_thumb = _transcode_video_to_dir(
            file_storage, filename, Path(tmp_dir), make_thumbnail=True
        )
        final_video = reel_folder / f"{token}.mp4"
        final_thumb = thumbnail_folder / f"{token}.jpg"
        out_vid.replace(final_video)
        out_thumb.replace(final_thumb)
        return {
            "video_path": f"reels/{final_video.name}",
            "thumbnail_path": f"thumbnails/{final_thumb.name}",
        }


def process_uploaded_story_video(file_storage: FileStorage, access_mode="authenticated"):
    filename = _validate_video_upload(file_storage)
    use_cloud = is_cloudinary_configured()
    if not use_cloud and is_production_env():
        raise MediaStorageError("Cloudinary media storage is required in production.")

    if use_cloud:
        with tempfile.TemporaryDirectory() as tmp_dir:
            _, out_vid, _ = _transcode_video_to_dir(
                file_storage, filename, Path(tmp_dir), make_thumbnail=False
            )
            return upload_to_cloudinary(
                out_vid,
                folder="stories",
                resource_type="video",
                fmt="mp4",
                access_mode=access_mode,
                large_file=True,
            )

    temp_folder = Path(current_app.config["VIDEO_TEMP_FOLDER"])
    story_folder = Path(current_app.config["STORY_FOLDER"])
    temp_folder.mkdir(parents=True, exist_ok=True)
    story_folder.mkdir(parents=True, exist_ok=True)

    with tempfile.TemporaryDirectory(dir=temp_folder) as tmp_dir:
        token, out_vid, _ = _transcode_video_to_dir(
            file_storage, filename, Path(tmp_dir), make_thumbnail=False
        )
        final_video = story_folder / f"{token}.mp4"
        out_vid.replace(final_video)
        return f"videos/stories/{final_video.name}"
