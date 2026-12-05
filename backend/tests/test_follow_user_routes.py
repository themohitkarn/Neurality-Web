import unittest
import json
from app import create_app
from extensions import db
from models.user import User
from models.follow_request import FollowRequest
from config import Config
from utils.jwt_helper import generate_token

class TestConfig(Config):
    TESTING = True
    SQLALCHEMY_DATABASE_URI = "sqlite:///:memory:"

class FollowUserRoutesTestCase(unittest.TestCase):
    def setUp(self):
        self.app = create_app(TestConfig)
        self.app_context = self.app.app_context()
        self.app_context.push()
        self.client = self.app.test_client()
        db.create_all()

        self.public_user = User(username="public_john", email="john@example.com", password_hash="hash1", is_private=False)
        self.private_user = User(username="private_mary", email="mary@example.com", password_hash="hash2", is_private=True)
        self.follower_user = User(username="follower_steve", email="steve@example.com", password_hash="hash3", is_private=False)
        
        db.session.add_all([self.public_user, self.private_user, self.follower_user])
        db.session.commit()

        self.token_public = generate_token(self.public_user.id)
        self.token_private = generate_token(self.private_user.id)
        self.token_follower = generate_token(self.follower_user.id)

    def tearDown(self):
        db.session.remove()
        db.drop_all()
        self.app_context.pop()

    def test_follow_unfollow_public_user(self):
        # Follow public user directly
        res_follow = self.client.post(f"/api/user/follow/{self.public_user.id}", headers={"Authorization": f"Bearer {self.token_follower}"})
        self.assertEqual(res_follow.status_code, 200)

        # Connections check
        res_conn = self.client.get(f"/api/user/{self.public_user.id}/connections?type=followers", headers={"Authorization": f"Bearer {self.token_follower}"})
        self.assertEqual(res_conn.status_code, 200)

    def test_follow_request_private_user_and_acceptance(self):
        # Follow private user creates request
        res_req = self.client.post(f"/api/user/follow/{self.private_user.id}", headers={"Authorization": f"Bearer {self.token_follower}"})
        self.assertEqual(res_req.status_code, 200)
        self.assertTrue(res_req.get_json()["follow_requested"])

        # Private user checks pending follow requests
        res_requests = self.client.get("/api/user/follow-requests", headers={"Authorization": f"Bearer {self.token_private}"})
        self.assertEqual(res_requests.status_code, 200)
        req_list = res_requests.get_json()["incoming"]
        self.assertEqual(len(req_list), 1)

        # Private user accepts request
        req_id = req_list[0]["id"]
        res_respond = self.client.post("/api/user/follow-requests/respond", json={
            "request_id": req_id,
            "action": "accepted"
        }, headers={"Authorization": f"Bearer {self.token_private}"})
        self.assertEqual(res_respond.status_code, 200)

    def test_user_search_and_profile(self):
        res_search = self.client.get("/api/user/search?q=public", headers={"Authorization": f"Bearer {self.token_follower}"})
        self.assertEqual(res_search.status_code, 200)

        res_profile = self.client.get(f"/api/user/{self.public_user.id}", headers={"Authorization": f"Bearer {self.token_follower}"})
        self.assertEqual(res_profile.status_code, 200)
        self.assertEqual(res_profile.get_json()["user"]["username"], "public_john")

if __name__ == "__main__":
    unittest.main()
