import unittest
import json
from app import create_app
from extensions import db
from models.user import User
from models.post import Post
from config import Config
from utils.jwt_helper import generate_token

class TestConfig(Config):
    TESTING = True
    SQLALCHEMY_DATABASE_URI = "sqlite:///:memory:"

class SocialHighlightRoutesTestCase(unittest.TestCase):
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

        self.post = Post(user_id=self.user1.id, image_path="posts/test.jpg", caption="Social test post")
        db.session.add(self.post)
        db.session.commit()

    def tearDown(self):
        db.session.remove()
        db.drop_all()
        self.app_context.pop()

    def test_social_block_and_report(self):
        # Bob blocks Alice
        res_block = self.client.post(f"/api/social/users/{self.user1.id}/block", headers={"Authorization": f"Bearer {self.token2}"})
        self.assertEqual(res_block.status_code, 200)

        # List blocked users
        res_list = self.client.get("/api/social/blocked", headers={"Authorization": f"Bearer {self.token2}"})
        self.assertEqual(res_list.status_code, 200)

        # Report post
        res_report = self.client.post("/api/social/report", json={
            "target_type": "post",
            "target_id": self.post.id,
            "reason": "Spam content"
        }, headers={"Authorization": f"Bearer {self.token2}"})
        self.assertEqual(res_report.status_code, 201)

    def test_highlight_close_friends(self):
        # Alice adds Bob to close friends
        res_cf = self.client.post(f"/api/highlights/close-friends/{self.user2.id}", headers={"Authorization": f"Bearer {self.token1}"})
        self.assertEqual(res_cf.status_code, 200)

        # List close friends
        res_list_cf = self.client.get("/api/highlights/close-friends", headers={"Authorization": f"Bearer {self.token1}"})
        self.assertEqual(res_list_cf.status_code, 200)

if __name__ == "__main__":
    unittest.main()
