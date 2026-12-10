from dotenv import load_dotenv

load_dotenv()

import os
import json
import logging
import re
import uuid
from datetime import datetime, timezone

from flask import Flask, g, jsonify, request
from werkzeug.exceptions import RequestEntityTooLarge
from werkzeug.middleware.proxy_fix import ProxyFix
from redis.exceptions import RedisError
from limits.errors import StorageError
from sqlalchemy.exc import SQLAlchemyError
from cloudinary_config import *
from routes.upload_routes import upload_bp
from routes.seo_routes import seo_bp

from config import Config
from extensions import bcrypt, cors, db, socketio, limiter
from flask_cors import CORS
from models import Comment, FollowRequest, MessageRequest, Post, Story, User
from routes import (
    admin_bp,
    ai_bp,
    auth_bp,
    chat_request_bp,
    comment_bp,
    follow_bp,
    highlight_bp,
    notification_bp,
    post_bp,
    reel_bp,
    relationship_bp,
    share_bp,
    social_bp,
    story_bp,
    user_bp,
    system_bp,
    app_lock_bp,
)

from utils.image_handler import ensure_upload_structure
from utils.video_handler import ensure_video_structure
from utils.media_storage import MediaStorageError, is_cloudinary_configured


class JsonLogFormatter(logging.Formatter):
    _email = re.compile(r"\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b", re.IGNORECASE)
    _bearer = re.compile(r"(?i)\bBearer\s+[A-Za-z0-9._~+/-]+=*")
    _jwt = re.compile(r"\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}(?:\.[A-Za-z0-9_-]*)?\b")
    _url_credentials = re.compile(r"(?i)(\b[a-z][a-z0-9+.-]*://)[^/@\s:]+:[^/@\s]+@")
    _known_secret = re.compile(r"\b(?:sk_(?:live|test)_[A-Za-z0-9]{12,}|sk-[A-Za-z0-9]{20,}|gh[pousr]_[A-Za-z0-9]{20,}|AIza[A-Za-z0-9_-]{20,}|xox[baprs]-[A-Za-z0-9-]{12,})\b")
    _sensitive_assignment = re.compile(
        r"""(?i)(\b(?:[A-Z0-9_]*(?:password|passwd|token|secret|api[_-]?key|authorization|otp|captcha[_-]?token|database[_-]?url|redis[_-]?url|dsn|credential|private[_-]?key|cookie)[A-Z0-9_]*|refresh[_-]?token|access[_-]?token)\b["']?\s*[:=]\s*)(?:"[^"]*"|'[^']*'|[^\s,}\]]+)"""
    )

    @classmethod
    def _redact(cls, value):
        value = str(value)
        value = cls._email.sub("[REDACTED_EMAIL]", value)
        value = cls._bearer.sub("Bearer [REDACTED]", value)
        value = cls._jwt.sub("[REDACTED_TOKEN]", value)
        value = cls._known_secret.sub("[REDACTED_SECRET]", value)
        value = cls._url_credentials.sub(r"\1[REDACTED]@", value)
        return cls._sensitive_assignment.sub(r"\1[REDACTED]", value)

    def format(self, record):
        payload = {"timestamp": datetime.now(timezone.utc).isoformat(), "level": record.levelname,
                   "logger": record.name, "message": self._redact(record.getMessage())}
        request_id = getattr(record, "request_id", None)
        if request_id:
            payload["request_id"] = request_id
        if record.exc_info:
            exc_type, exc_value, _ = record.exc_info
            payload["exception_type"] = exc_type.__name__
            payload["exception_message"] = self._redact(exc_value)
            payload["traceback"] = self._redact(self.formatException(record.exc_info))
        return json.dumps(payload, ensure_ascii=False)


def _init_error_reporting():
    dsn = os.getenv("SENTRY_DSN")
    if not dsn:
        return
    try:
        import sentry_sdk
        from sentry_sdk.integrations.flask import FlaskIntegration
        def scrub_sensitive_request(event, _hint):
            request_data = event.get("request") or {}
            url = request_data.get("url")
            if url:
                from urllib.parse import urlsplit, urlunsplit
                parsed = urlsplit(url)
                request_data["url"] = urlunsplit((parsed.scheme, parsed.netloc, parsed.path, "", ""))
            request_data.pop("query_string", None)
            request_data.pop("data", None)
            request_data.pop("cookies", None)
            headers = request_data.get("headers") or {}
            request_data["headers"] = {key: value for key, value in headers.items()
                                        if key.lower() not in {"authorization", "cookie", "set-cookie", "x-api-key"}}
            event["request"] = request_data
            return event

        sentry_sdk.init(dsn=dsn, integrations=[FlaskIntegration()], send_default_pii=False,
                        before_send=scrub_sensitive_request,
                        traces_sample_rate=float(os.getenv("SENTRY_TRACES_SAMPLE_RATE", "0")))
    except ImportError:
        logging.getLogger(__name__).error("Sentry DSN is configured but sentry-sdk is unavailable.")


