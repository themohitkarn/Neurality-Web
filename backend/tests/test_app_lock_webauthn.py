import hashlib
import json
import struct
import time
import unittest
from datetime import datetime, timedelta

import cbor2
from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.asymmetric import ec
from webauthn.helpers import bytes_to_base64url

from app import create_app
from config import Config
from extensions import db, limiter
from models.user import User
from models.webauthn_credential import WebAuthnCredential
from utils.jwt_helper import generate_token
from utils.redis_service import RedisService


class AppLockTestConfig(Config):
    TESTING = True
    SQLALCHEMY_DATABASE_URI = "sqlite:///:memory:"
    WEBAUTHN_RP_ID = "localhost"
    WEBAUTHN_RP_NAME = "Neurality"
    WEBAUTHN_ORIGINS = ["http://localhost:5173"]
    WEBAUTHN_CHALLENGE_TTL_SECONDS = 300


def _build_p256_attestation(challenge_b64, rp_id="localhost", origin="http://localhost:5173"):
    private_key = ec.generate_private_key(ec.SECP256R1())
    pub_numbers = private_key.public_key().public_numbers()
    x_bytes = pub_numbers.x.to_bytes(32, "big")
    y_bytes = pub_numbers.y.to_bytes(32, "big")
    cose_key = cbor2.dumps({1: 2, 3: -7, -1: 1, -2: x_bytes, -3: y_bytes})

    cred_id = b"test-cred-id-" + bytes(range(16))
    rp_id_hash = hashlib.sha256(rp_id.encode("utf-8")).digest()
    flags = 0x45  # UP + UV + AT
    sign_count = 1
    attested_cred_data = (
        b"\x00" * 16 + struct.pack(">H", len(cred_id)) + cred_id + cose_key
    )
    auth_data = rp_id_hash + bytes([flags]) + struct.pack(">I", sign_count) + attested_cred_data
    attestation_obj = cbor2.dumps({"fmt": "none", "attStmt": {}, "authData": auth_data})
    client_data = json.dumps(
        {
            "type": "webauthn.create",
            "challenge": challenge_b64,
            "origin": origin,
            "crossOrigin": False,
        }
    ).encode("utf-8")

    return private_key, cred_id, {
        "id": bytes_to_base64url(cred_id),
        "rawId": bytes_to_base64url(cred_id),
        "type": "public-key",
        "response": {
            "clientDataJSON": bytes_to_base64url(client_data),
            "attestationObject": bytes_to_base64url(attestation_obj),
            "transports": ["internal"],
        },
    }


def _build_p256_assertion(
    private_key,
    cred_id,
    challenge_b64,
    sign_count=2,
    rp_id="localhost",
    origin="http://localhost:5173",
):
    rp_id_hash = hashlib.sha256(rp_id.encode("utf-8")).digest()
    flags = 0x05  # UP + UV
    auth_data = rp_id_hash + bytes([flags]) + struct.pack(">I", sign_count)
    client_data = json.dumps(
        {
            "type": "webauthn.get",
            "challenge": challenge_b64,
            "origin": origin,
            "crossOrigin": False,
        }
    ).encode("utf-8")
    signed_payload = auth_data + hashlib.sha256(client_data).digest()
    signature = private_key.sign(signed_payload, ec.ECDSA(hashes.SHA256()))
    return {
        "id": bytes_to_base64url(cred_id),
        "rawId": bytes_to_base64url(cred_id),
        "type": "public-key",
        "response": {
            "clientDataJSON": bytes_to_base64url(client_data),
            "authenticatorData": bytes_to_base64url(auth_data),
            "signature": bytes_to_base64url(signature),
        },
    }


