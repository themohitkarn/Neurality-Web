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

    def test_ban_revokes_sessions_and_blocks_auth(self):
        from models.device_session import DeviceSession
        from utils.jwt_helper import generate_access_token, generate_refresh_token_in_db

        self.normal_user.set_password("SecurePass1234!")
        session = DeviceSession(
            user_id=self.normal_user.id,
            ip_address="127.0.0.1",
            user_agent="pytest-browser",
            device_name="Test Device",
        )
        db.session.add(session)
        db.session.flush()
        raw_refresh = generate_refresh_token_in_db(self.normal_user.id, session.id)
        access_token = generate_access_token(self.normal_user.id, session_id=session.id)
        db.session.commit()

        # Before ban: /auth/me works
        res_me = self.client.get("/api/auth/me", headers={"Authorization": f"Bearer {access_token}"})
        self.assertEqual(res_me.status_code, 200)

        # Admin bans user -> sessions deleted, token_version incremented
        res_ban = self.client.post(
            f"/api/admin/users/{self.normal_user.id}/ban",
            headers={"Authorization": f"Bearer {self.token_admin}"},
        )
        self.assertEqual(res_ban.status_code, 200)
        self.assertEqual(res_ban.get_json()["account_type"], "banned")
        self.assertEqual(DeviceSession.query.filter_by(user_id=self.normal_user.id).count(), 0)
        self.assertGreater(self.normal_user.token_version, 1)

        # Existing token must be rejected (401 session revoked/missing or 403 banned)
        res_me_after = self.client.get("/api/auth/me", headers={"Authorization": f"Bearer {access_token}"})
        self.assertIn(res_me_after.status_code, (401, 403))

        # Freshly crafted token for banned user must return 403
        forged_current = generate_access_token(self.normal_user.id, token_version=self.normal_user.token_version)
        res_banned_token = self.client.get("/api/auth/me", headers={"Authorization": f"Bearer {forged_current}"})
        self.assertEqual(res_banned_token.status_code, 403)

        # Refresh token rotation must be rejected
        origin = (self.app.config.get("CORS_ORIGINS") or ["https://neurality.online"])[0]
        self.client.set_cookie("refresh_token", raw_refresh)
        res_refresh = self.client.post("/api/auth/refresh", headers={"Origin": origin})
        self.assertEqual(res_refresh.status_code, 401)

        # Login must be rejected with 403
        res_login = self.client.post(
            "/api/auth/login",
            json={"identifier": "joe@example.com", "password": "SecurePass1234!"},
            headers={"User-Agent": "pytest-browser"},
        )
        self.assertEqual(res_login.status_code, 403)

        # Unbanning restores login and issues valid token matching bumped token_version
        res_unban = self.client.post(
            f"/api/admin/users/{self.normal_user.id}/ban",
            headers={"Authorization": f"Bearer {self.token_admin}"},
        )
        self.assertEqual(res_unban.status_code, 200)
        self.assertEqual(res_unban.get_json()["account_type"], "personal")

        res_relogin = self.client.post(
            "/api/auth/login",
            json={"identifier": "joe@example.com", "password": "SecurePass1234!"},
            headers={"User-Agent": "pytest-browser"},
        )
        self.assertEqual(res_relogin.status_code, 200)
        new_token = res_relogin.get_json()["token"]
        res_me_unbanned = self.client.get("/api/auth/me", headers={"Authorization": f"Bearer {new_token}"})
        self.assertEqual(res_me_unbanned.status_code, 200)

    def test_system_health_check(self):
        res_health = self.client.get("/api/system/cache-health")
        self.assertEqual(res_health.status_code, 200)
        self.assertIn("status", res_health.get_json())

if __name__ == "__main__":
    unittest.main()
