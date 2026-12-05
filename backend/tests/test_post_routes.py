import unittest
import json
from app import create_app
from extensions import db
from models.user import User
from models.post import Post
from models.comment import Comment
from utils.jwt_helper import generate_token
from config import Config

class TestConfig(Config):
    TESTING = True
    SQLALCHEMY_DATABASE_URI = "sqlite:///:memory:"

class PostRoutesTestCase(unittest.TestCase):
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

    def test_post_creation_and_like_toggle(self):
        post = Post(
            user_id=self.user1.id,
            image_path="posts/test1.jpg",
            caption="Test Post Caption",
            media_type="image"
        )
        db.session.add(post)
        db.session.commit()

        # Bob likes Alice's post
        res_like = self.client.post(
            f"/api/posts/like/{post.id}",
            headers={"Authorization": f"Bearer {self.token2}"}
        )
        self.assertEqual(res_like.status_code, 200)
        self.assertTrue(res_like.get_json()["liked"])

        # Bob unlikes Alice's post
        res_unlike = self.client.post(
            f"/api/posts/like/{post.id}",
            headers={"Authorization": f"Bearer {self.token2}"}
        )
        self.assertEqual(res_unlike.status_code, 200)
        self.assertFalse(res_unlike.get_json()["liked"])

    def test_post_deletion_permissions(self):
        post = Post(
            user_id=self.user1.id,
            image_path="posts/test2.jpg",
            caption="Alice's Post",
            media_type="image"
        )
        db.session.add(post)
        db.session.commit()

        # Bob tries to delete Alice's post (Unauthorized)
        res_del_unauth = self.client.delete(
            f"/api/posts/{post.id}",
            headers={"Authorization": f"Bearer {self.token2}"}
        )
        self.assertEqual(res_del_unauth.status_code, 403)

        # Alice deletes own post (Success)
        res_del_auth = self.client.delete(
            f"/api/posts/{post.id}",
            headers={"Authorization": f"Bearer {self.token1}"}
        )
        self.assertEqual(res_del_auth.status_code, 200)
        self.assertIsNone(db.session.get(Post, post.id))

if __name__ == "__main__":
    unittest.main()
