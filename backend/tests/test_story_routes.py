import unittest
import json
from datetime import datetime, timedelta
from app import create_app
from extensions import db
from models.user import User
from models.story import Story, StorySeen, StoryReaction
from utils.jwt_helper import generate_token
from config import Config

class TestConfig(Config):
    TESTING = True
    SQLALCHEMY_DATABASE_URI = "sqlite:///:memory:"

class StoryRoutesTestCase(unittest.TestCase):
    def setUp(self):
        self.app = create_app(TestConfig)
        self.app_context = self.app.app_context()
        self.app_context.push()
        self.client = self.app.test_client()
        db.create_all()

        # Create test users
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

    def test_story_feed_and_visibility(self):
        # Create active story for user1
        story1 = Story(
            user_id=self.user1.id,
            image_path="stories/test1.jpg",
            media_type="image",
            caption="Hello World"
        )
        # Create expired story for user2
        story2 = Story(
            user_id=self.user2.id,
            image_path="stories/test2.jpg",
            media_type="image",
            expires_at=datetime.utcnow() - timedelta(hours=1)
        )
        db.session.add_all([story1, story2])
        db.session.commit()

        res = self.client.get(
            "/api/stories/feed",
            headers={"Authorization": f"Bearer {self.token1}"}
        )
        self.assertEqual(res.status_code, 200)
        data = res.get_json()
        self.assertIn("stories", data)
        # Only active stories should be returned
        all_story_ids = [s["id"] for group in data["stories"] for s in group["stories"]]
        self.assertIn(story1.id, all_story_ids)
        self.assertNotIn(story2.id, all_story_ids)

    def test_mark_seen_and_get_viewers_permissions(self):
        story = Story(
            user_id=self.user1.id,
            image_path="stories/test.jpg",
            media_type="image"
        )
        db.session.add(story)
        db.session.commit()

        # User 2 marks story as seen
        res_seen = self.client.post(
            f"/api/stories/{story.id}/seen",
            headers={"Authorization": f"Bearer {self.token2}"}
        )
        self.assertEqual(res_seen.status_code, 200)

        # User 2 tries to view analytics of user 1's story (Should be forbidden 403)
        res_viewers_bob = self.client.get(
            f"/api/stories/{story.id}/viewers",
            headers={"Authorization": f"Bearer {self.token2}"}
        )
        self.assertEqual(res_viewers_bob.status_code, 403)

        # User 1 views analytics of their own story (Should succeed 200)
        res_viewers_alice = self.client.get(
            f"/api/stories/{story.id}/viewers",
            headers={"Authorization": f"Bearer {self.token1}"}
        )
        self.assertEqual(res_viewers_alice.status_code, 200)
        data = res_viewers_alice.get_json()
        self.assertEqual(data["views_count"], 1)
        self.assertEqual(data["viewers"][0]["username"], "bob")

    def test_story_deletion_permissions(self):
        story = Story(
            user_id=self.user1.id,
            image_path="stories/to_delete.jpg",
            media_type="image"
        )
        db.session.add(story)
        db.session.commit()

        # User 2 tries to delete user 1's story (Unauthorized)
        res_del_unauth = self.client.delete(
            f"/api/stories/{story.id}",
            headers={"Authorization": f"Bearer {self.token2}"}
        )
        self.assertEqual(res_del_unauth.status_code, 403)

        # User 1 deletes own story (Success)
        res_del_auth = self.client.delete(
            f"/api/stories/{story.id}",
            headers={"Authorization": f"Bearer {self.token1}"}
        )
        self.assertEqual(res_del_auth.status_code, 200)
        self.assertIsNone(db.session.get(Story, story.id))

if __name__ == "__main__":
    unittest.main()
