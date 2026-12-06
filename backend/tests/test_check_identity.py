import json
import unittest

from redis.exceptions import RedisError
from limits.errors import StorageError

from app import JsonLogFormatter, create_app
from config import Config
from extensions import db
from models.user import User


class CheckIdentityConfig(Config):
    TESTING = True
    DEBUG = False
    ENVIRONMENT = "testing"
    SQLALCHEMY_DATABASE_URI = "sqlite:///:memory:"
    TURNSTILE_SECRET_KEY = None


class CheckIdentityTests(unittest.TestCase):
    def setUp(self):
        self.app = create_app(CheckIdentityConfig)
        self.context = self.app.app_context()
        self.context.push()
        db.create_all()
        user = User(username="taken-name", email="taken@example.test")
        user.set_password("test-password-only")
        db.session.add(user)
        db.session.commit()
        self.client = self.app.test_client()

    def tearDown(self):
        db.session.remove()
        db.drop_all()
        self.context.pop()

    def test_check_identity_signup_and_login(self):
        free = self.client.post("/api/auth/check-identity", json={"identifier": "new@example.test", "action": "signup"})
        self.assertEqual(free.status_code, 200)
        self.assertFalse(free.get_json()["exists"])
        self.assertTrue(free.headers.get("X-Request-ID"))

        taken = self.client.post("/api/auth/check-identity", json={"identifier": "TAKEN@EXAMPLE.TEST", "action": "signup"})
        self.assertEqual(taken.status_code, 409)

        login = self.client.post("/api/auth/check-identity", json={"identifier": "TAKEN@EXAMPLE.TEST", "action": "login"})
        self.assertEqual(login.status_code, 200)
        self.assertTrue(login.get_json()["exists"])

    def test_database_failure_returns_503_with_request_id(self):
        db.session.execute(db.text("DROP TABLE users"))
        db.session.commit()
        with self.assertLogs(self.app.logger, level="ERROR") as captured:
            response = self.client.post("/api/auth/check-identity", json={"identifier": "name@example.test", "action": "signup"})
        self.assertEqual(response.status_code, 503)
        self.assertIn("temporarily unavailable", response.get_json()["message"])
        self.assertTrue(response.headers.get("X-Request-ID"))
        self.assertTrue(captured.records[0].exc_info)
        self.assertEqual(captured.records[0].request_id, response.headers["X-Request-ID"])

    def test_missing_production_turnstile_key_returns_logged_503(self):
        self.app.config["ENVIRONMENT"] = "production"
        with self.assertLogs(self.app.logger, level="ERROR") as captured:
            response = self.client.post("/api/auth/signup", json={})
        self.assertEqual(response.status_code, 503)
        self.assertIn("Security verification is temporarily unavailable", response.get_json()["message"])
        self.assertEqual(captured.records[0].exc_info[0].__name__, "TurnstileUnavailable")
        self.assertTrue(response.headers.get("X-Request-ID"))

    def test_redis_failure_returns_503(self):
        @self.app.get("/__test_redis_failure")
        def raise_redis_error():
            raise StorageError(RedisError("token=do-not-log"))

        with self.assertLogs(self.app.logger, level="ERROR"):
            response = self.client.get("/__test_redis_failure")
        self.assertEqual(response.status_code, 503)
        self.assertIn("required service", response.get_json()["message"])

    def test_unhandled_exception_log_has_traceback_and_redacts_values(self):
        @self.app.get("/__test_unhandled")
        def raise_test_error():
            raise ValueError("password=do-not-log token=token-value user@example.test")

        with self.assertLogs(self.app.logger, level="ERROR") as captured:
            response = self.client.get("/__test_unhandled")
        self.assertEqual(response.status_code, 500)
        record = captured.records[0]
        formatted = json.loads(JsonLogFormatter().format(record))
        self.assertEqual(formatted["exception_type"], "ValueError")
        self.assertIn("ValueError", formatted["traceback"])
        self.assertEqual(formatted["request_id"], response.headers["X-Request-ID"])
        self.assertNotIn("do-not-log", json.dumps(formatted))
        self.assertNotIn("token-value", json.dumps(formatted))
        self.assertNotIn("user@example.test", json.dumps(formatted))


if __name__ == "__main__":
    unittest.main()
