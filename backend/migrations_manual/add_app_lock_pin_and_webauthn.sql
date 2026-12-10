-- Idempotent PostgreSQL migration for server-side Argon2id App Lock PIN and WebAuthn Passkeys.
-- Do NOT execute directly on production without review and backup.

ALTER TABLE users ADD COLUMN IF NOT EXISTS app_lock_pin_hash VARCHAR(255);
ALTER TABLE users ADD COLUMN IF NOT EXISTS app_lock_failed_attempts INTEGER NOT NULL DEFAULT 0;
ALTER TABLE users ADD COLUMN IF NOT EXISTS app_lock_lockout_count INTEGER NOT NULL DEFAULT 0;
ALTER TABLE users ADD COLUMN IF NOT EXISTS app_lock_lockout_until TIMESTAMP;

CREATE TABLE IF NOT EXISTS webauthn_credentials (
    id SERIAL PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    credential_id VARCHAR(512) NOT NULL UNIQUE,
    public_key BYTEA NOT NULL,
    sign_count INTEGER NOT NULL DEFAULT 0,
    transports TEXT,
    device_name VARCHAR(120),
    backed_up BOOLEAN NOT NULL DEFAULT FALSE,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    last_used_at TIMESTAMP
);

CREATE INDEX IF NOT EXISTS ix_webauthn_credentials_user_id ON webauthn_credentials(user_id);
CREATE INDEX IF NOT EXISTS ix_webauthn_credentials_credential_id ON webauthn_credentials(credential_id);