class AppLockAndWebAuthnTestCase(unittest.TestCase):
    def setUp(self):
        self.app = create_app(AppLockTestConfig)
        self.ctx = self.app.app_context()
        self.ctx.push()
        self.client = self.app.test_client()
        RedisService._local_cache.clear()
        RedisService._redis_active = False
        limiter.reset()
        db.create_all()

        self.alice = User(username="lock_alice", email="lock_alice@example.com")
        self.alice.set_password("AlicePass123!")
        self.bob = User(username="lock_bob", email="lock_bob@example.com")
        self.bob.set_password("BobPass123!")
        db.session.add_all([self.alice, self.bob])
        db.session.commit()

        self.alice_headers = {
            "Authorization": f"Bearer {generate_token(self.alice.id)}"
        }
        self.bob_headers = {
            "Authorization": f"Bearer {generate_token(self.bob.id)}"
        }

    def tearDown(self):
        RedisService._local_cache.clear()
        db.session.remove()
        db.drop_all()
        self.ctx.pop()

    def test_requires_pin_or_passkey_to_enable_biometric_lock_setting(self):
        res = self.client.put(
            "/api/user/settings",
            headers=self.alice_headers,
            json={"biometric_lock_enabled": True},
        )
        self.assertEqual(res.status_code, 400)
        self.assertIn("PIN", res.get_json()["message"])

        # Once PIN exists, enabling biometric_lock_enabled via /api/user/settings succeeds
        self.client.post(
            "/api/app-lock/pin/set",
            headers=self.alice_headers,
            json={"pin": "4321", "enable_lock": False},
        )
        ok_res = self.client.put(
            "/api/user/settings",
            headers=self.alice_headers,
            json={"biometric_lock_enabled": True},
        )
        self.assertEqual(ok_res.status_code, 200)
        self.assertTrue(ok_res.get_json()["user"]["settings"]["biometric_lock_enabled"])

    def test_pin_argon2id_set_verify_change_remove_with_password_reauth(self):
        res = self.client.post(
            "/api/app-lock/pin/set",
            headers=self.alice_headers,
            json={"pin": "123"},
        )
        self.assertEqual(res.status_code, 400)

        res = self.client.post(
            "/api/app-lock/pin/set",
            headers=self.alice_headers,
            json={"pin": "7391", "enable_lock": True},
        )
        self.assertEqual(res.status_code, 201)
        data = res.get_json()
        self.assertTrue(data["status"]["has_pin"])
        self.assertTrue(data["status"]["biometric_lock_enabled"])
        self.assertTrue(data["user"]["settings"]["app_lock_has_pin"])

        db.session.refresh(self.alice)
        self.assertIsNotNone(self.alice.app_lock_pin_hash)
        self.assertTrue(self.alice.app_lock_pin_hash.startswith("$argon2id$"))
        self.assertNotIn("7391", self.alice.app_lock_pin_hash)

        # Cannot overwrite existing PIN via /pin/set
        dup = self.client.post(
            "/api/app-lock/pin/set",
            headers=self.alice_headers,
            json={"pin": "9999"},
        )
        self.assertEqual(dup.status_code, 409)

        # Change PIN requires correct password
        bad_pw = self.client.post(
            "/api/app-lock/pin/change",
            headers=self.alice_headers,
            json={"password": "WrongPassword", "new_pin": "246810"},
        )
        self.assertEqual(bad_pw.status_code, 401)

        ok_change = self.client.post(
            "/api/app-lock/pin/change",
            headers=self.alice_headers,
            json={"password": "AlicePass123!", "new_pin": "246810"},
        )
        self.assertEqual(ok_change.status_code, 200)

        old_pin_res = self.client.post(
            "/api/app-lock/pin/verify",
            headers=self.alice_headers,
            json={"pin": "7391"},
        )
        self.assertEqual(old_pin_res.status_code, 401)

        new_pin_res = self.client.post(
            "/api/app-lock/pin/verify",
            headers=self.alice_headers,
            json={"pin": "246810"},
        )
        self.assertEqual(new_pin_res.status_code, 200)
        self.assertTrue(new_pin_res.get_json()["verified"])

        # Remove PIN requires password and auto-disables lock when no passkeys remain
        bad_rm = self.client.post(
            "/api/app-lock/pin/remove",
            headers=self.alice_headers,
            json={"password": "WrongPassword"},
        )
        self.assertEqual(bad_rm.status_code, 401)

        ok_rm = self.client.post(
            "/api/app-lock/pin/remove",
            headers=self.alice_headers,
            json={"password": "AlicePass123!"},
        )
        self.assertEqual(ok_rm.status_code, 200)
        rm_data = ok_rm.get_json()
        self.assertFalse(rm_data["status"]["has_pin"])
        self.assertFalse(rm_data["status"]["biometric_lock_enabled"])

    def test_pin_exponential_backoff_lockout_and_per_user_isolation(self):
        self.client.post(
            "/api/app-lock/pin/set",
            headers=self.alice_headers,
            json={"pin": "4826", "enable_lock": True},
        )
        self.client.post(
            "/api/app-lock/pin/set",
            headers=self.bob_headers,
            json={"pin": "1111", "enable_lock": True},
        )

        # Attempts 1..4 return 401 with remaining attempts
        for idx in range(4):
            res = self.client.post(
                "/api/app-lock/pin/verify",
                headers=self.alice_headers,
                json={"pin": "0000"},
            )
            self.assertEqual(res.status_code, 401)
            self.assertEqual(res.get_json()["attempts_remaining"], 4 - idx)

        # 5th bad attempt triggers 30s lockout
        lock1 = self.client.post(
            "/api/app-lock/pin/verify",
            headers=self.alice_headers,
            json={"pin": "0000"},
        )
        self.assertEqual(lock1.status_code, 429)
        self.assertEqual(lock1.get_json()["retry_after_seconds"], 30)

        # Even valid PIN is blocked during lockout
        during = self.client.post(
            "/api/app-lock/pin/verify",
            headers=self.alice_headers,
            json={"pin": "4826"},
        )
        self.assertEqual(during.status_code, 429)

        # Bob is completely unaffected by Alice's lockout
        bob_ok = self.client.post(
            "/api/app-lock/pin/verify",
            headers=self.bob_headers,
            json={"pin": "1111"},
        )
        self.assertEqual(bob_ok.status_code, 200)

        # Simulate lockout expiry -> next failure doubles lockout to 60s
        db.session.refresh(self.alice)
        self.alice.app_lock_lockout_until = datetime.utcnow() - timedelta(seconds=1)
        db.session.commit()

        lock2 = self.client.post(
            "/api/app-lock/pin/verify",
            headers=self.alice_headers,
            json={"pin": "0000"},
        )
        self.assertEqual(lock2.status_code, 429)
        self.assertEqual(lock2.get_json()["retry_after_seconds"], 60)

        # Expire again and unlock with right PIN -> resets counters
        db.session.refresh(self.alice)
        self.alice.app_lock_lockout_until = datetime.utcnow() - timedelta(seconds=1)
        db.session.commit()

        recovered = self.client.post(
            "/api/app-lock/pin/verify",
            headers=self.alice_headers,
            json={"pin": "4826"},
        )
        self.assertEqual(recovered.status_code, 200)
        self.assertEqual(recovered.get_json()["status"]["failed_attempts"], 0)
        self.assertEqual(recovered.get_json()["status"]["lockout_count"], 0)

    def test_webauthn_register_authenticate_replay_origin_rpid_and_idor(self):
        # Register options -> verify with real P-256 attestation
        opt_res = self.client.post(
            "/api/app-lock/webauthn/register/options",
            headers={**self.alice_headers, "Origin": "http://localhost:5173"},
        )
        self.assertEqual(opt_res.status_code, 200)
        opt_body = opt_res.get_json()
        challenge_id = opt_body["challenge_id"]
        challenge_b64 = opt_body["options"]["challenge"]

        priv_key, cred_id, reg_cred = _build_p256_attestation(challenge_b64)
        verify_res = self.client.post(
            "/api/app-lock/webauthn/register/verify",
            headers={**self.alice_headers, "Origin": "http://localhost:5173"},
            json={
                "challenge_id": challenge_id,
                "device_name": "MacBook Touch ID",
                "credential": reg_cred,
            },
        )
        self.assertEqual(verify_res.status_code, 201)
        verify_body = verify_res.get_json()
        self.assertEqual(verify_body["status"]["passkey_count"], 1)
        self.assertEqual(verify_body["passkey"]["device_name"], "MacBook Touch ID")
        cred_db_id = verify_body["passkey"]["id"]

        # Single-use challenge replay fails
        replay_reg = self.client.post(
            "/api/app-lock/webauthn/register/verify",
            headers=self.alice_headers,
            json={"challenge_id": challenge_id, "credential": reg_cred},
        )
        self.assertEqual(replay_reg.status_code, 400)

        # Authenticate options -> verify assertion
        auth_opt = self.client.post(
            "/api/app-lock/webauthn/authenticate/options",
            headers=self.alice_headers,
        )
        self.assertEqual(auth_opt.status_code, 200)
        auth_opt_body = auth_opt.get_json()
        auth_cid = auth_opt_body["challenge_id"]
        auth_chal = auth_opt_body["options"]["challenge"]

        assertion = _build_p256_assertion(priv_key, cred_id, auth_chal, sign_count=2)
        auth_ver = self.client.post(
            "/api/app-lock/webauthn/authenticate/verify",
            headers=self.alice_headers,
            json={"challenge_id": auth_cid, "credential": assertion},
        )
        self.assertEqual(auth_ver.status_code, 200)
        self.assertTrue(auth_ver.get_json()["verified"])

        stored_cred = db.session.get(WebAuthnCredential, cred_db_id)
        self.assertEqual(stored_cred.sign_count, 2)

        # Replay of assertion challenge fails
        replay_auth = self.client.post(
            "/api/app-lock/webauthn/authenticate/verify",
            headers=self.alice_headers,
            json={"challenge_id": auth_cid, "credential": assertion},
        )
        self.assertEqual(replay_auth.status_code, 400)

        # Expired TTL in Redis rejects authentication
        auth_opt2 = self.client.post(
            "/api/app-lock/webauthn/authenticate/options",
            headers=self.alice_headers,
        ).get_json()
        redis_key = f"webauthn:challenge:auth:{self.alice.id}:{auth_opt2['challenge_id']}"
        expire_ts, serialized = RedisService._local_cache[redis_key]
        RedisService._local_cache[redis_key] = (time.time() - 10, serialized)
        expired_res = self.client.post(
            "/api/app-lock/webauthn/authenticate/verify",
            headers=self.alice_headers,
            json={
                "challenge_id": auth_opt2["challenge_id"],
                "credential": _build_p256_assertion(
                    priv_key, cred_id, auth_opt2["options"]["challenge"], sign_count=3
                ),
            },
        )
        self.assertEqual(expired_res.status_code, 400)

        # Wrong origin in clientDataJSON fails
        auth_opt3 = self.client.post(
            "/api/app-lock/webauthn/authenticate/options",
            headers=self.alice_headers,
        ).get_json()
        bad_origin_res = self.client.post(
            "/api/app-lock/webauthn/authenticate/verify",
            headers=self.alice_headers,
            json={
                "challenge_id": auth_opt3["challenge_id"],
                "credential": _build_p256_assertion(
                    priv_key,
                    cred_id,
                    auth_opt3["options"]["challenge"],
                    sign_count=4,
                    origin="https://evil.example.com",
                ),
            },
        )
        self.assertEqual(bad_origin_res.status_code, 401)

        # Wrong Origin HTTP header blocked before processing
        bad_hdr = self.client.post(
            "/api/app-lock/webauthn/authenticate/options",
            headers={**self.alice_headers, "Origin": "https://evil.example.com"},
        )
        self.assertEqual(bad_hdr.status_code, 403)

        # Wrong rpIdHash fails
        auth_opt4 = self.client.post(
            "/api/app-lock/webauthn/authenticate/options",
            headers=self.alice_headers,
        ).get_json()
        bad_rpid_res = self.client.post(
            "/api/app-lock/webauthn/authenticate/verify",
            headers=self.alice_headers,
            json={
                "challenge_id": auth_opt4["challenge_id"],
                "credential": _build_p256_assertion(
                    priv_key,
                    cred_id,
                    auth_opt4["options"]["challenge"],
                    sign_count=5,
                    rp_id="evil.example.com",
                ),
            },
        )
        self.assertEqual(bad_rpid_res.status_code, 401)

        # IDOR: Bob cannot authenticate with Alice's credential_id or delete it
        bob_reg_opt = self.client.post(
            "/api/app-lock/webauthn/register/options",
            headers=self.bob_headers,
        ).get_json()
        bob_priv, bob_cred_id, bob_reg = _build_p256_attestation(bob_reg_opt["options"]["challenge"])
        # Give Bob his own credential ID distinct from Alice's
        bob_reg_res = self.client.post(
            "/api/app-lock/webauthn/register/verify",
            headers=self.bob_headers,
            json={
                "challenge_id": bob_reg_opt["challenge_id"],
                "device_name": "Bob Key",
                "credential": {
                    **bob_reg,
                    "id": bytes_to_base64url(b"bob-unique-cred-123456"),
                    "rawId": bytes_to_base64url(b"bob-unique-cred-123456"),
                },
            },
        )
        # Verify Bob cannot delete Alice's passkey
        del_idor = self.client.delete(
            f"/api/app-lock/webauthn/credentials/{cred_db_id}",
            headers=self.bob_headers,
        )
        self.assertEqual(del_idor.status_code, 404)

        # Register a real Bob passkey with distinct credential id and test IDOR auth attempt
        bob_priv_real, _, bob_reg_real = _build_p256_attestation(
            self.client.post(
                "/api/app-lock/webauthn/register/options",
                headers=self.bob_headers,
            ).get_json()["options"]["challenge"]
        )
        # Directly create a valid Bob credential record to test /authenticate/verify IDOR isolation
        bob_cred = WebAuthnCredential(
            user_id=self.bob.id,
            credential_id=bytes_to_base64url(b"bob-cred-0001"),
            public_key=b"\x01\x02",
            sign_count=0,
        )
        db.session.add(bob_cred)
        db.session.commit()
        bob_auth_opt = self.client.post(
            "/api/app-lock/webauthn/authenticate/options",
            headers=self.bob_headers,
        ).get_json()
        idor_assertion = _build_p256_assertion(
            priv_key, cred_id, bob_auth_opt["options"]["challenge"], sign_count=6
        )
        idor_auth = self.client.post(
            "/api/app-lock/webauthn/authenticate/verify",
            headers=self.bob_headers,
            json={"challenge_id": bob_auth_opt["challenge_id"], "credential": idor_assertion},
        )
        self.assertEqual(idor_auth.status_code, 401)

        # Delete Alice's own passkey (disables lock since no PIN exists)
        del_ok = self.client.delete(
            f"/api/app-lock/webauthn/credentials/{cred_db_id}",
            headers=self.alice_headers,
        )
        self.assertEqual(del_ok.status_code, 200)
        self.assertEqual(del_ok.get_json()["status"]["passkey_count"], 0)
        self.assertFalse(del_ok.get_json()["status"]["biometric_lock_enabled"])

    def test_pin_set_rate_limit_enforced(self):
        limiter.reset()
        statuses = []
        for _ in range(12):
            res = self.client.post(
                "/api/app-lock/pin/set",
                headers=self.alice_headers,
                json={"pin": "invalid"},
            )
            statuses.append(res.status_code)
        self.assertIn(429, statuses)


if __name__ == "__main__":
    unittest.main()
