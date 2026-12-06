from datetime import datetime

from extensions import db


class MediaAsset(db.Model):
    """Local upload metadata used to enforce owner and conversation access."""
    __tablename__ = "media_assets"

    id = db.Column(db.Integer, primary_key=True)
    media_key = db.Column(db.String(500), nullable=False, unique=True, index=True)
    owner_id = db.Column(db.Integer, db.ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True)
    conversation_id = db.Column(db.String(64), nullable=True, index=True)
    created_at = db.Column(db.DateTime, nullable=False, default=datetime.utcnow, index=True)

    owner = db.relationship("User", backref=db.backref("media_assets", lazy="dynamic", cascade="all, delete-orphan"))
