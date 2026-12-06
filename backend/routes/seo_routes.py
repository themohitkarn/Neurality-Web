import re
from datetime import datetime
from urllib.parse import quote

from flask import Blueprint, Response, current_app, jsonify, request
from sqlalchemy import func

from extensions import db
from models.post import Post
from models.user import User

seo_bp = Blueprint("seo", __name__)
SITEMAP_LIMIT = 50_000


def _site_url():
    return current_app.config.get("PUBLIC_SITE_URL") or "https://neurality.in"


@seo_bp.get("/meta")
def get_public_meta():
    path = (request.args.get("path") or "/")[:300]
    profile_match = re.fullmatch(r"/profile/(\d+)/?", path)
    post_match = re.fullmatch(r"/post/(\d+)/?", path)
    base = _site_url().rstrip("/")
    if profile_match:
        user = db.session.get(User, int(profile_match.group(1)))
        if not user or user.is_private:
            return jsonify({"error": "not_found"}), 404
        canonical = f"{base}/profile/{user.id}"
        description = (user.bio or f"See {user.username}'s public profile on Neurality.")[:180]
        return jsonify({"title": f"{user.full_name or user.username} (@{user.username}) | Neurality", "description": description,
                        "canonical": canonical, "image": user.profile_pic if str(user.profile_pic or "").startswith("https://") else f"{base}/icon-512.png",
                        "json_ld": {"@context": "https://schema.org", "@type": "ProfilePage", "name": user.full_name or user.username,
                                    "url": canonical, "description": description, "mainEntity": {"@type": "Person", "name": user.full_name or user.username, "alternateName": user.username}}})
    if post_match:
        post = db.session.get(Post, int(post_match.group(1)))
        if not post or post.author.is_private:
            return jsonify({"error": "not_found"}), 404
        canonical = f"{base}/post/{post.id}"
        description = (post.caption or f"A public post by {post.author.username} on Neurality.")[:180]
        return jsonify({"title": f"Post by {post.author.username} | Neurality", "description": description,
                        "canonical": canonical, "image": f"{base}/api/media/{quote(str(post.image_path), safe='/')}" if post.image_path else f"{base}/icon-512.png",
                        "json_ld": {"@context": "https://schema.org", "@type": "SocialMediaPosting", "headline": description,
                                    "datePublished": post.created_at.isoformat(), "url": canonical,
                                    "author": {"@type": "Person", "name": post.author.username}}})
    if path not in {"/", "/welcome"}:
        return jsonify({"error": "not_found"}), 404
    canonical = f"{base}/"
    return jsonify({"title": "Neurality — a more thoughtful social network", "description": "Share moments, discover creators, and connect with your community on Neurality.",
                    "canonical": canonical, "image": f"{base}/icon-512.png",
                    "json_ld": {"@context": "https://schema.org", "@type": "WebSite", "name": "Neurality", "url": canonical}})


@seo_bp.get("/sitemap.xml")
def sitemap_index():
    base = _site_url().rstrip("/")
    profiles = User.query.filter_by(is_private=False).count()
    posts = Post.query.join(User, Post.user_id == User.id).filter(User.is_private.is_(False)).count()
    entries = []
    for kind, count in (("profiles", profiles), ("posts", posts)):
        for page in range(max(1, (count + SITEMAP_LIMIT - 1) // SITEMAP_LIMIT)):
            entries.append(f"<sitemap><loc>{base}/sitemap-{kind}-{page + 1}.xml</loc></sitemap>")
    xml = '<?xml version="1.0" encoding="UTF-8"?><sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">' + "".join(entries) + "</sitemapindex>"
    return Response(xml, mimetype="application/xml", headers={"Cache-Control": "public, max-age=300"})


@seo_bp.get("/sitemap-<kind>-<int:page>.xml")
def sitemap_page(kind, page):
    if kind not in {"profiles", "posts"} or page < 1:
        return Response("Not found", status=404)
    offset = (page - 1) * SITEMAP_LIMIT
    base = _site_url().rstrip("/")
    if kind == "profiles":
        rows = User.query.filter_by(is_private=False).order_by(User.id.asc()).offset(offset).limit(SITEMAP_LIMIT).all()
        locations = (f"{base}/profile/{user.id}" for user in rows)
    else:
        rows = (Post.query.join(User, Post.user_id == User.id).filter(User.is_private.is_(False))
                .order_by(Post.id.asc()).offset(offset).limit(SITEMAP_LIMIT).all())
        locations = (f"{base}/post/{post.id}" for post in rows)
    items = "".join(f"<url><loc>{loc}</loc></url>" for loc in locations)
    xml = '<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">' + items + "</urlset>"
    return Response(xml, mimetype="application/xml", headers={"Cache-Control": "public, max-age=300"})
