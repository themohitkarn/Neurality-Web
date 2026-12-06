from datetime import datetime

from extensions import db
from models.associations import post_likes
from utils.image_handler import build_media_url


class Post(db.Model):
    __tablename__ = "posts"

    id = db.Column(db.Integer, primary_key=True)
    user_id = db.Column(db.Integer, db.ForeignKey("users.id"), nullable=False, index=True)
    image_path = db.Column(db.String(255), nullable=False)
    media_type = db.Column(db.String(50), nullable=False, default="image")
    width = db.Column(db.Integer, nullable=True)
    height = db.Column(db.Integer, nullable=True)
    aspect_ratio = db.Column(db.String(20), nullable=True)
    orientation = db.Column(db.String(20), nullable=True)
    audio_path = db.Column(db.String(255), nullable=True)
    is_muted = db.Column(db.Boolean, default=False)
    caption = db.Column(db.String(500), nullable=True)
    created_at = db.Column(db.DateTime, nullable=False, default=datetime.utcnow, index=True)

    author = db.relationship("User", back_populates="posts")
    comments = db.relationship(
        "Comment",
        back_populates="post",
        lazy="dynamic",
        cascade="all, delete-orphan",
    )
    liked_by = db.relationship(
        "User",
        secondary=post_likes,
        back_populates="liked_posts",
        lazy="dynamic",
    )
    reposted_by = db.relationship(
        "User",
        secondary="post_reposts",
        back_populates="reposted_posts",
        lazy="dynamic",
    )

    def to_dict(self, current_user_id=None, include_comments=True, prefetched=None):
        from models.comment import Comment
        from models.user import User

        # Build carousel: if post has carousel_images, include them. Otherwise use the single image_path.
        carousel = []
        if prefetched is not None:
            carousel = prefetched.get("carousel", {}).get(self.id, [])
        elif hasattr(self, 'carousel_images') and self.carousel_images.count() > 0:
            carousel = [img.to_dict() for img in self.carousel_images.order_by("position").limit(10).all()]
        stats = (prefetched or {}).get("stats", {}).get(self.id, {})

        payload = {
            "id": self.id,
            "caption": self.caption or "",
            "image_url": build_media_url(self.image_path),
            "audio_url": build_media_url(self.audio_path) if self.audio_path else None,
            "media_type": self.media_type,
            "width": self.width,
            "height": self.height,
            "aspect_ratio": self.aspect_ratio,
            "orientation": self.orientation,
            "has_audio": bool(self.audio_path),
            "is_muted": self.is_muted,
            "carousel_images": carousel,
            "is_carousel": len(carousel) > 0,
            "created_at": self.created_at.isoformat(),
            "likes_count": stats["likes_count"] if "likes_count" in stats else self.liked_by.count(),
            "comments_count": stats["comments_count"] if "comments_count" in stats else self.comments.count(),
            "is_saved": False,
            "is_pinned": False,
            "is_reposted": False,
            "reposts_count": stats["reposts_count"] if "reposts_count" in stats else self.reposted_by.count(),
            "author": self.author.to_dict(viewer_id=current_user_id, include_email=False),
        }

        if current_user_id:
            payload["is_liked"] = stats["is_liked"] if "is_liked" in stats else self.liked_by.filter(User.id == current_user_id).count() > 0
            payload["is_reposted"] = stats["is_reposted"] if "is_reposted" in stats else self.reposted_by.filter(User.id == current_user_id).count() > 0

            from models.social import SavedPost, PinnedPost
            payload["is_saved"] = stats["is_saved"] if "is_saved" in stats else SavedPost.query.filter_by(user_id=current_user_id, post_id=self.id).count() > 0
            payload["is_pinned"] = stats["is_pinned"] if "is_pinned" in stats else PinnedPost.query.filter_by(user_id=current_user_id, post_id=self.id).count() > 0

        if include_comments:
            payload["comments"] = [
                comment.to_dict(current_user_id=current_user_id)
                for comment in self.comments.order_by(Comment.created_at.asc()).limit(20).all()
            ]

        return payload


