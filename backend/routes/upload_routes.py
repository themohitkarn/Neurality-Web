from flask import Blueprint, request, jsonify, g, current_app
from extensions import db, limiter
from utils.jwt_helper import token_required
from utils.image_handler import save_uploaded_image, build_media_url
from utils.media_storage import MediaStorageError
from models.media_asset import MediaAsset

upload_bp = Blueprint("upload", __name__)

ALLOWED_EXTENSIONS = {
    # Images
    'png', 'jpg', 'jpeg', 'gif', 'webp',
    # Videos
    'mp4', 'mov', 'mpeg', 'avi', 'webm',
    # Audio
    'mp3', 'wav', 'm4a', 'ogg',
    # Docs
    'pdf', 'txt', 'doc', 'docx'
}

def allowed_file(filename):
    return '.' in filename and filename.rsplit('.', 1)[1].lower() in ALLOWED_EXTENSIONS

@upload_bp.route("/api/upload", methods=["POST"])
@limiter.limit("15 per minute")
@token_required
def upload_file():
    file = request.files.get("file")

    if not file:
        return jsonify({
            "success": False,
            "message": "No file uploaded"
        }), 400

    filename = file.filename
    if not filename or not allowed_file(filename):
        return jsonify({
            "success": False,
            "message": "File type not allowed."
        }), 400

    try:
        path = save_uploaded_image(file, category="uploads", access_mode="authenticated")
        db.session.add(MediaAsset(media_key=path, owner_id=g.current_user.id))
        db.session.commit()
        return jsonify({
            "success": True,
            "url": build_media_url(path),
            "path": path
        })
    except ValueError as exc:
        db.session.rollback()
        return jsonify({
            "success": False,
            "message": str(exc)
        }), 400
    except MediaStorageError:
        db.session.rollback()
        raise
    except Exception:
        db.session.rollback()
        current_app.logger.error("Media upload failed.")
        return jsonify({"success": False, "message": "An error occurred while uploading file."}), 500
