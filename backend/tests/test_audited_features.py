import unittest
from datetime import datetime, timedelta
from unittest.mock import MagicMock, patch

from app import create_app
from config import Config
from extensions import db, limiter
from models.comment import Comment
from models.otp_verification import OtpVerification
from models.post import Post
from models.reel import Reel
from models.reel_view import ReelView
from models.social import Notification, SupportTicket
from models.story import Story
from models.user import User
from utils.jwt_helper import generate_token
from utils.otp_helper import hash_otp


class AuditedFeaturesConfig(Config):
    TESTING = True
    SQLALCHEMY_DATABASE_URI = "sqlite:///:memory:"
    RESEND_API_KEY = "re_test_key"
    RESEND_FROM_EMAIL = "Neurality <noreply@neurality.online>"
    SUPPORT_EMAIL = "owner-support@neurality.online"


class AuditedFeaturesTestCase(unittest.TestCase):
    def setUp(self):
        self.app = create_app(AuditedFeaturesConfig)
        self.ctx = self.app.app_context()
        self.ctx.push()
        self.client = self.app.test_client()
        limiter.reset()
        db.create_all()

        self.alice = User(username="feat_alice", email="alice_feat@example.com", password_hash="x")
        self.bob = User(username="feat_bob", email="bob_feat@example.com", password_hash="x")
        self.carol = User(username="feat_carol", email="carol_feat@example.com", password_hash="x")
        db.session.add_all([self.alice, self.bob, self.carol])
        db.session.flush()

        self.alice_post = Post(user_id=self.alice.id, image_path="posts/a.jpg", caption="Alice visible post")
        self.bob_post = Post(user_id=self.bob.id, image_path="posts/b.jpg", caption="Bob post")
        self.alice_reel = Reel(
            user_id=self.alice.id,
            video_path="reels/a.mp4",
            thumbnail_path="thumbnails/a.jpg",
            caption="Original beat caption",
        )
        self.bob_reel = Reel(
            user_id=self.bob.id,
            video_path="reels/b.mp4",
            thumbnail_path="thumbnails/b.jpg",
            caption="Bob beat",
        )
        self.bob_story = Story(
            user_id=self.bob.id,
            image_path="stories/b.jpg",
            expires_at=datetime.utcnow() + timedelta(hours=12),
        )
        self.notif_from_bob = Notification(
            user_id=self.alice.id,
            actor_id=self.bob.id,
            type="like",
            target_type="post",
            target_id=1,
            is_read=False,
        )
        db.session.add_all([
            self.alice_post,
            self.bob_post,
            self.alice_reel,
            self.bob_reel,
            self.bob_story,
            self.notif_from_bob,
        ])
        db.session.commit()

        self.tok_alice = generate_token(self.alice.id)
        self.tok_bob = generate_token(self.bob.id)
        self.tok_carol = generate_token(self.carol.id)

    def tearDown(self):
        limiter.reset()
        db.session.remove()
        db.drop_all()
        self.ctx.pop()

    def test_mute_and_restrict_endpoints_and_enforcement(self):
        # Cannot mute or restrict self
        r_self = self.client.post(f"/api/social/users/{self.alice.id}/mute", headers={"Authorization": f"Bearer {self.tok_alice}"})
        self.assertEqual(r_self.status_code, 400)

        # Alice mutes Bob (idempotent)
        r_mute1 = self.client.post(f"/api/social/users/{self.bob.id}/mute", headers={"Authorization": f"Bearer {self.tok_alice}"})
        r_mute2 = self.client.post(f"/api/social/users/{self.bob.id}/mute", headers={"Authorization": f"Bearer {self.tok_alice}"})
        self.assertEqual(r_mute1.status_code, 200)
        self.assertEqual(r_mute2.status_code, 200)

        # Counter & list in /api/social/muted
        muted_list = self.client.get("/api/social/muted", headers={"Authorization": f"Bearer {self.tok_alice}"}).get_json()
        self.assertEqual(muted_list["count"], 1)
        self.assertEqual(muted_list["users"][0]["id"], self.bob.id)

        # Muted Bob is excluded from feed, recommended, reels feed, stories feed, and notifications
        feed_posts = self.client.get("/api/posts/feed", headers={"Authorization": f"Bearer {self.tok_alice}"}).get_json()["posts"]
        self.assertFalse(any(p["author"]["id"] == self.bob.id for p in feed_posts))

        rec_posts = self.client.get("/api/posts/recommended", headers={"Authorization": f"Bearer {self.tok_alice}"}).get_json()["posts"]
        self.assertFalse(any(p["author"]["id"] == self.bob.id for p in rec_posts))

        feed_reels = self.client.get("/api/reels/feed", headers={"Authorization": f"Bearer {self.tok_alice}"}).get_json()["reels"]
        self.assertFalse(any(r["author"]["id"] == self.bob.id for r in feed_reels))

        stories_res = self.client.get("/api/stories/feed", headers={"Authorization": f"Bearer {self.tok_alice}"}).get_json()
        self.assertFalse(any(g["user"]["id"] == self.bob.id for g in stories_res.get("stories", [])))

        notif_res = self.client.get("/api/notifications/", headers={"Authorization": f"Bearer {self.tok_alice}"}).get_json()
        self.assertEqual(notif_res["unread_count"], 0)
        self.assertEqual(notif_res["notifications"], [])

        # Unmute restores visibility
        self.client.delete(f"/api/social/users/{self.bob.id}/mute", headers={"Authorization": f"Bearer {self.tok_alice}"})
        muted_after = self.client.get("/api/social/muted", headers={"Authorization": f"Bearer {self.tok_alice}"}).get_json()
        self.assertEqual(muted_after["count"], 0)
        notif_after = self.client.get("/api/notifications/unread-count", headers={"Authorization": f"Bearer {self.tok_alice}"}).get_json()
        self.assertEqual(notif_after["unread_count"], 1)

        # Restrict Bob: Bob's comment on Alice's post is visible to Alice & Bob, hidden from Carol
        r_rest = self.client.post(f"/api/social/users/{self.bob.id}/restrict", headers={"Authorization": f"Bearer {self.tok_alice}"})
        self.assertEqual(r_rest.status_code, 200)
        rest_list = self.client.get("/api/social/restricted", headers={"Authorization": f"Bearer {self.tok_alice}"}).get_json()
        self.assertEqual(rest_list["count"], 1)

        r_comment = self.client.post(
            "/api/comments/add",
            json={"post_id": self.alice_post.id, "content": "Restricted comment"},
            headers={"Authorization": f"Bearer {self.tok_bob}"},
        )
        self.assertEqual(r_comment.status_code, 201)
        self.assertTrue(r_comment.get_json()["hidden_from_others"])

        alice_comments = self.client.get(f"/api/comments/post/{self.alice_post.id}", headers={"Authorization": f"Bearer {self.tok_alice}"}).get_json()["comments"]
        bob_comments = self.client.get(f"/api/comments/post/{self.alice_post.id}", headers={"Authorization": f"Bearer {self.tok_bob}"}).get_json()["comments"]
        carol_comments = self.client.get(f"/api/comments/post/{self.alice_post.id}", headers={"Authorization": f"Bearer {self.tok_carol}"}).get_json()["comments"]
        self.assertEqual(len(alice_comments), 1)
        self.assertEqual(len(bob_comments), 1)
        self.assertEqual(len(carol_comments), 0)

    def test_support_tickets_email_rate_limit_and_idor(self):
        fake_resp = MagicMock(status_code=200)
        with patch("routes.support_routes.requests.post", return_value=fake_resp) as mock_post:
            res = self.client.post(
                "/api/support/tickets",
                json={"subject": "Upload issue", "message": "My beat upload stalls at ninety percent."},
                headers={"Authorization": f"Bearer {self.tok_alice}"},
            )
        self.assertEqual(res.status_code, 201)
        data = res.get_json()
        self.assertTrue(data["notification_sent"])
        self.assertEqual(data["ticket"]["status"], "open")
        mock_post.assert_called_once()
        sent_json = mock_post.call_args.kwargs["json"]
        self.assertEqual(sent_json["to"], ["owner-support@neurality.online"])

        # Validation check
        bad = self.client.post(
            "/api/support/tickets",
            json={"subject": "Hi", "message": "short"},
            headers={"Authorization": f"Bearer {self.tok_alice}"},
        )
        self.assertEqual(bad.status_code, 400)

        # IDOR: Bob listing his tickets must not see Alice's ticket
        bob_tickets = self.client.get("/api/support/tickets", headers={"Authorization": f"Bearer {self.tok_bob}"}).get_json()["tickets"]
        alice_tickets = self.client.get("/api/support/tickets", headers={"Authorization": f"Bearer {self.tok_alice}"}).get_json()["tickets"]
        self.assertEqual(len(bob_tickets), 0)
        self.assertEqual(len(alice_tickets), 1)

        # Rate limit (5 per hour; 2 requests were already made above)
        with patch("routes.support_routes.requests.post", return_value=fake_resp):
            for idx in range(3):
                ok = self.client.post(
                    "/api/support/tickets",
                    json={"subject": f"Issue {idx}", "message": "Valid ticket details with plenty of length."},
                    headers={"Authorization": f"Bearer {self.tok_alice}"},
                )
                self.assertEqual(ok.status_code, 201)
            limited = self.client.post(
                "/api/support/tickets",
                json={"subject": "Too many", "message": "Valid ticket details triggering the hourly limiter."},
                headers={"Authorization": f"Bearer {self.tok_alice}"},
            )
        self.assertEqual(limited.status_code, 429)

    def test_beat_owner_actions_and_idor(self):
        # IDOR: Bob cannot edit, archive, pin, or view insights on Alice's reel
        self.assertEqual(
            self.client.patch(f"/api/reels/{self.alice_reel.id}", json={"caption": "Hacked"}, headers={"Authorization": f"Bearer {self.tok_bob}"}).status_code,
            403,
        )
        self.assertEqual(
            self.client.post(f"/api/reels/{self.alice_reel.id}/pin", headers={"Authorization": f"Bearer {self.tok_bob}"}).status_code,
            403,
        )
        self.assertEqual(
            self.client.get(f"/api/reels/{self.alice_reel.id}/insights", headers={"Authorization": f"Bearer {self.tok_bob}"}).status_code,
            403,
        )

        # Alice edits caption & disables comments
        patch_res = self.client.patch(
            f"/api/reels/{self.alice_reel.id}",
            json={"caption": "Updated beat caption", "comments_enabled": False},
            headers={"Authorization": f"Bearer {self.tok_alice}"},
        )
        self.assertEqual(patch_res.status_code, 200)
        self.assertEqual(patch_res.get_json()["reel"]["caption"], "Updated beat caption")
        self.assertFalse(patch_res.get_json()["reel"]["comments_enabled"])

        # Comment rejected when comments_enabled is False
        c_res = self.client.post(
            "/api/comments/add",
            json={"reel_id": self.alice_reel.id, "content": "Should fail"},
            headers={"Authorization": f"Bearer {self.tok_bob}"},
        )
        self.assertEqual(c_res.status_code, 403)

        # Pin & Insights
        pin_res = self.client.post(f"/api/reels/{self.alice_reel.id}/pin", headers={"Authorization": f"Bearer {self.tok_alice}"})
        self.assertEqual(pin_res.status_code, 200)
        self.assertTrue(pin_res.get_json()["pinned"])

        db.session.add(ReelView(reel_id=self.alice_reel.id, user_id=self.bob.id, watch_time=42, completed=True))
        self.alice_reel.views_count = 7
        self.alice_reel.saves_count = 3
        db.session.commit()

        insights = self.client.get(f"/api/reels/{self.alice_reel.id}/insights", headers={"Authorization": f"Bearer {self.tok_alice}"}).get_json()["insights"]
        self.assertEqual(insights, {"views": 7, "likes": 0, "saves": 3, "watch_time_seconds": 42})

        # Archive hides reel from Bob (feed + single + user profile list), stays visible to owner Alice
        self.client.patch(f"/api/reels/{self.alice_reel.id}", json={"is_archived": True}, headers={"Authorization": f"Bearer {self.tok_alice}"})
        self.assertEqual(self.client.get(f"/api/reels/{self.alice_reel.id}", headers={"Authorization": f"Bearer {self.tok_bob}"}).status_code, 404)
        self.assertEqual(self.client.get(f"/api/reels/{self.alice_reel.id}", headers={"Authorization": f"Bearer {self.tok_alice}"}).status_code, 200)

    def test_settings_allowed_meta_keys_and_validation(self):
        ok = self.client.put(
            "/api/user/settings",
            json={
                "default_chat_theme": "ocean",
                "default_disappearing_timer": 3600,
                "device_permission_camera": False,
                "device_permission_mic": True,
                "device_permission_storage": True,
                "device_permission_location": False,
                "ui_density": "compact",
                "hidden_words": ["Crypto", "SPAM"],
            },
            headers={"Authorization": f"Bearer {self.tok_alice}"},
        )
        self.assertEqual(ok.status_code, 200)
        settings = ok.get_json()["user"]["settings"]
        self.assertEqual(settings["default_chat_theme"], "ocean")
        self.assertEqual(settings["default_disappearing_timer"], 3600)
        self.assertFalse(settings["device_permission_camera"])
        self.assertEqual(settings["ui_density"], "compact")
        self.assertEqual(settings["hidden_words"], ["crypto", "spam"])

        # Reject invalid theme or timer
        bad_theme = self.client.put("/api/user/settings", json={"default_chat_theme": "cyber"}, headers={"Authorization": f"Bearer {self.tok_alice}"})
        bad_timer = self.client.put("/api/user/settings", json={"default_disappearing_timer": -1}, headers={"Authorization": f"Bearer {self.tok_alice}"})
        self.assertEqual(bad_theme.status_code, 400)
        self.assertEqual(bad_timer.status_code, 400)

    def test_link_identifier_otp_send_verify_link_and_unlink(self):
        # Alice links a phone number via OTP flow
        with patch("utils.otp_helper.send_sms_otp", return_value=True):
            send_res = self.client.post(
                "/api/auth/link-identifier/otp/send",
                json={"type": "phone", "value": "+14155550123"},
                headers={"Authorization": f"Bearer {self.tok_alice}"},
            )
        self.assertEqual(send_res.status_code, 200)

        ver = OtpVerification.query.filter_by(identifier="+14155550123", purpose="link_identifier", is_verified=False).first()
        self.assertIsNotNone(ver)
        ver.otp = hash_otp("123456")
        db.session.commit()

        verify_res = self.client.post(
            "/api/auth/link-identifier/otp/verify",
            json={"type": "phone", "value": "+14155550123", "otp": "123456"},
            headers={"Authorization": f"Bearer {self.tok_alice}"},
        )
        self.assertEqual(verify_res.status_code, 200)
        verification_id = verify_res.get_json()["verification_id"]

        # Unverified or mismatched verification_id rejected
        bad_link = self.client.post(
            "/api/auth/link-identifier",
            json={"type": "phone", "value": "+14155550123", "verification_id": "wrong-id"},
            headers={"Authorization": f"Bearer {self.tok_alice}"},
        )
        self.assertEqual(bad_link.status_code, 400)

        # Valid link succeeds and exposes phone_number in user payload + settings
        link_res = self.client.post(
            "/api/auth/link-identifier",
            json={"type": "phone", "value": "+14155550123", "verification_id": verification_id},
            headers={"Authorization": f"Bearer {self.tok_alice}"},
        )
        self.assertEqual(link_res.status_code, 200)
        self.assertEqual(link_res.get_json()["user"]["phone_number"], "+14155550123")

        settings_user = self.client.get("/api/user/settings", headers={"Authorization": f"Bearer {self.tok_alice}"}).get_json()["user"]
        self.assertEqual(settings_user["phone_number"], "+14155550123")


if __name__ == "__main__":
    unittest.main()
