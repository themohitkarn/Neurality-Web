import tempfile
import unittest
from pathlib import Path

from PIL import Image

from app import create_app
from config import Config
from extensions import db
from models.comment import Comment
from models.device_session import DeviceSession
from models.post import Post
from models.reel import Reel
from models.story import Story
from models.message_request import MessageRequest
from models.social import Notification
from models.user import User
from utils.jwt_helper import generate_token


class AccountDeletionConfig(Config):
    TESTING = True
    SQLALCHEMY_DATABASE_URI = "sqlite:///:memory:"


class AccountDeletionTests(unittest.TestCase):
    def setUp(self):
        self.tempdir = tempfile.TemporaryDirectory()
        self.app = create_app(AccountDeletionConfig)
        self.app.config["UPLOAD_FOLDER"] = Path(self.tempdir.name)
        self.context = self.app.app_context()
        self.context.push()
        self.client = self.app.test_client()
        db.create_all()
        db.session.execute(db.text("CREATE TABLE conversations (id TEXT PRIMARY KEY)"))
        db.session.execute(db.text("CREATE TABLE conversation_members (id INTEGER PRIMARY KEY, conversation_id TEXT REFERENCES conversations(id), user_id INTEGER REFERENCES users(id))"))
        db.session.execute(db.text("CREATE TABLE messages (id INTEGER PRIMARY KEY, conversation_id TEXT REFERENCES conversations(id), sender_id INTEGER REFERENCES users(id), body TEXT)"))
        self.user = User(username="delete-me", email="delete@example.test")
        self.other = User(username="keep-me", email="keep@example.test")
        self.user.set_password("a-correct-long-password")
        self.other.set_password("another-long-password")
        db.session.add_all([self.user, self.other])
        db.session.flush()
        self.post = Post(user_id=self.user.id, image_path="posts/delete-me.webp", caption="delete")
        db.session.add(self.post)
        db.session.flush()
        self.story = Story(user_id=self.user.id, image_path="stories/delete-me.webp")
        self.reel = Reel(user_id=self.user.id, video_path="videos/reels/delete-me.mp4", thumbnail_path="videos/thumbnails/delete-me.webp")
        db.session.add_all([self.story, self.reel])
        db.session.add(Comment(post_id=self.post.id, user_id=self.other.id, content="related comment"))
        db.session.add(MessageRequest(sender_id=self.user.id, receiver_id=self.other.id))
        db.session.add(Notification(user_id=self.user.id, actor_id=self.other.id, type="follow"))
        db.session.execute(db.text("INSERT INTO conversations (id) VALUES ('test-conversation')"))
        db.session.execute(db.text("INSERT INTO conversation_members (conversation_id, user_id) VALUES ('test-conversation', :user_id), ('test-conversation', :other_id)"), {"user_id": self.user.id, "other_id": self.other.id})
        db.session.execute(db.text("INSERT INTO messages (conversation_id, sender_id, body) VALUES ('test-conversation', :user_id, 'remove this'), ('test-conversation', :other_id, 'keep this')"), {"user_id": self.user.id, "other_id": self.other.id})
        self.user.following.append(self.other)
        self.other.following.append(self.user)
        self.post.liked_by.append(self.other)
        db.session.add(DeviceSession(user_id=self.user.id, device_name="test"))
        db.session.commit()
        self.user_id = self.user.id
        self.other_id = self.other.id
        path = Path(self.app.config["UPLOAD_FOLDER"]) / self.post.image_path
        path.parent.mkdir(parents=True, exist_ok=True)
        Image.new("RGB", (2, 2), "red").save(path, "WEBP")
        self.post_id = self.post.id
        self.story_id = self.story.id
        self.reel_id = self.reel.id
        self.media_path = path
        self.token = generate_token(self.user.id)

    def tearDown(self):
        db.session.remove()
        db.session.execute(db.text("DROP TABLE IF EXISTS messages"))
        db.session.execute(db.text("DROP TABLE IF EXISTS conversation_members"))
        db.session.execute(db.text("DROP TABLE IF EXISTS conversations"))
        db.session.commit()
        db.drop_all()
        self.context.pop()
        self.tempdir.cleanup()

    def test_delete_requires_password_and_cleans_related_data(self):
        denied = self.client.post(
            "/api/auth/delete-account",
            json={"password": "incorrect-password"},
            headers={"Authorization": f"Bearer {self.token}"},
        )
        self.assertEqual(denied.status_code, 401)
        self.assertIsNotNone(db.session.get(User, self.user_id))

        result = self.client.post(
            "/api/auth/delete-account",
            json={"password": "a-correct-long-password"},
            headers={"Authorization": f"Bearer {self.token}"},
        )
        self.assertEqual(result.status_code, 200)
        db.session.remove()
        self.assertIsNone(db.session.get(User, self.user_id))
        self.assertIsNone(db.session.get(Post, self.post_id))
        self.assertIsNone(Comment.query.filter_by(post_id=self.post_id).first())
        self.assertIsNone(DeviceSession.query.filter_by(user_id=self.user_id).first())
        self.assertIsNone(Story.query.filter_by(id=self.story_id).first())
        self.assertIsNone(Reel.query.filter_by(id=self.reel_id).first())
        self.assertIsNone(MessageRequest.query.filter_by(sender_id=self.user_id).first())
        self.assertIsNone(Notification.query.filter_by(user_id=self.user_id).first())
        remaining_senders = db.session.execute(db.text("SELECT sender_id FROM messages ORDER BY id")).scalars().all()
        self.assertEqual(remaining_senders, [self.other_id], (self.user_id, self.other_id, remaining_senders))
        self.assertEqual(db.session.execute(db.text("SELECT count(*) FROM conversation_members WHERE user_id = :user_id"), {"user_id": self.user_id}).scalar_one(), 0)
        other = db.session.get(User, self.other_id)
        self.assertEqual(other.followers.filter_by(id=self.user_id).count(), 0)
        self.assertFalse(self.media_path.exists())
        self.assertIsNotNone(db.session.get(User, self.other_id))


if __name__ == "__main__":
    unittest.main()
