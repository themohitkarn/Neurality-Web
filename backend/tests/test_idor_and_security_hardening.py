import io
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from PIL import Image

from app import create_app
from config import Config
from extensions import db, limiter
from models.comment import Comment
from models.device_session import DeviceSession
from models.follow_request import FollowRequest
from models.message_request import MessageRequest
from models.post import Post
from models.reel import Reel
from models.social import Report, StoryHighlight
from models.story import Story
from models.user import User
from utils.jwt_helper import generate_token


class SecurityHardeningConfig(Config):
    TESTING = True
    SQLALCHEMY_DATABASE_URI = "sqlite:///:memory:"
    INTERNAL_API_SECRET = "test-internal-shared-secret-value-32chars"


class IdorAndSecurityHardeningTestCase(unittest.TestCase):
    def setUp(self):
        self.upload_tempdir = tempfile.TemporaryDirectory()
        upload_root = Path(self.upload_tempdir.name)

        class LocalSecurityConfig(SecurityHardeningConfig):
            UPLOAD_FOLDER = str(upload_root)
            AVATAR_FOLDER = str(upload_root / "avatars")
            POST_FOLDER = str(upload_root / "posts")
            STORY_FOLDER = str(upload_root / "stories")
            REEL_FOLDER = str(upload_root / "reels")

        self.app = create_app(LocalSecurityConfig)
        self.app_context = self.app.app_context()
        self.app_context.push()
        self.client = self.app.test_client()
        limiter.reset()
        db.create_all()

        self.alice = User(username="idor_alice", email="idor_alice@example.com", password_hash="x")
        self.bob = User(username="idor_bob", email="idor_bob@example.com", password_hash="x")
        self.carol = User(username="idor_carol", email="idor_carol@example.com", password_hash="x", is_private=True)
        self.admin = User(username="idor_admin", email="idor_admin@example.com", password_hash="x", is_admin=True)
        db.session.add_all([self.alice, self.bob, self.carol, self.admin])
        db.session.flush()

        self.alice_post = Post(user_id=self.alice.id, image_path="posts/a.jpg", caption="alice post")
        self.carol_post = Post(user_id=self.carol.id, image_path="posts/c.jpg", caption="carol private")
        self.alice_reel = Reel(
            user_id=self.alice.id,
            video_path="reels/a.mp4",
            thumbnail_path="thumbnails/a.jpg",
            caption="alice reel",
        )
        self.alice_story = Story(user_id=self.alice.id, image_path="stories/a.jpg")
        self.alice_highlight = StoryHighlight(user_id=self.alice.id, title="Highlights")
        self.alice_session = DeviceSession(user_id=self.alice.id, ip_address="127.0.0.1", device_name="Phone")
        self.follow_req = FollowRequest(sender_id=self.carol.id, receiver_id=self.alice.id, status="pending")
        self.msg_req = MessageRequest(sender_id=self.carol.id, receiver_id=self.alice.id, status="pending")
        self.report = Report(reporter_id=self.bob.id, target_type="post", target_id=1, reason="spam")
        db.session.add_all([
            self.alice_post,
            self.carol_post,
            self.alice_reel,
            self.alice_story,
            self.alice_highlight,
            self.alice_session,
            self.follow_req,
            self.msg_req,
            self.report,
        ])
        db.session.flush()

        self.alice_comment = Comment(post_id=self.alice_post.id, user_id=self.alice.id, content="alice comment")
        db.session.add(self.alice_comment)
        db.session.commit()

        self.token_alice = generate_token(self.alice.id)
        self.token_bob = generate_token(self.bob.id)
        self.token_admin = generate_token(self.admin.id)

    def tearDown(self):
        limiter.reset()
        db.session.remove()
        db.drop_all()
        self.app_context.pop()
        self.upload_tempdir.cleanup()

    def test_internal_endpoints_require_valid_shared_secret(self):
        for path, body in (
            ("/api/notifications/internal/send-push", {"user_id": self.alice.id, "title": "hi", "body": "msg"}),
            ("/api/ai/process-message", {"content": "hello"}),
        ):
            res_missing = self.client.post(path, json=body)
            self.assertEqual(res_missing.status_code, 401)

            res_wrong = self.client.post(path, json=body, headers={"X-Internal-Secret": "wrong-secret"})
            self.assertEqual(res_wrong.status_code, 401)

            res_user_jwt = self.client.post(path, json=body, headers={"Authorization": f"Bearer {self.token_alice}"})
            self.assertEqual(res_user_jwt.status_code, 401)

        res_ok_ai = self.client.post(
            "/api/ai/process-message",
            json={"content": "hello"},
            headers={"X-Internal-Secret": SecurityHardeningConfig.INTERNAL_API_SECRET},
        )
        self.assertEqual(res_ok_ai.status_code, 200)

        # Valid secret fails closed when secret config is empty -> 503
        original_secret = self.app.config["INTERNAL_API_SECRET"]
        try:
            self.app.config["INTERNAL_API_SECRET"] = ""
            res_unconfigured = self.client.post(
                "/api/ai/process-message",
                json={"content": "hello"},
                headers={"X-Internal-Secret": "anything"},
            )
            self.assertEqual(res_unconfigured.status_code, 503)
        finally:
            self.app.config["INTERNAL_API_SECRET"] = original_secret

    def test_idor_matrix_across_user_and_admin_boundaries(self):
        h_bob = {"Authorization": f"Bearer {self.token_bob}"}

        self.assertEqual(self.client.delete(f"/api/posts/{self.alice_post.id}", headers=h_bob).status_code, 403)
        self.assertEqual(self.client.delete(f"/api/reels/{self.alice_reel.id}", headers=h_bob).status_code, 403)
        self.assertEqual(self.client.delete(f"/api/stories/{self.alice_story.id}", headers=h_bob).status_code, 403)
        self.assertEqual(self.client.get(f"/api/stories/{self.alice_story.id}/viewers", headers=h_bob).status_code, 403)
        self.assertEqual(self.client.delete(f"/api/comments/{self.alice_comment.id}", headers=h_bob).status_code, 403)
        self.assertEqual(self.client.post(f"/api/social/posts/{self.alice_post.id}/pin", headers=h_bob).status_code, 403)
        self.assertEqual(
            self.client.post(
                f"/api/highlights/{self.alice_highlight.id}/add",
                json={"story_ids": [self.alice_story.id]},
                headers=h_bob,
            ).status_code,
            404,
        )
        self.assertEqual(self.client.get(f"/api/user/{self.carol.id}/connections?type=followers", headers=h_bob).status_code, 403)
        self.assertEqual(
            self.client.post("/api/follow/accept", json={"request_id": self.follow_req.id}, headers=h_bob).status_code,
            403,
        )
        self.assertEqual(
            self.client.post(
                "/api/user/follow-requests/respond",
                json={"request_id": self.follow_req.id, "action": "accepted"},
                headers=h_bob,
            ).status_code,
            403,
        )
        self.assertEqual(
            self.client.post("/api/chat/accept", json={"request_id": self.msg_req.id}, headers=h_bob).status_code,
            404,
        )
        self.assertEqual(self.client.get(f"/api/posts/public/{self.carol_post.id}").status_code, 404)
        self.assertEqual(self.client.delete(f"/api/auth/sessions/{self.alice_session.id}", headers=h_bob).status_code, 404)

        for method, path in (
            ("get", "/api/admin/dashboard"),
            ("get", "/api/admin/users"),
            ("post", f"/api/admin/users/{self.alice.id}/ban"),
            ("get", "/api/admin/reports"),
            ("post", f"/api/admin/reports/{self.report.id}/resolve"),
            ("delete", f"/api/admin/posts/{self.alice_post.id}"),
            ("delete", f"/api/admin/reels/{self.alice_reel.id}"),
        ):
            res = getattr(self.client, method)(path, headers=h_bob)
            self.assertEqual(res.status_code, 403, f"Expected 403 for {method.upper()} {path}")

    def test_admin_resolve_report_allowlist(self):
        h_admin = {"Authorization": f"Bearer {self.token_admin}"}
        res_bad = self.client.post(
            f"/api/admin/reports/{self.report.id}/resolve",
            json={"action": "arbitrary_status"},
            headers=h_admin,
        )
        self.assertEqual(res_bad.status_code, 400)

        res_ok = self.client.post(
            f"/api/admin/reports/{self.report.id}/resolve",
            json={"action": "dismissed"},
            headers=h_admin,
        )
        self.assertEqual(res_ok.status_code, 200)
        self.assertEqual(res_ok.get_json()["report"]["status"], "dismissed")

    def test_rate_limits_return_429(self):
        h_alice = {"Authorization": f"Bearer {self.token_alice}"}

        # report: 10 per minute -> 11th must return 429
        for _ in range(10):
            res = self.client.post(
                "/api/social/report",
                json={"target_type": "post", "target_id": self.alice_post.id, "reason": "spam"},
                headers=h_alice,
            )
            self.assertEqual(res.status_code, 201)
        res_limit_report = self.client.post(
            "/api/social/report",
            json={"target_type": "post", "target_id": self.alice_post.id, "reason": "spam"},
            headers=h_alice,
        )
        self.assertEqual(res_limit_report.status_code, 429)

        # comments: 30 per minute -> 31st must return 429
        for i in range(30):
            res = self.client.post(
                "/api/comments/add",
                json={"post_id": self.alice_post.id, "content": f"comment {i}"},
                headers=h_alice,
            )
            self.assertEqual(res.status_code, 201)
        res_limit_comment = self.client.post(
            "/api/comments/add",
            json={"post_id": self.alice_post.id, "content": "over limit"},
            headers=h_alice,
        )
        self.assertEqual(res_limit_comment.status_code, 429)

        # ai caption: 15 per minute -> 16th returns 429
        with patch("routes.ai_routes.generate_caption_suggestions", return_value={"captions": ["ok"], "hashtags": []}):
            for _ in range(15):
                res = self.client.post("/api/ai/caption", json={"prompt": "sunset"}, headers=h_alice)
                self.assertEqual(res.status_code, 200)
            res_limit_ai = self.client.post("/api/ai/caption", json={"prompt": "sunset"}, headers=h_alice)
            self.assertEqual(res_limit_ai.status_code, 429)

        # story create: 10 per minute -> 11th returns 429
        img_buf = io.BytesIO()
        Image.new("RGB", (4, 4), color="red").save(img_buf, format="PNG")
        png_bytes = img_buf.getvalue()
        for _ in range(10):
            res = self.client.post(
                "/api/stories/create",
                data={"image": (io.BytesIO(png_bytes), "s.png")},
                content_type="multipart/form-data",
                headers=h_alice,
            )
            self.assertEqual(res.status_code, 201)
        res_limit_story = self.client.post(
            "/api/stories/create",
            data={"image": (io.BytesIO(png_bytes), "s.png")},
            content_type="multipart/form-data",
            headers=h_alice,
        )
        self.assertEqual(res_limit_story.status_code, 429)

        # upload: 15 per minute -> 16th returns 429
        for _ in range(15):
            res = self.client.post(
                "/api/upload",
                data={"file": (io.BytesIO(png_bytes), "u.png")},
                content_type="multipart/form-data",
                headers=h_alice,
            )
            self.assertEqual(res.status_code, 200)
        res_limit_upload = self.client.post(
            "/api/upload",
            data={"file": (io.BytesIO(png_bytes), "u.png")},
            content_type="multipart/form-data",
            headers=h_alice,
        )
        self.assertEqual(res_limit_upload.status_code, 429)

    def test_error_responses_do_not_leak_internal_exceptions(self):
        h_alice = {"Authorization": f"Bearer {self.token_alice}"}
        with patch("routes.post_routes.delete_image", side_effect=RuntimeError("SECRET_INTERNAL_TRACE_MARKER")):
            res = self.client.delete(f"/api/posts/{self.alice_post.id}", headers=h_alice)
            self.assertEqual(res.status_code, 500)
            self.assertNotIn("SECRET_INTERNAL_TRACE_MARKER", res.get_json()["message"])

        with patch("routes.reel_routes.delete_video", side_effect=RuntimeError("SECRET_REEL_TRACE_MARKER")):
            res_reel = self.client.delete(f"/api/reels/{self.alice_reel.id}", headers=h_alice)
            self.assertEqual(res_reel.status_code, 500)
            self.assertNotIn("SECRET_REEL_TRACE_MARKER", res_reel.get_json()["message"])


if __name__ == "__main__":
    unittest.main()