_init_error_reporting()


def create_app(config_class=Config):
    # User media is served only through the authorization-aware media blueprint.
    app = Flask(__name__, static_folder=None)
    handler = logging.StreamHandler()
    handler.setFormatter(JsonLogFormatter())
    app.logger.handlers[:] = [handler]
    app.logger.setLevel(logging.INFO)
    app.url_map.strict_slashes = False
    if isinstance(config_class, type) or hasattr(config_class, "__dict__"):
        app.config.from_object(config_class)
    else:
        app.config.from_object(Config)

    proxy_hops = app.config.get("TRUSTED_PROXY_HOPS", 0)
    if proxy_hops:
        app.wsgi_app = ProxyFix(app.wsgi_app, x_for=proxy_hops, x_proto=proxy_hops)

    db.init_app(app)
    bcrypt.init_app(app)
    limiter.init_app(app)

    # Use strictly the origins defined in Config (which validates the env var)
    origins = app.config["CORS_ORIGINS"]

    CORS(
        app,
        resources={r"/api/*": {"origins": origins}},
        supports_credentials=True,
        allow_headers=["Content-Type", "Authorization", "X-Requested-With"],
    )

 
    @app.before_request
    def handle_preflight_and_log():
        g.request_id = str(uuid.uuid4())
        
        if request.method == "OPTIONS":
            response = jsonify({"status": "ok"})
            origin = request.headers.get("Origin")

            if origin in origins:
                response.headers.add("Access-Control-Allow-Origin", origin)
            response.headers.add("Access-Control-Allow-Headers", "Content-Type,Authorization,X-Requested-With")
            response.headers.add("Access-Control-Allow-Methods", "GET,POST,PUT,PATCH,DELETE,OPTIONS")
            response.headers.add("Access-Control-Allow-Credentials", "true")
            return response, 200

        if app.debug:
            app.logger.debug('Request: %s %s', request.method, request.path)

    @app.after_request
    def add_security_headers(response):
        response.headers["X-Request-ID"] = getattr(g, "request_id", "")
        response.headers['X-Frame-Options'] = 'DENY'
        response.headers['X-Content-Type-Options'] = 'nosniff'
        response.headers['Referrer-Policy'] = 'strict-origin-when-cross-origin'
        response.headers['Permissions-Policy'] = 'camera=(), microphone=(), geolocation=()'
        if request.is_secure or request.headers.get('X-Forwarded-Proto', '').lower() == 'https':
            response.headers['Strict-Transport-Security'] = 'max-age=31536000; includeSubDomains'
        response.headers['Content-Security-Policy'] = (
            "default-src 'self'; "
            "script-src 'self' 'unsafe-inline' https://challenges.cloudflare.com; "
            "frame-src https://challenges.cloudflare.com; "
            "img-src 'self' https://res.cloudinary.com data: blob:; "
            "media-src 'self' https://res.cloudinary.com blob:; "
            "font-src 'self' https://fonts.gstatic.com; "
            "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; "
            "connect-src 'self' https://*.onrender.com wss://*.onrender.com https://challenges.cloudflare.com"
        )
        if request.path.startswith('/api/'):
            response.headers['Cache-Control'] = 'no-store, no-cache, must-revalidate, max-age=0'
        return response

    socketio.init_app(
        app,
        cors_allowed_origins=origins,
    )

    if (
        (app.config.get("ENVIRONMENT") or "").lower() == "production"
        and not app.config.get("TESTING")
        and not is_cloudinary_configured(app.config)
    ):
        raise RuntimeError(
            "CLOUDINARY_CLOUD_NAME, CLOUDINARY_API_KEY, and CLOUDINARY_API_SECRET are required in production."
        )

    ensure_upload_structure(app)
    ensure_video_structure(app)

    # register_chat_socket_handlers(socketio)
    app.register_blueprint(upload_bp)
    from routes.media_routes import media_bp
    app.register_blueprint(media_bp, url_prefix="/api/media")
    app.register_blueprint(auth_bp, url_prefix="/api/auth")
    app.register_blueprint(ai_bp, url_prefix="/api/ai")
    app.register_blueprint(relationship_bp, url_prefix="/api")
    app.register_blueprint(user_bp, url_prefix="/api/user")
    app.register_blueprint(follow_bp, url_prefix="/api/follow")
    app.register_blueprint(post_bp, url_prefix="/api/posts")
    app.register_blueprint(reel_bp, url_prefix="/api/reels")
    app.register_blueprint(comment_bp, url_prefix="/api/comments")
    app.register_blueprint(story_bp, url_prefix="/api/stories")
    app.register_blueprint(notification_bp, url_prefix="/api/notifications")
    app.register_blueprint(chat_request_bp, url_prefix="/api/chat")
    app.register_blueprint(social_bp, url_prefix="/api/social")
    from routes.support_routes import support_bp
    app.register_blueprint(support_bp, url_prefix="/api/support")
    app.register_blueprint(app_lock_bp, url_prefix="/api/app-lock")
    app.register_blueprint(highlight_bp, url_prefix="/api/highlights")
    app.register_blueprint(admin_bp, url_prefix="/api/admin")
    app.register_blueprint(share_bp, url_prefix="/api/share")
    app.register_blueprint(system_bp, url_prefix="/api/system")
    app.register_blueprint(seo_bp, url_prefix="/api/seo")

    with app.app_context():
        # Schema is managed by Prisma, but we ensure all tables (including social hidden_contents) are created.
        db.create_all()
        if db.engine.name != "sqlite":
            try:
                db.session.execute(db.text("ALTER TABLE users ADD COLUMN IF NOT EXISTS theme_metadata TEXT;"))
                db.session.commit()
            except Exception as e:
                db.session.rollback()
                app.logger.error("Database compatibility migration failed for users.theme_metadata.")
                
            try:
                # PostgreSQL column type alter for SHA256 hashed OTPs
                db.session.execute(db.text("ALTER TABLE otp_verifications ALTER COLUMN otp TYPE VARCHAR(64);"))
                db.session.commit()
            except Exception as e:
                db.session.rollback()
                try:
                    # MySQL style fallback
                    db.session.execute(db.text("ALTER TABLE otp_verifications MODIFY COLUMN otp VARCHAR(64);"))
                    db.session.commit()
                except Exception:
                    db.session.rollback()

            try:
                # Add rotating refresh token column to device sessions
                db.session.execute(db.text("ALTER TABLE device_sessions ADD COLUMN IF NOT EXISTS refresh_token VARCHAR(255);"))
                db.session.commit()
            except Exception as e:
                db.session.rollback()
                app.logger.error("Database compatibility migration failed for device_sessions.refresh_token.")

            try:
                db.session.execute(db.text("ALTER TABLE users ADD COLUMN IF NOT EXISTS interests TEXT;"))
                db.session.commit()
            except Exception:
                db.session.rollback()
                app.logger.error("Database compatibility migration failed for users.interests.")

            try:
                # Drop legacy unique email constraint if it exists (supporting multi-account / OAuth users)
                db.session.execute(db.text("ALTER TABLE users DROP CONSTRAINT IF EXISTS users_email_key;"))
                db.session.commit()
            except Exception as e:
                db.session.rollback()
                app.logger.error("Legacy email constraint cleanup failed.")

    @app.route("/")
    def root():
        return {"status": "ok", "service": "Neurality API"}, 200

    @app.get("/api/health")
    @app.get("/health")
    def health_check():
        try:
            db.session.execute(db.text("SELECT 1"))
            return jsonify({"status": "ok", "service": "Neurality API", "checks": {"database": "ok"}}), 200
        except Exception:
            db.session.rollback()
            app.logger.error("Health check database probe failed.")
            return jsonify({"status": "degraded", "service": "Neurality API"}), 503


    @app.errorhandler(RequestEntityTooLarge)
    def handle_large_file(_error):
        max_mb = app.config["MAX_CONTENT_LENGTH"] // (1024 * 1024)
        return jsonify({"message": f"File is too large. Maximum size is {max_mb}MB."}), 413

    @app.errorhandler(Exception)
    def handle_global_exception(exc):
        from werkzeug.exceptions import HTTPException
        if isinstance(exc, HTTPException):
            return exc
        request_id = getattr(g, "request_id", "unavailable")
        app.logger.exception(
            "Unhandled request error.",
            extra={"request_id": request_id},
        )
        if isinstance(exc, (SQLAlchemyError, RedisError, StorageError, MediaStorageError)):
            return jsonify({"message": "A required service is temporarily unavailable. Please try again."}), 503
        from utils.turnstile import TurnstileUnavailable
        if isinstance(exc, TurnstileUnavailable):
            return jsonify({"message": "Security verification is temporarily unavailable. Please try again."}), 503
        # If in debug mode, raise it so standard debugger/terminal output is active
        if app.debug:
            raise exc
        return jsonify({"message": "Internal server error"}), 500

    return app


app = create_app()


if __name__ == "__main__":
    socketio.run(
        app,
        host="0.0.0.0",
        port=app.config["PORT"],
        debug=False,
        use_reloader=False,
        allow_unsafe_werkzeug=True,
    )
