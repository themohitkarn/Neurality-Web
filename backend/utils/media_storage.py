import os
import re
import time
from io import BytesIO
from pathlib import Path
from urllib.parse import urlsplit
from uuid import uuid4

import cloudinary
import cloudinary.uploader
import cloudinary.utils
from flask import current_app, has_app_context


class MediaStorageError(RuntimeError):
    """Raised when required cloud media storage is unconfigured or unavailable."""


CLD_AUTH_PREFIX = "cld-auth/"
CLD_AUTH_PATTERN = re.compile(r"^cld-auth/(image|video|raw)/([A-Za-z0-9]+)/([A-Za-z0-9/_-]+)$")
PLACEHOLDER_PREFIXES = ("your_", "replace-with", "changeme", "placeholder")


def _cfg_value(key):
    if has_app_context() and key in current_app.config:
        val = current_app.config.get(key)
        return str(val).strip() if val else ""
    val = os.getenv(key)
    return str(val).strip() if val else ""


def is_production_env():
    return _cfg_value("ENVIRONMENT").lower() == "production"


def is_cloudinary_configured(config=None):
    def _read(k):
        if config is not None:
            v = config.get(k) if isinstance(config, dict) else getattr(config, k, "")
            return str(v).strip() if v else ""
        return _cfg_value(k)

    vals = [_read("CLOUDINARY_CLOUD_NAME"), _read("CLOUDINARY_API_KEY"), _read("CLOUDINARY_API_SECRET")]
    if any(not v for v in vals):
        return False
    return not any(v.lower().startswith(PLACEHOLDER_PREFIXES) for v in vals)


def configure_cloudinary():
    if not is_cloudinary_configured():
        return False
    cloudinary.config(
        cloud_name=_cfg_value("CLOUDINARY_CLOUD_NAME"),
        api_key=_cfg_value("CLOUDINARY_API_KEY"),
        api_secret=_cfg_value("CLOUDINARY_API_SECRET"),
        secure=True,
    )
    return True


def require_cloudinary():
    if not is_cloudinary_configured():
        raise MediaStorageError(
            "CLOUDINARY_CLOUD_NAME, CLOUDINARY_API_KEY, and CLOUDINARY_API_SECRET must be configured."
        )
    configure_cloudinary()


def parse_cld_auth_ref(media_key):
    if not isinstance(media_key, str):
        return None
    normalized = media_key.replace("\\", "/").strip()
    m = CLD_AUTH_PATTERN.fullmatch(normalized)
    if not m:
        return None
    return m.group(1), m.group(2), m.group(3)


def format_cld_auth_ref(resource_type, fmt, public_id):
    clean_fmt = (fmt or "bin").lstrip(".").lower()
    clean_pub = public_id.strip("/")
    return f"{CLD_AUTH_PREFIX}{resource_type}/{clean_fmt}/{clean_pub}"


def parse_cloudinary_url(url):
    if not isinstance(url, str) or not url.startswith(("http://", "https://")):
        return None
    parsed = urlsplit(url)
    if parsed.hostname != "res.cloudinary.com":
        return None
    parts = [p for p in parsed.path.split("/") if p]
    for idx, part in enumerate(parts):
        if part in {"upload", "authenticated", "private"} and idx >= 1:
            resource_type = parts[idx - 1]
            if resource_type not in {"image", "video", "raw"}:
                resource_type = "image"
            public_parts = parts[idx + 1 :]
            if public_parts and re.fullmatch(r"s--[A-Za-z0-9_-]+--", public_parts[0]):
                public_parts = public_parts[1:]
            if public_parts and re.fullmatch(r"v\d+", public_parts[0]):
                public_parts = public_parts[1:]
            if not public_parts:
                return None
            joined = "/".join(public_parts)
            ext_match = re.search(r"\.([A-Za-z0-9]+)$", joined)
            fmt = ext_match.group(1).lower() if ext_match else "bin"
            public_id = re.sub(r"\.[A-Za-z0-9]+$", "", joined)
            return resource_type, part, fmt, public_id
    return None


def upload_to_cloudinary(
    source,
    folder,
    resource_type="image",
    fmt=None,
    access_mode="upload",
    large_file=False,
    public_id=None,
):
    require_cloudinary()
    if access_mode not in {"upload", "authenticated"}:
        raise ValueError("Invalid Cloudinary access_mode.")

    target_public_id = public_id or f"neurality/{folder}/{uuid4().hex}"
    upload_target = source
    if isinstance(source, (bytes, bytearray)):
        bio = BytesIO(source)
        bio.name = f"{uuid4().hex}.{fmt or 'bin'}"
        upload_target = bio
    elif isinstance(source, Path):
        upload_target = str(source)

    options = {
        "public_id": target_public_id,
        "resource_type": resource_type,
        "type": access_mode,
        "overwrite": False,
        "unique_filename": False,
    }
    if fmt:
        options["format"] = fmt.lstrip(".").lower()

    try:
        if large_file:
            options["chunk_size"] = 6_000_000
            result = cloudinary.uploader.upload_large(upload_target, **options)
        else:
            result = cloudinary.uploader.upload(upload_target, **options)
    except MediaStorageError:
        raise
    except Exception as exc:
        if has_app_context():
            current_app.logger.exception("Cloudinary upload failed for folder '%s'.", folder)
        raise MediaStorageError("Cloud media upload failed.") from exc

    actual_public_id = result.get("public_id") or target_public_id
    actual_format = (result.get("format") or fmt or "bin").lstrip(".").lower()

    if access_mode == "authenticated":
        return format_cld_auth_ref(resource_type, actual_format, actual_public_id)
    return result["secure_url"]


def generate_authenticated_signed_url(media_ref, expires_in=None):
    require_cloudinary()
    ttl = int(
        expires_in
        if expires_in is not None
        else (_cfg_value("MEDIA_URL_MAX_AGE_SECONDS") or 300)
    )
    ttl = max(30, min(ttl, 3600))
    expires_at = int(time.time()) + ttl

    parsed_auth = parse_cld_auth_ref(media_ref)
    if parsed_auth:
        resource_type, fmt, public_id = parsed_auth
        return cloudinary.utils.private_download_url(
            public_id,
            fmt,
            resource_type=resource_type,
            type="authenticated",
            attachment=False,
            expires_at=expires_at,
        )

    parsed_url = parse_cloudinary_url(media_ref)
    if parsed_url:
        resource_type, storage_type, fmt, public_id = parsed_url
        return cloudinary.utils.private_download_url(
            public_id,
            fmt,
            resource_type=resource_type,
            type=storage_type,
            attachment=False,
            expires_at=expires_at,
        )

    raise ValueError("Unsupported authenticated Cloudinary reference.")


def delete_cloudinary_asset(media_ref):
    if not media_ref or not is_cloudinary_configured():
        return False

    parsed_auth = parse_cld_auth_ref(media_ref)
    if parsed_auth:
        resource_type, _, public_id = parsed_auth
        configure_cloudinary()
        cloudinary.uploader.destroy(
            public_id,
            resource_type=resource_type,
            type="authenticated",
            invalidate=True,
        )
        return True

    parsed_url = parse_cloudinary_url(media_ref)
    if parsed_url:
        resource_type, storage_type, _, public_id = parsed_url
        configure_cloudinary()
        cloudinary.uploader.destroy(
            public_id,
            resource_type=resource_type,
            type=storage_type,
            invalidate=True,
        )
        return True

    return False
