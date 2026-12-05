import unittest
import json
from app import create_app
from extensions import db
from models.user import User
from models.post import Post
from models.comment import Comment
from config import Config
from utils.jwt_helper import generate_token

class TestConfig(Config):
    TESTING = True
    SQLALCHEMY_DATABASE_URI = "sqlite:///:memory:"

class CommentRoutesTestCase(unittest.TestCase):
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

        self.post = Post(user_id=self.user1.id, image_path="posts/test.jpg", caption="Comment post")
        db.session.add(self.post)
        db.session.commit()

    def tearDown(self):
        db.session.remove()
        db.drop_all()
        self.app_context.pop()

    def test_add_get_and_delete_comment(self):
        # Bob adds comment to Alice's post
        res_add = self.client.post("/api/comments/add", json={
            "post_id": self.post.id,
            "content": "Great post Alice!"
        }, headers={"Authorization": f"Bearer {self.token2}"})
        self.assertEqual(res_add.status_code, 201)
        comment_id = res_add.get_json()["comment"]["id"]

        # Fetch comments for post
        res_get = self.client.get(f"/api/comments/post/{self.post.id}", headers={"Authorization": f"Bearer {self.token1}"})
        self.assertEqual(res_get.status_code, 200)
        comments = res_get.get_json()["comments"]
        self.assertEqual(len(comments), 1)
        self.assertEqual(comments[0]["content"], "Great post Alice!")

        # Alice tries to delete Bob's comment (Forbidden unless author of post or comment)
        # Note: In post_routes / comment_routes, author of post or author of comment can delete comment
        res_del_bob = self.client.delete(f"/api/comments/{comment_id}", headers={"Authorization": f"Bearer {self.token2}"})
        self.assertEqual(res_del_bob.status_code, 200)
        self.assertIsNone(db.session.get(Comment, comment_id))

if __name__ == "__main__":
    unittest.main()
