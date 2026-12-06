-- Performance indexes for Neurality
-- Run manually against PostgreSQL/Neon
-- Run with psql/autocommit: CREATE INDEX CONCURRENTLY cannot run inside a transaction.

-- Device-session expiry migration for existing installs. Do this before indexing expires_at.
ALTER TABLE device_sessions ADD COLUMN IF NOT EXISTS expires_at TIMESTAMP;
UPDATE device_sessions SET expires_at = created_at + INTERVAL '30 days' WHERE expires_at IS NULL;
ALTER TABLE users ADD COLUMN IF NOT EXISTS interests TEXT;

-- Local media authorization metadata (normally created automatically on app startup).
CREATE TABLE IF NOT EXISTS media_assets (
    id BIGSERIAL PRIMARY KEY,
    media_key VARCHAR(500) NOT NULL UNIQUE,
    owner_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    conversation_id VARCHAR(64),
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- Session lookup by user
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_device_sessions_user_id ON device_sessions(user_id);

-- Refresh token lookup
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_device_sessions_refresh_token ON device_sessions(refresh_token);
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_device_sessions_expires_at ON device_sessions(expires_at);
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_media_assets_owner_created ON media_assets(owner_id, created_at DESC);
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_media_assets_conversation ON media_assets(conversation_id);

-- OTP lookup by identifier + purpose
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_otp_identifier_purpose ON otp_verifications(identifier, purpose, is_verified);

-- Feed query by user + chronological order
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_posts_user_created ON posts(user_id, created_at DESC);
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_reels_user_created ON reels(user_id, created_at DESC);
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_comments_post_created ON comments(post_id, created_at DESC);
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_comments_reel_created ON comments(reel_id, created_at DESC);
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_stories_user_expires_created ON stories(user_id, expires_at, created_at DESC);

-- Follower relationship lookups
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_followers_follower ON followers(follower_id);
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_followers_followed ON followers(followed_id);

-- Like count queries
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_post_likes_post ON post_likes(post_id);
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_reel_likes_reel ON reel_likes(reel_id);

-- Notification feed
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_notifications_user_created ON notifications(user_id, created_at DESC);

-- Block filtering
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_blocked_users_blocker ON blocked_users(blocker_id);
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_blocked_users_blocked ON blocked_users(blocked_id);

-- Run the duplicate checks below first. Resolve any returned rows before creating
-- these indexes; signup checks alone cannot prevent concurrent duplicate claims.
SELECT lower(username), count(*) FROM users GROUP BY lower(username) HAVING count(*) > 1;
SELECT lower(email), count(*) FROM users WHERE email IS NOT NULL GROUP BY lower(email) HAVING count(*) > 1;
SELECT phone_number, count(*) FROM users WHERE phone_number IS NOT NULL GROUP BY phone_number HAVING count(*) > 1;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM users GROUP BY lower(username) HAVING count(*) > 1) THEN
        RAISE EXCEPTION 'Resolve duplicate case-insensitive usernames before continuing';
    END IF;
    IF EXISTS (SELECT 1 FROM users WHERE email IS NOT NULL GROUP BY lower(email) HAVING count(*) > 1) THEN
        RAISE EXCEPTION 'Resolve duplicate case-insensitive emails before continuing';
    END IF;
    IF EXISTS (SELECT 1 FROM users WHERE phone_number IS NOT NULL GROUP BY phone_number HAVING count(*) > 1) THEN
        RAISE EXCEPTION 'Resolve duplicate phone numbers before continuing';
    END IF;
END $$;
CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS uq_users_username_lower ON users (lower(username));
CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS uq_users_email_lower ON users (lower(email)) WHERE email IS NOT NULL;
CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS uq_users_phone_number ON users (phone_number) WHERE phone_number IS NOT NULL;
