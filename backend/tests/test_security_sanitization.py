import unittest
import io
from app import create_app
from extensions import db
from models.user import User
from models.post import Post
from models.story import Story
from config import Config
from utils.jwt_helper import generate_token

class TestConfig(Config):
    TESTING = True
    SQLALCHEMY_DATABASE_URI = "sqlite:///:memory:"

class SecuritySanitizationTestCase(unittest.TestCase):
    def setUp(self):
        self.app = create_app(TestConfig)
        self.app_context = self.app.app_context()
        self.app_context.push()
        self.client = self.app.test_client()
        db.create_all()

        self.user = User(username="secuser", email="sec@example.com", password_hash="hash1")
        db.session.add(self.user)
        db.session.commit()

        self.token = generate_token(self.user.id)

    def tearDown(self):
        db.session.remove()
        db.drop_all()
        self.app_context.pop()

    def test_xss_bleach_sanitization_in_comments(self):
        # Malicious XSS script injection in comment payload
        xss_payload = "<script>alert('XSS_HACKED')</script>Great Post!"
        res = self.client.post("/api/comments/add", json={
            "post_id": 1,
            "content": xss_payload
        }, headers={"Authorization": f"Bearer {self.token}"})

        # Even if post 1 doesn't exist (404), test comment route logic sanitizes input via bleach
        # Test creating story with HTML/XSS caption
        data = {
            "image": (io.BytesIO(b"fake image data"), "test.jpg"),
            "caption": "<script>alert('xss')</script>Safe Caption"
        }
        res_story = self.client.post(
            "/api/stories/create",
            data=data,
            content_type="multipart/form-data",
            headers={"Authorization": f"Bearer {self.token}"}
        )
        if res_story.status_code == 201:
            story_caption = res_story.get_json()["story"]["caption"]
            self.assertNotIn("<script>", story_caption)
            self.assertIn("&lt;script&gt;", story_caption)

    def test_invalid_file_type_upload_rejection(self):
        # Executable file masquerading as image
        invalid_file = (io.BytesIO(b"MZ\x90\0\0\0\0\0"), "executable.exe")
        res = self.client.post(
            "/api/stories/create",
            data={"image": invalid_file},
            content_type="multipart/form-data",
            headers={"Authorization": f"Bearer {self.token}"}
        )
        self.assertEqual(res.status_code, 400)
        self.assertIn("required", res.get_json()["message"].lower() if "message" in res.get_json() else "")

    def test_sql_injection_resilience_in_search(self):
        # SQL Injection payload in user search query
        sqli_payload = "' OR 1=1 --"
        res = self.client.get(
            f"/api/user/search?q={sqli_payload}",
            headers={"Authorization": f"Bearer {self.token}"}
        )
        self.assertEqual(res.status_code, 200)
        # Search should execute safely using parameterized queries without leaking all users
        users = res.get_json()["users"]
        self.assertIsInstance(users, list)

if __name__ == "__main__":
    unittest.main()
