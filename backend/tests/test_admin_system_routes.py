import unittest
import json
from app import create_app
from extensions import db
from models.user import User
from config import Config
from utils.jwt_helper import generate_token

class TestConfig(Config):
    TESTING = True
    SQLALCHEMY_DATABASE_URI = "sqlite:///:memory:"

class AdminSystemRoutesTestCase(unittest.TestCase):
    def setUp(self):
        self.app = create_app(TestConfig)
        self.app_context = self.app.app_context()
        self.app_context.push()
        self.client = self.app.test_client()
        db.create_all()

        self.admin = User(username="admin_boss", email="admin@example.com", password_hash="hash1", is_admin=True)
        self.normal_user = User(username="regular_joe", email="joe@example.com", password_hash="hash2", is_admin=False)
        db.session.add_all([self.admin, self.normal_user])
        db.session.commit()

        self.token_admin = generate_token(self.admin.id)
        self.token_user = generate_token(self.normal_user.id)

    def tearDown(self):
        db.session.remove()
        db.drop_all()
        self.app_context.pop()

    def test_admin_dashboard_and_permissions(self):
        # Regular user tries to access admin dashboard (Forbidden 403)
        res_unauth = self.client.get("/api/admin/dashboard", headers={"Authorization": f"Bearer {self.token_user}"})
        self.assertEqual(res_unauth.status_code, 403)

        # Admin accesses admin dashboard (200 OK)
        res_auth = self.client.get("/api/admin/dashboard", headers={"Authorization": f"Bearer {self.token_admin}"})
        self.assertEqual(res_auth.status_code, 200)

        # Admin lists users
        res_users = self.client.get("/api/admin/users?page=1", headers={"Authorization": f"Bearer {self.token_admin}"})
        self.assertEqual(res_users.status_code, 200)

    def test_admin_verify_and_ban(self):
        # Admin toggles verification for regular user
        res_verify = self.client.post(f"/api/admin/users/{self.normal_user.id}/verify", headers={"Authorization": f"Bearer {self.token_admin}"})
        self.assertEqual(res_verify.status_code, 200)
        self.assertTrue(self.normal_user.is_verified)

    def test_system_health_check(self):
        res_health = self.client.get("/api/system/cache-health")
        self.assertEqual(res_health.status_code, 200)
        self.assertIn("status", res_health.get_json())

if __name__ == "__main__":
    unittest.main()
