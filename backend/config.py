import os
from pathlib import Path


BASE_DIR = Path(__file__).resolve().parent


def normalize_database_url(database_url):
    if database_url.startswith("postgres://"):
        return "postgresql+psycopg://" + database_url[len("postgres://"):]
    if database_url.startswith("postgresql://"):
        return "postgresql+psycopg://" + database_url[len("postgresql://"):]
    return database_url


class Config:
    ENVIRONMENT = os.getenv("ENVIRONMENT", "development").lower()
    _secret = os.getenv("SECRET_KEY")
    if not _secret:
        raise RuntimeError("SECRET_KEY is missing in environment variables")
    SECRET_KEY = _secret
    JWT_SECRET_KEY = os.getenv("JWT_SECRET_KEY")
    if not JWT_SECRET_KEY:
        raise RuntimeError("JWT_SECRET_KEY is missing in environment variables")
    if ENVIRONMENT == "production" and (len(SECRET_KEY) < 32 or len(JWT_SECRET_KEY) < 32):
        raise RuntimeError("Production SECRET_KEY and JWT_SECRET_KEY must each contain at least 32 characters")

    _db_url = os.getenv("DATABASE_URL")
    if not _db_url:
        raise RuntimeError("DATABASE_URL is missing in environment variables")
    SQLALCHEMY_DATABASE_URI = normalize_database_url(_db_url)

    SQLALCHEMY_TRACK_MODIFICATIONS = False
    SQLALCHEMY_ENGINE_OPTIONS = {
        "pool_pre_ping": True,
        "pool_recycle": 300,
    }
    MAX_CONTENT_LENGTH = int(os.getenv("MAX_CONTENT_LENGTH_MB", "150")) * 1024 * 1024
    PORT = int(os.getenv("PORT", "5000"))
    TRUSTED_PROXY_HOPS = max(0, int(os.getenv("TRUSTED_PROXY_HOPS", "1")))
    JWT_EXPIRES_IN_DAYS = int(os.getenv("JWT_EXPIRES_IN_DAYS", "7"))

    _cors = os.getenv("CORS_ORIGINS")
    if not _cors:
        raise RuntimeError("CORS_ORIGINS is missing in environment variables")
    
    CORS_ORIGINS = [
        origin.strip()
        for origin in _cors.split(",")
        if origin.strip()
    ]
    GEMINI_API_KEY = os.getenv("GEMINI_API_KEY")
    GEMINI_MODEL = os.getenv("GEMINI_MODEL", "gemini-2.5-flash")
    MAX_VIDEO_UPLOAD_MB = int(os.getenv("MAX_VIDEO_UPLOAD_MB", "150"))
    MAX_VIDEO_DURATION_SECONDS = int(os.getenv("MAX_VIDEO_DURATION_SECONDS", "180"))
    FFMPEG_BINARY = os.getenv("FFMPEG_BINARY", "ffmpeg")
    FFPROBE_BINARY = os.getenv("FFPROBE_BINARY", "ffprobe")
    UPLOAD_FOLDER = BASE_DIR / "static" / "uploads"
    AVATAR_FOLDER = UPLOAD_FOLDER / "avatars"
    POST_FOLDER = UPLOAD_FOLDER / "posts"
    STORY_FOLDER = UPLOAD_FOLDER / "stories"
    VIDEO_FOLDER = BASE_DIR / "static" / "videos"
    REEL_VIDEO_FOLDER = VIDEO_FOLDER / "reels"
    VIDEO_THUMBNAIL_FOLDER = VIDEO_FOLDER / "thumbnails"
    VIDEO_TEMP_FOLDER = VIDEO_FOLDER / "tmp"
    MEDIA_URL_MAX_AGE_SECONDS = int(os.getenv("MEDIA_URL_MAX_AGE_SECONDS", "300"))
    CLOUDINARY_CLOUD_NAME = (os.getenv("CLOUDINARY_CLOUD_NAME") or "").strip()
    CLOUDINARY_API_KEY = (os.getenv("CLOUDINARY_API_KEY") or "").strip()
    CLOUDINARY_API_SECRET = (os.getenv("CLOUDINARY_API_SECRET") or "").strip()
    PUBLIC_SITE_URL = os.getenv("PUBLIC_SITE_URL", "https://neurality.in").rstrip("/")
    TURNSTILE_SECRET_KEY = os.getenv("TURNSTILE_SECRET_KEY")
    INTERNAL_API_SECRET = os.getenv("INTERNAL_API_SECRET", "")
    
    # ── Resend Email Config ──
    ENABLE_REAL_EMAILS = os.getenv("ENABLE_REAL_EMAILS", "true").lower() == "true"
    RESEND_API_KEY = os.getenv("RESEND_API_KEY")
    RESEND_FROM_EMAIL = os.getenv("RESEND_FROM_EMAIL")
    SUPPORT_EMAIL = os.getenv("SUPPORT_EMAIL", "support@neurality.in")

    # ── Twilio SMS Config ──
    TWILIO_ACCOUNT_SID = os.getenv("TWILIO_ACCOUNT_SID")
    TWILIO_AUTH_TOKEN = os.getenv("TWILIO_AUTH_TOKEN")
    TWILIO_PHONE_NUMBER = os.getenv("TWILIO_PHONE_NUMBER")
    ENABLE_REAL_SMS = os.getenv("ENABLE_REAL_SMS", "false").lower() == "true"

    # ── WebAuthn / Passkey Config ──
    WEBAUTHN_RP_ID = (os.getenv("WEBAUTHN_RP_ID") or ("" if ENVIRONMENT == "production" else "localhost")).strip()
    WEBAUTHN_RP_NAME = os.getenv("WEBAUTHN_RP_NAME", "Neurality").strip() or "Neurality"
    _webauthn_origins_raw = os.getenv("WEBAUTHN_ORIGINS") or os.getenv("WEBAUTHN_ORIGIN") or ""
    WEBAUTHN_ORIGINS = [
        o.strip().rstrip("/")
        for o in _webauthn_origins_raw.split(",")
        if o.strip()
    ] or ([] if ENVIRONMENT == "production" else CORS_ORIGINS)
    WEBAUTHN_CHALLENGE_TTL_SECONDS = max(60, int(os.getenv("WEBAUTHN_CHALLENGE_TTL_SECONDS", "300")))
