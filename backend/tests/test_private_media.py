import io
import tempfile
import unittest
from datetime import datetime, timedelta
from pathlib import Path
from unittest.mock import MagicMock, patch
from urllib.parse import parse_qs, urlsplit

from PIL import Image
from flask import g

from app import create_app
from config import Config
from extensions import db
from models.media_asset import MediaAsset
from models.post import Post
from models.story import Story
from models.user import User
from scripts.migrate_local_media_to_cloudinary import migrate_local_media
from utils.image_handler import build_media_url, save_uploaded_image
from utils.jwt_helper import generate_token
from utils.media_storage import MediaStorageError, parse_cld_auth_ref
from utils.video_handler import process_uploaded_video
from werkzeug.datastructures import FileStorage


class PrivateMediaConfig(Config):
    TESTING = True
    SQLALCHEMY_DATABASE_URI = "sqlite:///:memory:"


def _make_jpeg_with_exif():
    img = Image.new("RGB", (8, 8), "purple")
    exif = Image.Exif()
    exif[0x010E] = "SensitiveCameraGPSNote"
    buf = io.BytesIO()
    img.save(buf, "JPEG", exif=exif.tobytes())
    buf.seek(0)
    return buf


class PrivateMediaTests(unittest.TestCase):
    def setUp(self):
        self.tempdir = tempfile.TemporaryDirectory()
        self.app = create_app(PrivateMediaConfig)
        self.app.config["UPLOAD_FOLDER"] = Path(self.tempdir.name)
        self.app.config["CLOUDINARY_CLOUD_NAME"] = ""
        self.app.config["CLOUDINARY_API_KEY"] = ""
        self.app.config["CLOUDINARY_API_SECRET"] = ""
        self.client = self.app.test_client()
        self.context = self.app.app_context()
        self.context.push()
        db.create_all()

        self.viewer = User(username="viewer", email="viewer@example.test", password_hash="x")
        self.owner = User(username="owner", email="owner@example.test", password_hash="x", is_private=True)
        self.user_a = User(username="media_user_a", email="a_media@example.test", password_hash="x")
        self.user_b = User(username="media_user_b", email="b_media@example.test", password_hash="x", is_private=True)
        db.session.add_all([self.viewer, self.owner, self.user_a, self.user_b])
        db.session.flush()

        self.media_key = "posts/owner-private.webp"
        db.session.add(Post(user_id=self.owner.id, image_path=self.media_key, caption="private"))
        db.session.commit()
        image_path = Path(self.app.config["UPLOAD_FOLDER"]) / self.media_key
        image_path.parent.mkdir(parents=True, exist_ok=True)
        Image.new("RGB", (2, 2), "purple").save(image_path, "WEBP")

    def tearDown(self):
        db.session.remove()
        db.drop_all()
        self.context.pop()
        self.tempdir.cleanup()

    def _url_as(self, user, media_key=None):
        with self.app.test_request_context("/"):
            g.current_user = user
            return build_media_url(media_key or self.media_key)

    def test_unapproved_user_cannot_fetch_private_media(self):
        response = self.client.get(self._url_as(self.viewer))
        self.assertEqual(response.status_code, 403)

    def test_uploads_are_not_served_by_the_public_static_route(self):
        response = self.client.get(f"/static/uploads/{self.media_key}")
        self.assertEqual(response.status_code, 404)

    def test_approved_follower_can_fetch_private_media(self):
        self.owner.followers.append(self.viewer)
        db.session.commit()
        response = self.client.get(self._url_as(self.viewer))
        self.assertEqual(response.status_code, 200)
        self.assertIn("no-store", response.headers["Cache-Control"])

    def test_production_fails_loudly_when_cloudinary_credentials_missing(self):
        self.app.config["ENVIRONMENT"] = "production"
        res = self.client.post(
            "/api/posts/create",
            data={"image": (_make_jpeg_with_exif(), "photo.jpg"), "caption": "prod fail test"},
            content_type="multipart/form-data",
            headers={"Authorization": f"Bearer {generate_token(self.user_a.id)}"},
        )
        self.assertEqual(res.status_code, 503)
        # Ensure nothing leaked onto local disk
        posts_dir = Path(self.app.config["UPLOAD_FOLDER"]) / "posts"
        written = [p.name for p in posts_dir.iterdir()] if posts_dir.exists() else []
        self.assertEqual(written, ["owner-private.webp"])

    def test_cloudinary_upload_strips_exif_uses_uuid_and_splits_public_vs_authenticated(self):
        self.app.config["CLOUDINARY_CLOUD_NAME"] = "demo-cloud"
        self.app.config["CLOUDINARY_API_KEY"] = "123456"
        self.app.config["CLOUDINARY_API_SECRET"] = "super-secret-value"

        uploaded_calls = []

        def fake_upload(file_obj, **opts):
            raw = file_obj.read() if hasattr(file_obj, "read") else b""
            uploaded_calls.append({"bytes": raw, "opts": opts})
            pub_id = opts["public_id"]
            if opts["type"] == "authenticated":
                return {"public_id": pub_id, "format": "webp"}
            return {
                "public_id": pub_id,
                "format": "webp",
                "secure_url": f"https://res.cloudinary.com/demo-cloud/image/upload/v1/{pub_id}.webp",
            }

        with patch("utils.media_storage.cloudinary.uploader.upload", side_effect=fake_upload):
            # 1. Public post -> normal CDN URL, UUID public_id, EXIF stripped
            pub_res = self.client.post(
                "/api/posts/create",
                data={"image": (_make_jpeg_with_exif(), "SensitiveName.jpg"), "caption": "public"},
                content_type="multipart/form-data",
                headers={"Authorization": f"Bearer {generate_token(self.user_a.id)}"},
            )
            self.assertEqual(pub_res.status_code, 201)
            pub_url = pub_res.get_json()["post"]["image_url"]
            self.assertTrue(pub_url.startswith("https://res.cloudinary.com/demo-cloud/image/upload/"))
            self.assertNotIn("SensitiveName", pub_url)
            self.assertEqual(uploaded_calls[-1]["opts"]["type"], "upload")
            self.assertNotIn(b"SensitiveCameraGPSNote", uploaded_calls[-1]["bytes"])

            # 2. Private account post -> type="authenticated", signed proxy URL
            priv_res = self.client.post(
                "/api/posts/create",
                data={"image": (_make_jpeg_with_exif(), "PrivatePhoto.jpg"), "caption": "followers only"},
                content_type="multipart/form-data",
                headers={"Authorization": f"Bearer {generate_token(self.user_b.id)}"},
            )
            self.assertEqual(priv_res.status_code, 201)
            self.assertEqual(uploaded_calls[-1]["opts"]["type"], "authenticated")
            priv_url = priv_res.get_json()["post"]["image_url"]
            self.assertIn("/api/media/cld-auth/image/webp/", priv_url)

            # 3. Story -> ALWAYS type="authenticated"
            story_res = self.client.post(
                "/api/stories/create",
                data={"image": (_make_jpeg_with_exif(), "MyStory.jpg")},
                content_type="multipart/form-data",
                headers={"Authorization": f"Bearer {generate_token(self.user_a.id)}"},
            )
            self.assertEqual(story_res.status_code, 201)
            self.assertEqual(uploaded_calls[-1]["opts"]["type"], "authenticated")

            # 4. Group avatar -> public Cloudinary upload via Flask endpoint
            grp_res = self.client.post(
                "/api/chat/group-avatar",
                data={"group_pic": (_make_jpeg_with_exif(), "group.jpg")},
                content_type="multipart/form-data",
                headers={"Authorization": f"Bearer {generate_token(self.user_a.id)}"},
            )
            self.assertEqual(grp_res.status_code, 201)
            self.assertIn("/neurality/groups/", grp_res.get_json()["url"])
            self.assertEqual(uploaded_calls[-1]["opts"]["type"], "upload")

    def test_user_a_cannot_fetch_user_b_private_cloudinary_media_and_follower_gets_short_lived_signed_url(self):
        self.app.config["CLOUDINARY_CLOUD_NAME"] = "demo-cloud"
        self.app.config["CLOUDINARY_API_KEY"] = "123456"
        self.app.config["CLOUDINARY_API_SECRET"] = "super-secret-value"

        priv_key = "cld-auth/image/webp/neurality/posts/abc123def456"
        priv_post = Post(user_id=self.user_b.id, image_path=priv_key, caption="secret post")
        story_key = "cld-auth/image/webp/neurality/stories/feedface1234"
        priv_story = Story(
            user_id=self.user_b.id,
            image_path=story_key,
            expires_at=datetime.utcnow() + timedelta(hours=6),
        )
        asset_key = "cld-auth/image/webp/neurality/uploads/uploadonly99"
        priv_asset = MediaAsset(media_key=asset_key, owner_id=self.user_b.id)
        db.session.add_all([priv_post, priv_story, priv_asset])
        db.session.commit()

        # Tampered/unapproved User A requests must fail 403 WITHOUT generating any Cloudinary signed URL
        with patch("routes.media_routes.generate_authenticated_signed_url") as mock_sign:
            res_post_a = self.client.get(self._url_as(self.user_a, priv_key))
            res_story_a = self.client.get(self._url_as(self.user_a, story_key))
            res_asset_a = self.client.get(self._url_as(self.user_a, asset_key))
            # Even stealing User B's token works for B only if _allowed allows B; stealing token won't let A request as A
            res_no_token = self.client.get(f"/api/media/{priv_key}")
            mock_sign.assert_not_called()

        self.assertEqual(res_post_a.status_code, 403)
        self.assertEqual(res_story_a.status_code, 403)
        self.assertEqual(res_asset_a.status_code, 403)
        self.assertEqual(res_no_token.status_code, 403)

        # User B approves User A as a follower -> now User A can fetch B's private post & story
        self.user_b.followers.append(self.user_a)
        db.session.commit()

        fake_upstream = MagicMock()
        fake_upstream.status_code = 200
        fake_upstream.headers = {"Content-Type": "image/webp"}
        fake_upstream.iter_content.return_value = [b"RIFFWEBPBYTES"]

        captured_urls = []

        def fake_requests_get(url, **kwargs):
            captured_urls.append(url)
            return fake_upstream

        with patch("requests.get", side_effect=fake_requests_get):
            ok_res = self.client.get(self._url_as(self.user_a, priv_key))
            # Personal upload without conversation still stays private to owner B only!
            still_forbidden_asset = self.client.get(self._url_as(self.user_a, asset_key))

        self.assertEqual(ok_res.status_code, 200)
        self.assertEqual(ok_res.data, b"RIFFWEBPBYTES")
        self.assertIn("no-store", ok_res.headers["Cache-Control"])
        self.assertEqual(still_forbidden_asset.status_code, 403)

        # Verify generated Cloudinary signed URL uses expires_at + authenticated download API
        self.assertEqual(len(captured_urls), 1)
        parsed = urlsplit(captured_urls[0])
        qs = parse_qs(parsed.query)
        self.assertEqual(parsed.hostname, "api.cloudinary.com")
        self.assertIn("expires_at", qs)
        self.assertIn("signature", qs)
        self.assertEqual(qs.get("type"), ["authenticated"])

    def test_dry_run_migration_script_leaves_database_unchanged(self):
        summary = migrate_local_media(app=self.app, execute=False)
        self.assertTrue(summary["dry_run"])
        self.assertGreaterEqual(summary["scanned"], 1)
        self.assertEqual(summary["migrated"], 0)
        # DB row remains untouched in dry-run mode
        post = Post.query.filter_by(user_id=self.owner.id).first()
        self.assertEqual(post.image_path, self.media_key)

    def test_dm_media_blocks_non_member_and_allows_member(self):
        self.app.config["CLOUDINARY_CLOUD_NAME"] = "demo-cloud"
        self.app.config["CLOUDINARY_API_KEY"] = "123456"
        self.app.config["CLOUDINARY_API_SECRET"] = "super-secret-value"

        db.session.execute(db.text("CREATE TABLE IF NOT EXISTS conversations (id TEXT PRIMARY KEY)"))
        db.session.execute(
            db.text(
                "CREATE TABLE IF NOT EXISTS conversation_members ("
                "id INTEGER PRIMARY KEY AUTOINCREMENT, conversation_id TEXT, user_id INTEGER)"
            )
        )
        db.session.execute(db.text("INSERT OR IGNORE INTO conversations (id) VALUES ('conv-secret')"))
        db.session.execute(
            db.text(
                "INSERT INTO conversation_members (conversation_id, user_id) VALUES ('conv-secret', :u1), ('conv-secret', :u2)"
            ),
            {"u1": self.owner.id, "u2": self.user_b.id},
        )
        dm_key = "cld-auth/image/webp/neurality/chat/dm998877"
        db.session.add(MediaAsset(media_key=dm_key, owner_id=self.user_b.id, conversation_id="conv-secret"))
        db.session.commit()

        # Non-member User A receives 403 and no Cloudinary signed URL is generated
        with patch("routes.media_routes.generate_authenticated_signed_url") as mock_sign:
            denied = self.client.get(self._url_as(self.user_a, dm_key))
            mock_sign.assert_not_called()
        self.assertEqual(denied.status_code, 403)

        # Member (owner) receives 200 streamed from signed Cloudinary URL
        fake_upstream = MagicMock()
        fake_upstream.status_code = 200
        fake_upstream.headers = {"Content-Type": "image/webp"}
        fake_upstream.iter_content.return_value = [b"DMSECRET"]
        with patch("requests.get", return_value=fake_upstream):
            allowed = self.client.get(self._url_as(self.owner, dm_key))
        self.assertEqual(allowed.status_code, 200)
        self.assertEqual(allowed.data, b"DMSECRET")

        db.session.execute(db.text("DROP TABLE IF EXISTS conversation_members"))
        db.session.execute(db.text("DROP TABLE IF EXISTS conversations"))
        db.session.commit()

    def test_video_upload_fails_loudly_in_production_and_uses_authenticated_for_private_reels(self):
        self.app.config["ENVIRONMENT"] = "production"
        vid_file = FileStorage(stream=io.BytesIO(b"\x00\x00\x00 ftypisom"), filename="clip.mp4", content_type="video/mp4")
        with self.assertRaises(MediaStorageError):
            process_uploaded_video(vid_file, access_mode="authenticated")

        self.app.config["CLOUDINARY_CLOUD_NAME"] = "demo-cloud"
        self.app.config["CLOUDINARY_API_KEY"] = "123456"
        self.app.config["CLOUDINARY_API_SECRET"] = "super-secret-value"

        def fake_transcode(_fs, _fn, work_dir, make_thumbnail=True):
            vid = Path(work_dir) / "tok.mp4"
            thumb = Path(work_dir) / "tok.jpg"
            vid.write_bytes(b"mp4-bytes")
            thumb.write_bytes(b"jpg-bytes")
            return "tok", vid, thumb

        cloud_calls = []

        def fake_upload_large(file_obj, **opts):
            cloud_calls.append(opts)
            return {"public_id": opts["public_id"], "format": "mp4"}

        def fake_upload(file_obj, **opts):
            cloud_calls.append(opts)
            return {"public_id": opts["public_id"], "format": "jpg"}

        with (
            patch("utils.video_handler._transcode_video_to_dir", side_effect=fake_transcode),
            patch("utils.media_storage.cloudinary.uploader.upload_large", side_effect=fake_upload_large),
            patch("utils.media_storage.cloudinary.uploader.upload", side_effect=fake_upload),
        ):
            vid_file.stream.seek(0)
            result = process_uploaded_video(vid_file, access_mode="authenticated")

        self.assertTrue(result["video_path"].startswith("cld-auth/video/mp4/neurality/reels/"))
        self.assertTrue(result["thumbnail_path"].startswith("cld-auth/image/jpg/neurality/thumbnails/"))
        self.assertEqual([c["type"] for c in cloud_calls], ["authenticated", "authenticated"])


if __name__ == "__main__":
    unittest.main()
