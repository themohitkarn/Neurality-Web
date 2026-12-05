import unittest
import json
from app import create_app
from extensions import db
from models.user import User
from routes.notification_routes import create_notification
from config import Config
from utils.jwt_helper import generate_token

class TestConfig(Config):
    TESTING = True
    SQLALCHEMY_DATABASE_URI = "sqlite:///:memory:"

class NotificationRoutesTestCase(unittest.TestCase):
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

    def tearDown(self):
        db.session.remove()
        db.drop_all()
        self.app_context.pop()

    def test_notification_lifecycle(self):
        # Create notification for user 1
        notif = create_notification(
            user_id=self.user1.id,
            actor_id=self.user2.id,
            type_="like",
            target_type="post",
            target_id=10,
            body="liked your post"
        )
        db.session.commit()

        # Check unread count
        res_count = self.client.get("/api/notifications/unread-count", headers={"Authorization": f"Bearer {self.token1}"})
        self.assertEqual(res_count.status_code, 200)
        self.assertEqual(res_count.get_json()["unread_count"], 1)

        # List notifications
        res_list = self.client.get("/api/notifications?page=1", headers={"Authorization": f"Bearer {self.token1}"})
        self.assertEqual(res_list.status_code, 200)
        notifs = res_list.get_json()["notifications"]
        self.assertEqual(len(notifs), 1)

        # Mark as read
        res_read = self.client.post("/api/notifications/read", json={"ids": [notif.id]}, headers={"Authorization": f"Bearer {self.token1}"})
        self.assertEqual(res_read.status_code, 200)

        # Check unread count after marking read
        res_count_after = self.client.get("/api/notifications/unread-count", headers={"Authorization": f"Bearer {self.token1}"})
        self.assertEqual(res_count_after.status_code, 200)
        self.assertEqual(res_count_after.get_json()["unread_count"], 0)

if __name__ == "__main__":
    unittest.main()
