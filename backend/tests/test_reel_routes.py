import unittest
import json
from app import create_app
from extensions import db
from models.user import User
from models.reel import Reel
from config import Config
from utils.jwt_helper import generate_token

class TestConfig(Config):
    TESTING = True
    SQLALCHEMY_DATABASE_URI = "sqlite:///:memory:"

class ReelRoutesTestCase(unittest.TestCase):
    def setUp(self):
        self.app = create_app(TestConfig)
        self.app_context = self.app.app_context()
        self.app_context.push()
        self.client = self.app.test_client()
        db.create_all()

        self.user1 = User(username="alice", email="alice@example.com", password_hash="hash1")
        self.user2 = User(username="bob", email="bob@example.com", password_hash="hash2")
        db.session.add_all([self.user1, self.user2])
        db.session.commit()

        self.token1 = generate_token(self.user1.id)
        self.token2 = generate_token(self.user2.id)

        self.reel = Reel(
            user_id=self.user1.id,
            video_path="reels/test_video.mp4",
            thumbnail_path="reels/test_thumb.jpg",
            caption="Test Reel"
        )
        db.session.add(self.reel)
        db.session.commit()

    def tearDown(self):
        db.session.remove()
        db.drop_all()
        self.app_context.pop()

    def test_reel_feed_and_single_reel(self):
        res_feed = self.client.get("/api/reels/feed", headers={"Authorization": f"Bearer {self.token1}"})
        self.assertEqual(res_feed.status_code, 200)
        self.assertIn("reels", res_feed.get_json())

        res_single = self.client.get(f"/api/reels/{self.reel.id}", headers={"Authorization": f"Bearer {self.token1}"})
        self.assertEqual(res_single.status_code, 200)
        self.assertEqual(res_single.get_json()["reel"]["id"], self.reel.id)

    def test_reel_like_repost_save_toggle(self):
        # Like reel
        res_like = self.client.post(f"/api/reels/like/{self.reel.id}", headers={"Authorization": f"Bearer {self.token2}"})
        self.assertEqual(res_like.status_code, 200)
        self.assertTrue(res_like.get_json()["liked"])

        # Repost reel
        res_repost = self.client.post(f"/api/reels/repost/{self.reel.id}", headers={"Authorization": f"Bearer {self.token2}"})
        self.assertEqual(res_repost.status_code, 200)
        self.assertTrue(res_repost.get_json()["reposted"])

        # Save reel
        res_save = self.client.post(f"/api/reels/save/{self.reel.id}", headers={"Authorization": f"Bearer {self.token2}"})
        self.assertEqual(res_save.status_code, 200)

    def test_reel_deletion_permissions(self):
        # Bob tries to delete Alice's reel (403 Forbidden)
        res_unauth = self.client.delete(f"/api/reels/{self.reel.id}", headers={"Authorization": f"Bearer {self.token2}"})
        self.assertEqual(res_unauth.status_code, 403)

        # Alice deletes own reel (200 OK)
        res_auth = self.client.delete(f"/api/reels/{self.reel.id}", headers={"Authorization": f"Bearer {self.token1}"})
        self.assertEqual(res_auth.status_code, 200)
        self.assertIsNone(db.session.get(Reel, self.reel.id))

if __name__ == "__main__":
    unittest.main()
