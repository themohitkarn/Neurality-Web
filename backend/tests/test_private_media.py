import tempfile
import unittest
from pathlib import Path

from PIL import Image
from flask import g

from app import create_app
from config import Config
from extensions import db
from models.post import Post
from models.user import User
from utils.image_handler import build_media_url


class PrivateMediaConfig(Config):
    TESTING = True
    SQLALCHEMY_DATABASE_URI = "sqlite:///:memory:"


class PrivateMediaTests(unittest.TestCase):
    def setUp(self):
        self.tempdir = tempfile.TemporaryDirectory()
        self.app = create_app(PrivateMediaConfig)
        self.app.config["UPLOAD_FOLDER"] = Path(self.tempdir.name)
        self.client = self.app.test_client()
        self.context = self.app.app_context()
        self.context.push()
        db.create_all()

        self.viewer = User(username="viewer", email="viewer@example.test", password_hash="x")
        self.owner = User(username="owner", email="owner@example.test", password_hash="x", is_private=True)
        db.session.add_all([self.viewer, self.owner])
        db.session.flush()
        self.media_key = "posts/owner-private.webp"
        db.session.add(Post(user_id=self.owner.id, image_path=self.media_key, caption="private"))
        db.session.commit()
        image_path = Path(self.app.config["UPLOAD_FOLDER"]) / self.media_key
        image_path.parent.mkdir(parents=True, exist_ok=True)
        Image.new("RGB", (2, 2), "purple").save(image_path, "WEBP")

    def tearDown(self):
        db.session.remove()
        db.drop_all()
        self.context.pop()
        self.tempdir.cleanup()

    def _url_as(self, user):
        with self.app.test_request_context("/"):
            g.current_user = user
            return build_media_url(self.media_key)

    def test_unapproved_user_cannot_fetch_private_media(self):
        response = self.client.get(self._url_as(self.viewer))
        self.assertEqual(response.status_code, 403)

    def test_uploads_are_not_served_by_the_public_static_route(self):
        response = self.client.get(f"/static/uploads/{self.media_key}")
        self.assertEqual(response.status_code, 404)

    def test_approved_follower_can_fetch_private_media(self):
        self.owner.followers.append(self.viewer)
        db.session.commit()
        response = self.client.get(self._url_as(self.viewer))
        self.assertEqual(response.status_code, 200)
        self.assertIn("no-store", response.headers["Cache-Control"])


if __name__ == "__main__":
    unittest.main()
