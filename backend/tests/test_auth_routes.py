import unittest
import json
from app import create_app
from extensions import db, bcrypt
from models.user import User
from config import Config
from utils.jwt_helper import generate_token

class TestConfig(Config):
    TESTING = True
    SQLALCHEMY_DATABASE_URI = "sqlite:///:memory:"

class AuthRoutesTestCase(unittest.TestCase):
    def setUp(self):
        self.app = create_app(TestConfig)
        self.app_context = self.app.app_context()
        self.app_context.push()
        self.client = self.app.test_client()
        db.create_all()

        password_hash = bcrypt.generate_password_hash("securepass123").decode("utf-8")
        self.user = User(username="charlie", email="charlie@example.com", password_hash=password_hash)
        db.session.add(self.user)
        db.session.commit()

        self.token = generate_token(self.user.id)

    def tearDown(self):
        db.session.remove()
        db.drop_all()
        self.app_context.pop()

    def test_login_success_and_invalid_credentials(self):
        # Valid login
        res_valid = self.client.post("/api/auth/login", json={
            "identifier": "charlie@example.com",
            "password": "securepass123"
        })
        self.assertEqual(res_valid.status_code, 200)
        data = res_valid.get_json()
        self.assertIn("token", data)
        self.assertEqual(data["user"]["username"], "charlie")

        # Invalid password
        res_invalid = self.client.post("/api/auth/login", json={
            "identifier": "charlie@example.com",
            "password": "wrongpassword"
        })
        self.assertEqual(res_invalid.status_code, 401)

    def test_current_user_me_endpoint(self):
        res = self.client.get("/api/auth/me", headers={"Authorization": f"Bearer {self.token}"})
        self.assertEqual(res.status_code, 200)
        data = res.get_json()
        self.assertEqual(data["user"]["username"], "charlie")

    def test_unauthorized_access(self):
        res = self.client.get("/api/auth/me")
        self.assertEqual(res.status_code, 401)

if __name__ == "__main__":
    unittest.main()
