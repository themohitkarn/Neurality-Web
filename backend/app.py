from dotenv import load_dotenv

load_dotenv()

import os

from flask import Flask, jsonify, request
from werkzeug.exceptions import RequestEntityTooLarge
from werkzeug.middleware.proxy_fix import ProxyFix
from cloudinary_config import *
from routes.upload_routes import upload_bp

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
)

from utils.image_handler import ensure_upload_structure
from utils.video_handler import ensure_video_structure


def create_app(config_class=Config):
    app = Flask(__name__, static_folder="static", static_url_path="/static")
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
        response.headers['X-Frame-Options'] = 'DENY'
        response.headers['X-Content-Type-Options'] = 'nosniff'
        response.headers['Referrer-Policy'] = 'strict-origin-when-cross-origin'
        response.headers['Permissions-Policy'] = 'camera=(), microphone=(), geolocation=()'
        if request.is_secure or request.headers.get('X-Forwarded-Proto', '').lower() == 'https':
            response.headers['Strict-Transport-Security'] = 'max-age=31536000; includeSubDomains'
        response.headers['Content-Security-Policy'] = (
            "default-src 'self'; "
            "img-src 'self' https://res.cloudinary.com data: blob:; "
            "media-src 'self' https://res.cloudinary.com blob:; "
            "font-src 'self' https://fonts.gstatic.com; "
            "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; "
            "connect-src 'self' https://*.onrender.com wss://*.onrender.com"
        )
        if request.path.startswith('/api/'):
            response.headers['Cache-Control'] = 'no-store, no-cache, must-revalidate, max-age=0'
        return response

    socketio.init_app(
        app,
        cors_allowed_origins=origins,
    )

    ensure_upload_structure(app)
    ensure_video_structure(app)

    # register_chat_socket_handlers(socketio)
    app.register_blueprint(upload_bp)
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
    app.register_blueprint(highlight_bp, url_prefix="/api/highlights")
    app.register_blueprint(admin_bp, url_prefix="/api/admin")
    app.register_blueprint(share_bp, url_prefix="/api/share")
    app.register_blueprint(system_bp, url_prefix="/api/system")

    with app.app_context():
        # Schema is managed by Prisma, but we ensure all tables (including social hidden_contents) are created.
        db.create_all()
        if db.engine.name != "sqlite":
            try:
                db.session.execute(db.text("ALTER TABLE users ADD COLUMN IF NOT EXISTS theme_metadata TEXT;"))
                db.session.commit()
            except Exception as e:
                db.session.rollback()
                app.logger.error(f"Error altering table users to add theme_metadata: {e}")
                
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
                app.logger.error(f"Error altering table device_sessions to add refresh_token: {e}")

            try:
                # Drop legacy unique email constraint if it exists (supporting multi-account / OAuth users)
                db.session.execute(db.text("ALTER TABLE users DROP CONSTRAINT IF EXISTS users_email_key;"))
                db.session.commit()
            except Exception as e:
                db.session.rollback()
                app.logger.error(f"Error dropping users_email_key constraint: {e}")

    @app.route("/")
    def root():
        return {"status": "ok", "service": "Neurality API"}, 200

    @app.get("/api/health")
    @app.get("/health")
    def health_check():
        return jsonify({"status": "ok", "service": "Neurality API"})


    @app.errorhandler(RequestEntityTooLarge)
    def handle_large_file(_error):
        max_mb = app.config["MAX_CONTENT_LENGTH"] // (1024 * 1024)
        return jsonify({"message": f"File is too large. Maximum size is {max_mb}MB."}), 413

    @app.errorhandler(Exception)
    def handle_global_exception(exc):
        from werkzeug.exceptions import HTTPException
        if isinstance(exc, HTTPException):
            return exc
        # Log the complete traceback on the server side
        app.logger.error("Unhandled request error.")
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
