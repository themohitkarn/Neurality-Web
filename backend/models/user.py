from datetime import datetime
from sqlalchemy import and_, event, or_

from extensions import bcrypt, db
from models.associations import followers, post_likes, reel_likes
from utils.image_handler import build_media_url


class User(db.Model):
    __tablename__ = "users"

    id = db.Column(db.Integer, primary_key=True)
    username = db.Column(db.String(50), unique=True, nullable=False, index=True)
    email = db.Column(db.String(120), unique=False, nullable=True, index=True)
    username_lower = db.Column(db.String(50), nullable=False)
    email_lower = db.Column(db.String(120), nullable=True)
    phone_number = db.Column(db.String(20), unique=False, nullable=True, index=True)
    password_hash = db.Column(db.String(255), nullable=False)
    setup_step = db.Column(db.Integer, nullable=False, default=1)
    full_name = db.Column(db.String(120), nullable=True)
    bio = db.Column(db.String(255), nullable=True)
    website = db.Column(db.String(255), nullable=True)
    location = db.Column(db.String(120), nullable=True)
    profile_pic = db.Column(db.String(255), nullable=True)
    theme_preference = db.Column(db.String(20), nullable=False, default="system")
    is_private = db.Column(db.Boolean, nullable=False, default=False)
    account_type = db.Column(db.String(20), nullable=False, default="personal")
    allow_message_requests = db.Column(db.Boolean, nullable=False, default=True)
    show_activity_status = db.Column(db.Boolean, nullable=False, default=True)
    email_notifications = db.Column(db.Boolean, nullable=False, default=True)
    push_notifications = db.Column(db.Boolean, nullable=False, default=True)
    autoplay_reels = db.Column(db.Boolean, nullable=False, default=True)
    reduce_data_usage = db.Column(db.Boolean, nullable=False, default=False)
    read_receipts_enabled = db.Column(db.Boolean, nullable=False, default=True)
    typing_indicators_enabled = db.Column(db.Boolean, nullable=False, default=True)
    # Enhanced features
    is_verified = db.Column(db.Boolean, nullable=False, default=False)
    is_admin = db.Column(db.Boolean, nullable=False, default=False)
    totp_secret = db.Column(db.String(32), nullable=True)
    two_factor_enabled = db.Column(db.Boolean, nullable=False, default=False)
    
    # Presence (Merged from user_presence)
    presence_status = db.Column(db.String(20), nullable=False, default="offline") # online, away, dnd, offline
    custom_status = db.Column(db.String(100), nullable=True)
    status_emoji = db.Column(db.String(20), nullable=True)
    last_active = db.Column(db.DateTime, nullable=True)
    
    # Security/Activity (Merged from user_security/presence)
    last_login = db.Column(db.DateTime, nullable=True)
    last_ip = db.Column(db.String(45), nullable=True)
    failed_login_attempts = db.Column(db.Integer, nullable=False, default=0)
    lockout_until = db.Column(db.DateTime, nullable=True)
    token_version = db.Column(db.Integer, nullable=False, default=1)
    app_lock_pin_hash = db.Column(db.String(255), nullable=True)
    app_lock_failed_attempts = db.Column(db.Integer, nullable=False, default=0)
    app_lock_lockout_count = db.Column(db.Integer, nullable=False, default=0)
    app_lock_lockout_until = db.Column(db.DateTime, nullable=True)
    
    # Granular privacy
    who_can_comment = db.Column(db.String(20), nullable=False, default="everyone")  # everyone, followers, nobody
    who_can_tag = db.Column(db.String(20), nullable=False, default="everyone")
    story_privacy = db.Column(db.String(20), nullable=False, default="everyone")  # everyone, followers, close_friends
    created_at = db.Column(db.DateTime, nullable=False, default=datetime.utcnow)
    fcm_token = db.Column(db.String(255), nullable=True)
    theme_metadata = db.Column(db.Text, nullable=True)
    interests = db.Column(db.Text, nullable=True)

    @staticmethod
    def _sync_normalized_identity(_mapper, _connection, user):
        user.username_lower = (user.username or "").lower()
        user.email_lower = user.email.lower() if user.email else None


    posts = db.relationship(
        "Post",
        back_populates="author",
        lazy="dynamic",
        cascade="all, delete-orphan",
    )
    comments = db.relationship(
        "Comment",
        back_populates="author",
        lazy="dynamic",
        cascade="all, delete-orphan",
    )
    stories = db.relationship(
        "Story",
        back_populates="author",
        lazy="dynamic",
        cascade="all, delete-orphan",
    )
    reels = db.relationship(
        "Reel",
        back_populates="author",
        lazy="dynamic",
        cascade="all, delete-orphan",
    )
    following = db.relationship(
        "User",
        secondary=followers,
        primaryjoin=(followers.c.follower_id == id),
        secondaryjoin=(followers.c.followed_id == id),
        backref=db.backref("followers", lazy="dynamic"),
        lazy="dynamic",
    )
    liked_posts = db.relationship(
        "Post",
        secondary=post_likes,
        back_populates="liked_by",
        lazy="dynamic",
    )
    liked_reels = db.relationship(
        "Reel",
        secondary=reel_likes,
        back_populates="liked_by",
        lazy="dynamic",
    )
    reposted_posts = db.relationship(
        "Post",
        secondary="post_reposts",
        back_populates="reposted_by",
        lazy="dynamic",
    )
    reposted_reels = db.relationship(
        "Reel",
        secondary="reel_reposts",
        back_populates="reposted_by",
        lazy="dynamic",
    )

    def set_password(self, password):
        self.password_hash = bcrypt.generate_password_hash(password).decode("utf-8")

    def _interests_list(self):
        import json
        try:
            value = json.loads(self.interests or "[]")
            return value if isinstance(value, list) else []
        except (TypeError, ValueError):
            return []

    def check_password(self, password):
        return bcrypt.check_password_hash(self.password_hash, password)

    def is_followed_by(self, viewer_id):
        if not viewer_id:
            return False
        return self.followers.filter(User.id == viewer_id).count() > 0

    def can_view_profile(self, viewer_id):
        if not self.is_private or viewer_id == self.id:
            return True
        return self.is_followed_by(viewer_id)

    def can_receive_messages_from(self, viewer_id):
        if viewer_id == self.id:
            return True
        if not self.is_private:
            return True
        if self.is_followed_by(viewer_id):
            return True

        from models.message_request import MessageRequest
        from utils.chat_rules import REQUEST_ACCEPTED

        return (
            MessageRequest.query.filter(
                or_(
                    and_(MessageRequest.sender_id == viewer_id, MessageRequest.receiver_id == self.id),
                    and_(MessageRequest.sender_id == self.id, MessageRequest.receiver_id == viewer_id),
                ),
                MessageRequest.status == REQUEST_ACCEPTED,
            ).count()
            > 0
        )

    def to_dict(self, viewer_id=None, include_email=False, include_posts=False, include_settings=False):
        from models.post import Post
        from models.story import Story

        is_self = viewer_id == self.id
        is_following = getattr(self, "_is_following", False)
        if viewer_id and viewer_id != self.id and not hasattr(self, "_is_following"):
            is_following = self.is_followed_by(viewer_id)

        payload = {
            "id": self.id,
            "username": self.username,
            "full_name": self.full_name or "",
            "bio": self.bio or "",
            "website": self.website or "",
            "location": self.location or "",
            "profile_pic": build_media_url(self.profile_pic),
            "interests": self._interests_list(),
            "followers_count": getattr(self, '_followers_count', None) if getattr(self, '_followers_count', None) is not None else self.followers.count(),
            "following_count": getattr(self, '_following_count', None) if getattr(self, '_following_count', None) is not None else self.following.count(),
            "posts_count": getattr(self, '_posts_count', None) if getattr(self, '_posts_count', None) is not None else ((self.posts.count() if self.posts else 0) + (self.reels.count() if self.reels else 0)),
            "account_type": self.account_type or "personal",
            "created_at": self.created_at.isoformat(),
            "is_self": is_self,
            "is_following": is_following,
            "is_private": bool(self.is_private),
            "is_verified": bool(self.is_verified),
            "can_message": (self._can_message_from_viewer if hasattr(self, "_can_message_from_viewer") else self.can_receive_messages_from(viewer_id)) if viewer_id else bool(self.allow_message_requests),
        }

        # Staff status is private account metadata and is needed only by the signed-in user.
        if is_self:
            payload["is_admin"] = bool(self.is_admin)

        if include_email:
            payload["email"] = self.email
            payload["phone_number"] = self.phone_number

        if include_settings:
            import json
            meta = {}
            if self.theme_metadata:
                try:
                    meta = json.loads(self.theme_metadata)
                except Exception:
                    pass
            from models.webauthn_credential import WebAuthnCredential
            passkey_count = WebAuthnCredential.query.filter_by(user_id=self.id).count()
            locked_until = self.app_lock_lockout_until
            payload["settings"] = {
                "theme_preference": self.theme_preference or "system",
                "is_private": bool(self.is_private),
                "account_type": self.account_type or "personal",
                "allow_message_requests": bool(self.allow_message_requests),
                "show_activity_status": bool(self.show_activity_status),
                "email_notifications": bool(self.email_notifications),
                "push_notifications": bool(self.push_notifications),
                "autoplay_reels": bool(self.autoplay_reels),
                "reduce_data_usage": bool(self.reduce_data_usage),
                "read_receipts_enabled": bool(self.read_receipts_enabled),
                "typing_indicators_enabled": bool(self.typing_indicators_enabled),
                "who_can_comment": self.who_can_comment or "everyone",
                "who_can_tag": self.who_can_tag or "everyone",
                "story_privacy": self.story_privacy or "everyone",
                **meta,
                "app_lock_has_pin": bool(self.app_lock_pin_hash),
                "app_lock_passkey_count": passkey_count,
                "app_lock_locked_until": (
                    locked_until.isoformat() + "Z"
                    if locked_until and not locked_until.tzinfo
                    else (locked_until.isoformat() if locked_until else None)
                ),
            }
            payload["theme_preference"] = self.theme_preference or "system"

        if include_posts:
            can_view_posts = self.can_view_profile(viewer_id)
            payload["requires_follow"] = bool(self.is_private and not can_view_posts)
            payload["posts"] = []
            payload["stories"] = []

            if can_view_posts:
                from models.post import serialize_posts
                payload["posts"] = serialize_posts(
                    self.posts.order_by(Post.created_at.desc()).limit(50).all(),
                    current_user_id=viewer_id,
                    include_comments=False,
                )
                payload["stories"] = [
                    story.to_dict()
                    for story in self.stories.filter(Story.expires_at > datetime.utcnow())
                    .order_by(Story.created_at.desc())
                    .limit(50).all()
                ]

        return payload


event.listen(User, "before_insert", User._sync_normalized_identity)
event.listen(User, "before_update", User._sync_normalized_identity)