def serialize_posts(posts, current_user_id=None, include_comments=False):
    """Serialize a post page using batched aggregates and carousel loading."""
    if not posts:
        return []
    from sqlalchemy import func
    from extensions import db
    from models.associations import followers, post_likes, post_reposts
    from models.comment import Comment
    from models.reel import Reel
    from models.social import PinnedPost, PostImage, SavedPost
    from models.user import User

    ids = [post.id for post in posts]
    stats = {post_id: {"likes_count": 0, "comments_count": 0, "reposts_count": 0,
                       "is_liked": False, "is_reposted": False, "is_saved": False, "is_pinned": False}
             for post_id in ids}
    for table, key in ((post_likes, "likes_count"), (post_reposts, "reposts_count")):
        rows = db.session.query(table.c.post_id, func.count()).filter(table.c.post_id.in_(ids)).group_by(table.c.post_id).all()
        for post_id, count in rows:
            stats[post_id][key] = count
    rows = db.session.query(Comment.post_id, func.count()).filter(Comment.post_id.in_(ids)).group_by(Comment.post_id).all()
    for post_id, count in rows:
        stats[post_id]["comments_count"] = count
    if current_user_id:
        for table, key in ((post_likes, "is_liked"), (post_reposts, "is_reposted")):
            rows = db.session.query(table.c.post_id).filter(table.c.user_id == current_user_id, table.c.post_id.in_(ids)).all()
            for (post_id,) in rows:
                stats[post_id][key] = True
        for model, key in ((SavedPost, "is_saved"), (PinnedPost, "is_pinned")):
            rows = db.session.query(model.post_id).filter(model.user_id == current_user_id, model.post_id.in_(ids)).all()
            for (post_id,) in rows:
                if post_id in stats:
                    stats[post_id][key] = True

    carousel = {}
    ranked_images = db.session.query(
        PostImage.id.label("image_id"),
        func.row_number().over(partition_by=PostImage.post_id, order_by=PostImage.position.asc()).label("rank"),
    ).filter(PostImage.post_id.in_(ids)).subquery()
    images = (PostImage.query.join(ranked_images, PostImage.id == ranked_images.c.image_id)
              .filter(ranked_images.c.rank <= 10).order_by(PostImage.position.asc()).all())
    for image in images:
        entries = carousel.setdefault(image.post_id, [])
        if len(entries) < 10:
            entries.append(image.to_dict())

    author_ids = {post.user_id for post in posts}
    follower_counts = dict(db.session.query(followers.c.followed_id, func.count()).filter(followers.c.followed_id.in_(author_ids)).group_by(followers.c.followed_id).all())
    following_counts = dict(db.session.query(followers.c.follower_id, func.count()).filter(followers.c.follower_id.in_(author_ids)).group_by(followers.c.follower_id).all())
    post_counts = dict(db.session.query(Post.user_id, func.count()).filter(Post.user_id.in_(author_ids)).group_by(Post.user_id).all())
    reel_counts = dict(db.session.query(Reel.user_id, func.count()).filter(Reel.user_id.in_(author_ids)).group_by(Reel.user_id).all())
    follow_edges = set()
    accepted_message_edges = set()
    if current_user_id:
        follow_edges = {row[0] for row in db.session.query(followers.c.followed_id).filter(followers.c.follower_id == current_user_id, followers.c.followed_id.in_(author_ids)).all()}
        from models.message_request import MessageRequest
        from sqlalchemy import and_, or_
        accepted_message_edges = {row[0] for row in db.session.query(MessageRequest.sender_id, MessageRequest.receiver_id)
                                  .filter(MessageRequest.status == "accepted", or_(
                                      and_(MessageRequest.sender_id == current_user_id, MessageRequest.receiver_id.in_(author_ids)),
                                      and_(MessageRequest.receiver_id == current_user_id, MessageRequest.sender_id.in_(author_ids)),
                                  )).all()}
    for post in posts:
        author = post.author
        author._followers_count = follower_counts.get(author.id, 0)
        author._following_count = following_counts.get(author.id, 0)
        author._posts_count = post_counts.get(author.id, 0) + reel_counts.get(author.id, 0)
        author._is_following = author.id in follow_edges
        author._can_message_from_viewer = (not author.is_private or author.id == current_user_id or
                                           author.id in follow_edges or any(author.id in edge for edge in accepted_message_edges))
    prefetch = {"stats": stats, "carousel": carousel}
    return [post.to_dict(current_user_id=current_user_id, include_comments=include_comments, prefetched=prefetch) for post in posts]
