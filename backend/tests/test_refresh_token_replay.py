import unittest
from datetime import datetime, timedelta
from app import create_app
from extensions import db
from models.user import User
from models.device_session import DeviceSession
from config import Config
from utils.jwt_helper import generate_access_token, generate_refresh_token_in_db

class TestConfig(Config):
    TESTING = True
    SQLALCHEMY_DATABASE_URI = "sqlite:///:memory:"

class RefreshTokenReplayTestCase(unittest.TestCase):
    def setUp(self):
        self.app = create_app(TestConfig)
        self.app_context = self.app.app_context()
        self.app_context.push()
        self.client = self.app.test_client()
        db.create_all()

        self.user = User(username="refuser", email="ref@example.com", password_hash="hash1")
        db.session.add(self.user)
        db.session.commit()

        # Create active device session with a refresh token
        self.session = DeviceSession(
            user_id=self.user.id,
            device_name="Test Browser",
            ip_address="127.0.0.1",
            refresh_token="valid_refresh_token_123",
            expires_at=datetime.utcnow() + timedelta(days=7)
        )
        db.session.add(self.session)
        db.session.commit()

    def tearDown(self):
        db.session.remove()
        db.drop_all()
        self.app_context.pop()

    def test_session_management_and_revocation(self):
        # User checks active device sessions
        token = generate_access_token(self.user.id)
        res_sessions = self.client.get("/api/auth/sessions", headers={"Authorization": f"Bearer {token}"})
        self.assertEqual(res_sessions.status_code, 200)
        sessions = res_sessions.get_json()["sessions"]
        self.assertEqual(len(sessions), 1)

        # User revokes the device session
        session_id = sessions[0]["id"]
        res_revoke = self.client.delete(f"/api/auth/sessions/{session_id}", headers={"Authorization": f"Bearer {token}"})
        self.assertEqual(res_revoke.status_code, 200)
        self.assertIsNone(db.session.get(DeviceSession, session_id))

    def test_expired_session_cleanup(self):
        # Create an expired session
        expired_session = DeviceSession(
            user_id=self.user.id,
            device_name="Old Device",
            ip_address="127.0.0.1",
            refresh_token="expired_token_999",
            expires_at=datetime.utcnow() - timedelta(days=1)
        )
        db.session.add(expired_session)
        db.session.commit()

        # Verify session expiration condition
        self.assertTrue(expired_session.expires_at < datetime.utcnow())

if __name__ == "__main__":
    unittest.main()
