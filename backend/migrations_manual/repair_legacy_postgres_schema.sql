-- Legacy PostgreSQL/Neon schema repair for the current SQLAlchemy models.
-- Run as a script with autocommit; do not wrap this file in BEGIN/COMMIT because
-- CREATE INDEX CONCURRENTLY is not allowed inside a transaction block.
-- The preflight intentionally stops before any schema changes when identities duplicate.
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM users GROUP BY lower(username) HAVING count(*) > 1) THEN
        RAISE EXCEPTION 'Resolve case-insensitive duplicate usernames before migration';
    END IF;
    IF EXISTS (SELECT 1 FROM users WHERE email IS NOT NULL GROUP BY lower(email) HAVING count(*) > 1) THEN
        RAISE EXCEPTION 'Resolve case-insensitive duplicate emails before migration';
    END IF;
    IF EXISTS (SELECT 1 FROM users WHERE phone_number IS NOT NULL GROUP BY phone_number HAVING count(*) > 1) THEN
        RAISE EXCEPTION 'Resolve duplicate phone numbers before migration';
    END IF;
END $$;

-- Columns used by the auth route and newer serializers. The normalized fields
-- are maintained both by SQLAlchemy and a database trigger.
ALTER TABLE users ADD COLUMN IF NOT EXISTS username_lower VARCHAR(50);
ALTER TABLE users ADD COLUMN IF NOT EXISTS email_lower VARCHAR(120);
ALTER TABLE users ADD COLUMN IF NOT EXISTS read_receipts_enabled BOOLEAN NOT NULL DEFAULT TRUE;
ALTER TABLE users ADD COLUMN IF NOT EXISTS typing_indicators_enabled BOOLEAN NOT NULL DEFAULT TRUE;
ALTER TABLE users ADD COLUMN IF NOT EXISTS is_verified BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE users ADD COLUMN IF NOT EXISTS is_admin BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE users ADD COLUMN IF NOT EXISTS totp_secret VARCHAR(32);
ALTER TABLE users ADD COLUMN IF NOT EXISTS two_factor_enabled BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE users ADD COLUMN IF NOT EXISTS presence_status VARCHAR(20) NOT NULL DEFAULT 'offline';
ALTER TABLE users ADD COLUMN IF NOT EXISTS custom_status VARCHAR(100);
ALTER TABLE users ADD COLUMN IF NOT EXISTS status_emoji VARCHAR(20);
ALTER TABLE users ADD COLUMN IF NOT EXISTS last_active TIMESTAMP;
ALTER TABLE users ADD COLUMN IF NOT EXISTS last_login TIMESTAMP;
ALTER TABLE users ADD COLUMN IF NOT EXISTS last_ip VARCHAR(45);
ALTER TABLE users ADD COLUMN IF NOT EXISTS failed_login_attempts INTEGER NOT NULL DEFAULT 0;
ALTER TABLE users ADD COLUMN IF NOT EXISTS lockout_until TIMESTAMP;
ALTER TABLE users ADD COLUMN IF NOT EXISTS token_version INTEGER NOT NULL DEFAULT 1;
ALTER TABLE users ADD COLUMN IF NOT EXISTS who_can_comment VARCHAR(20) NOT NULL DEFAULT 'everyone';
ALTER TABLE users ADD COLUMN IF NOT EXISTS who_can_tag VARCHAR(20) NOT NULL DEFAULT 'everyone';
ALTER TABLE users ADD COLUMN IF NOT EXISTS story_privacy VARCHAR(20) NOT NULL DEFAULT 'everyone';
ALTER TABLE users ADD COLUMN IF NOT EXISTS fcm_token VARCHAR(255);
ALTER TABLE users ADD COLUMN IF NOT EXISTS theme_metadata TEXT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS interests TEXT;

UPDATE users
SET username_lower = lower(username), email_lower = lower(email)
WHERE username_lower IS DISTINCT FROM lower(username)
   OR email_lower IS DISTINCT FROM lower(email);
ALTER TABLE users ALTER COLUMN username_lower SET NOT NULL;

CREATE OR REPLACE FUNCTION neurality_sync_normalized_identity() RETURNS trigger AS $$
BEGIN
    NEW.username_lower := lower(NEW.username);
    NEW.email_lower := lower(NEW.email);
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;
DROP TRIGGER IF EXISTS trg_neurality_sync_normalized_identity ON users;
CREATE TRIGGER trg_neurality_sync_normalized_identity
BEFORE INSERT OR UPDATE OF username, email ON users
FOR EACH ROW EXECUTE FUNCTION neurality_sync_normalized_identity();

ALTER TABLE posts ADD COLUMN IF NOT EXISTS media_type VARCHAR(50) NOT NULL DEFAULT 'image';
ALTER TABLE posts ADD COLUMN IF NOT EXISTS width INTEGER;
ALTER TABLE posts ADD COLUMN IF NOT EXISTS height INTEGER;
ALTER TABLE posts ADD COLUMN IF NOT EXISTS aspect_ratio VARCHAR(20);
ALTER TABLE posts ADD COLUMN IF NOT EXISTS orientation VARCHAR(20);
ALTER TABLE posts ADD COLUMN IF NOT EXISTS audio_path VARCHAR(255);
ALTER TABLE posts ADD COLUMN IF NOT EXISTS is_muted BOOLEAN DEFAULT FALSE;
ALTER TABLE comments ADD COLUMN IF NOT EXISTS reel_id INTEGER REFERENCES reels(id) ON DELETE CASCADE;
ALTER TABLE reels ADD COLUMN IF NOT EXISTS cloudinary_public_id VARCHAR(255);
ALTER TABLE reels ADD COLUMN IF NOT EXISTS width INTEGER;
ALTER TABLE reels ADD COLUMN IF NOT EXISTS height INTEGER;
ALTER TABLE reels ADD COLUMN IF NOT EXISTS aspect_ratio VARCHAR(20) NOT NULL DEFAULT '9:16';
ALTER TABLE reels ADD COLUMN IF NOT EXISTS orientation VARCHAR(20) NOT NULL DEFAULT 'portrait';
ALTER TABLE reels ADD COLUMN IF NOT EXISTS is_muted BOOLEAN DEFAULT FALSE;
ALTER TABLE reels ADD COLUMN IF NOT EXISTS views_count INTEGER DEFAULT 0;
ALTER TABLE reels ADD COLUMN IF NOT EXISTS saves_count INTEGER DEFAULT 0;
ALTER TABLE reels ADD COLUMN IF NOT EXISTS duration FLOAT DEFAULT 15.0;
ALTER TABLE reels ADD COLUMN IF NOT EXISTS tags JSON;
ALTER TABLE stories ADD COLUMN IF NOT EXISTS media_type VARCHAR(50) NOT NULL DEFAULT 'image';
ALTER TABLE stories ADD COLUMN IF NOT EXISTS caption VARCHAR(500);
ALTER TABLE stories ADD COLUMN IF NOT EXISTS music JSON;
ALTER TABLE stories ADD COLUMN IF NOT EXISTS text_style JSON;
ALTER TABLE stories ADD COLUMN IF NOT EXISTS is_muted BOOLEAN DEFAULT FALSE;
ALTER TABLE stories ADD COLUMN IF NOT EXISTS post_id INTEGER REFERENCES posts(id) ON DELETE CASCADE;
ALTER TABLE stories ADD COLUMN IF NOT EXISTS reel_id INTEGER REFERENCES reels(id) ON DELETE CASCADE;

CREATE TABLE IF NOT EXISTS device_sessions (
    id VARCHAR(36) PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    ip_address VARCHAR(45), user_agent VARCHAR(255), device_name VARCHAR(100), location VARCHAR(100),
    last_active TIMESTAMP NOT NULL, refresh_token VARCHAR(255), created_at TIMESTAMP NOT NULL,
    expires_at TIMESTAMP
);
ALTER TABLE device_sessions ADD COLUMN IF NOT EXISTS refresh_token VARCHAR(255);
ALTER TABLE device_sessions ADD COLUMN IF NOT EXISTS expires_at TIMESTAMP;
UPDATE device_sessions SET expires_at = created_at + INTERVAL '30 days' WHERE expires_at IS NULL;
ALTER TABLE device_sessions ALTER COLUMN expires_at SET NOT NULL;

-- Tables missing from the legacy schema.sql. IF NOT EXISTS also keeps this safe
-- when app startup has already created one of them with db.create_all().
CREATE TABLE IF NOT EXISTS blocked_users (
    id SERIAL PRIMARY KEY, blocker_id INTEGER NOT NULL REFERENCES users(id),
    blocked_id INTEGER NOT NULL REFERENCES users(id), created_at TIMESTAMP NOT NULL,
    CONSTRAINT uq_blocked_user UNIQUE (blocker_id, blocked_id)
);
CREATE TABLE IF NOT EXISTS close_friends (
    id SERIAL PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id),
    friend_id INTEGER NOT NULL REFERENCES users(id), created_at TIMESTAMP NOT NULL,
    CONSTRAINT uq_close_friend UNIQUE (user_id, friend_id)
);
CREATE TABLE IF NOT EXISTS device_sessions (
    id VARCHAR(36) PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    ip_address VARCHAR(45), user_agent VARCHAR(255), device_name VARCHAR(100), location VARCHAR(100),
    last_active TIMESTAMP NOT NULL, refresh_token VARCHAR(255), created_at TIMESTAMP NOT NULL,
    expires_at TIMESTAMP NOT NULL
);
CREATE TABLE IF NOT EXISTS media_assets (
    id SERIAL PRIMARY KEY, media_key VARCHAR(500) NOT NULL,
    owner_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    conversation_id VARCHAR(64), created_at TIMESTAMP NOT NULL
);
CREATE TABLE IF NOT EXISTS notifications (
    id SERIAL PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id),
    actor_id INTEGER REFERENCES users(id), type VARCHAR(50) NOT NULL,
    target_type VARCHAR(50), target_id INTEGER, body VARCHAR(500), is_read BOOLEAN,
    created_at TIMESTAMP NOT NULL
);
CREATE TABLE IF NOT EXISTS reports (
    id SERIAL PRIMARY KEY, reporter_id INTEGER NOT NULL REFERENCES users(id),
    target_type VARCHAR(50) NOT NULL, target_id INTEGER NOT NULL, reason VARCHAR(50) NOT NULL,
    description VARCHAR(500), status VARCHAR(20), reviewed_by INTEGER REFERENCES users(id),
    created_at TIMESTAMP NOT NULL, resolved_at TIMESTAMP
);
CREATE TABLE IF NOT EXISTS story_highlights (
    id SERIAL PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id),
    title VARCHAR(100) NOT NULL, cover_image VARCHAR(255), created_at TIMESTAMP NOT NULL
);
CREATE TABLE IF NOT EXISTS hidden_contents (
    id SERIAL PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id),
    post_id INTEGER REFERENCES posts(id) ON DELETE CASCADE,
    reel_id INTEGER REFERENCES reels(id) ON DELETE CASCADE, created_at TIMESTAMP NOT NULL,
    CONSTRAINT uq_hidden_content UNIQUE (user_id, post_id, reel_id)
);
CREATE TABLE IF NOT EXISTS pinned_posts (
    id SERIAL PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id),
    post_id INTEGER NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
    position INTEGER NOT NULL, created_at TIMESTAMP NOT NULL,
    CONSTRAINT uq_pinned_post UNIQUE (user_id, post_id)
);
CREATE TABLE IF NOT EXISTS post_images (
    id SERIAL PRIMARY KEY, post_id INTEGER NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
    image_path VARCHAR(255) NOT NULL, media_type VARCHAR(50), width INTEGER, height INTEGER,
    position INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS post_reposts (
    user_id INTEGER NOT NULL REFERENCES users(id), post_id INTEGER NOT NULL REFERENCES posts(id),
    created_at TIMESTAMP NOT NULL DEFAULT now(), PRIMARY KEY (user_id, post_id)
);
CREATE TABLE IF NOT EXISTS reel_reposts (
    user_id INTEGER NOT NULL REFERENCES users(id), reel_id INTEGER NOT NULL REFERENCES reels(id),
    created_at TIMESTAMP NOT NULL DEFAULT now(), PRIMARY KEY (user_id, reel_id)
);
CREATE TABLE IF NOT EXISTS reel_views (
    id SERIAL PRIMARY KEY, reel_id INTEGER NOT NULL REFERENCES reels(id) ON DELETE CASCADE,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    watch_time INTEGER, completed BOOLEAN, viewed_at TIMESTAMP,
    CONSTRAINT uq_reel_view UNIQUE (reel_id, user_id)
);
CREATE TABLE IF NOT EXISTS saved_posts (
    id SERIAL PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id),
    post_id INTEGER REFERENCES posts(id) ON DELETE CASCADE,
    reel_id INTEGER REFERENCES reels(id) ON DELETE CASCADE, created_at TIMESTAMP NOT NULL
);
CREATE TABLE IF NOT EXISTS story_highlight_items (
    id SERIAL PRIMARY KEY,
    highlight_id INTEGER NOT NULL REFERENCES story_highlights(id) ON DELETE CASCADE,
    story_id INTEGER NOT NULL REFERENCES stories(id) ON DELETE CASCADE, position INTEGER
);
CREATE TABLE IF NOT EXISTS story_reactions (
    id SERIAL PRIMARY KEY, story_id INTEGER NOT NULL REFERENCES stories(id),
    user_id INTEGER NOT NULL REFERENCES users(id), emoji VARCHAR(10) NOT NULL, created_at TIMESTAMP
);
CREATE TABLE IF NOT EXISTS story_seen (
    id SERIAL PRIMARY KEY, story_id INTEGER NOT NULL REFERENCES stories(id),
    user_id INTEGER NOT NULL REFERENCES users(id), created_at TIMESTAMP
);

-- Complete the missing identity index and model indexes without blocking writes.
CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS uq_users_username_lower_col ON users(username_lower);
CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS uq_users_email_lower_col ON users(email_lower) WHERE email_lower IS NOT NULL;
CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS uq_users_phone_number ON users(phone_number) WHERE phone_number IS NOT NULL;
CREATE INDEX CONCURRENTLY IF NOT EXISTS ix_users_email ON users(email);
CREATE INDEX CONCURRENTLY IF NOT EXISTS ix_users_phone_number ON users(phone_number);
CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS ix_users_username ON users(username);
CREATE INDEX CONCURRENTLY IF NOT EXISTS ix_blocked_users_blocker_id ON blocked_users(blocker_id);
CREATE INDEX CONCURRENTLY IF NOT EXISTS ix_close_friends_user_id ON close_friends(user_id);
CREATE INDEX CONCURRENTLY IF NOT EXISTS ix_device_sessions_expires_at ON device_sessions(expires_at);
CREATE INDEX CONCURRENTLY IF NOT EXISTS ix_follow_requests_created_at ON follow_requests(created_at);
CREATE INDEX CONCURRENTLY IF NOT EXISTS ix_follow_requests_receiver_id ON follow_requests(receiver_id);
CREATE INDEX CONCURRENTLY IF NOT EXISTS ix_follow_requests_sender_id ON follow_requests(sender_id);
CREATE INDEX CONCURRENTLY IF NOT EXISTS ix_follow_requests_status ON follow_requests(status);
CREATE INDEX CONCURRENTLY IF NOT EXISTS ix_media_assets_conversation_id ON media_assets(conversation_id);
CREATE INDEX CONCURRENTLY IF NOT EXISTS ix_media_assets_created_at ON media_assets(created_at);
CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS ix_media_assets_media_key ON media_assets(media_key);
CREATE INDEX CONCURRENTLY IF NOT EXISTS ix_media_assets_owner_id ON media_assets(owner_id);
CREATE INDEX CONCURRENTLY IF NOT EXISTS ix_message_requests_created_at ON message_requests(created_at);
CREATE INDEX CONCURRENTLY IF NOT EXISTS ix_message_requests_receiver_id ON message_requests(receiver_id);
CREATE INDEX CONCURRENTLY IF NOT EXISTS ix_message_requests_sender_id ON message_requests(sender_id);
CREATE INDEX CONCURRENTLY IF NOT EXISTS ix_message_requests_status ON message_requests(status);
CREATE INDEX CONCURRENTLY IF NOT EXISTS ix_notifications_created_at ON notifications(created_at);
CREATE INDEX CONCURRENTLY IF NOT EXISTS ix_notifications_is_read ON notifications(is_read);
CREATE INDEX CONCURRENTLY IF NOT EXISTS ix_notifications_type ON notifications(type);
CREATE INDEX CONCURRENTLY IF NOT EXISTS ix_notifications_user_id ON notifications(user_id);
CREATE INDEX CONCURRENTLY IF NOT EXISTS ix_posts_created_at ON posts(created_at);
CREATE INDEX CONCURRENTLY IF NOT EXISTS ix_posts_user_id ON posts(user_id);
CREATE INDEX CONCURRENTLY IF NOT EXISTS ix_reels_created_at ON reels(created_at);
CREATE INDEX CONCURRENTLY IF NOT EXISTS ix_reels_user_id ON reels(user_id);
CREATE INDEX CONCURRENTLY IF NOT EXISTS ix_reels_views_count ON reels(views_count);
CREATE INDEX CONCURRENTLY IF NOT EXISTS ix_reports_reporter_id ON reports(reporter_id);
CREATE INDEX CONCURRENTLY IF NOT EXISTS ix_story_highlights_user_id ON story_highlights(user_id);
CREATE INDEX CONCURRENTLY IF NOT EXISTS ix_comments_created_at ON comments(created_at);
CREATE INDEX CONCURRENTLY IF NOT EXISTS ix_comments_post_id ON comments(post_id);
CREATE INDEX CONCURRENTLY IF NOT EXISTS ix_comments_reel_id ON comments(reel_id);
CREATE INDEX CONCURRENTLY IF NOT EXISTS ix_comments_user_id ON comments(user_id);
CREATE INDEX CONCURRENTLY IF NOT EXISTS ix_hidden_contents_user_id ON hidden_contents(user_id);
CREATE INDEX CONCURRENTLY IF NOT EXISTS ix_pinned_posts_user_id ON pinned_posts(user_id);
CREATE INDEX CONCURRENTLY IF NOT EXISTS ix_post_images_post_id ON post_images(post_id);
CREATE INDEX CONCURRENTLY IF NOT EXISTS ix_saved_posts_user_id ON saved_posts(user_id);
CREATE INDEX CONCURRENTLY IF NOT EXISTS ix_stories_created_at ON stories(created_at);
CREATE INDEX CONCURRENTLY IF NOT EXISTS ix_stories_expires_at ON stories(expires_at);
CREATE INDEX CONCURRENTLY IF NOT EXISTS ix_stories_user_id ON stories(user_id);
CREATE INDEX CONCURRENTLY IF NOT EXISTS ix_story_highlight_items_highlight_id ON story_highlight_items(highlight_id);
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_device_sessions_user_id ON device_sessions(user_id);
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_device_sessions_refresh_token ON device_sessions(refresh_token);
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_device_sessions_expires_at ON device_sessions(expires_at);
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_media_assets_owner_created ON media_assets(owner_id, created_at DESC);
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_media_assets_conversation ON media_assets(conversation_id);
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_otp_identifier_purpose ON otp_verifications(identifier, purpose, is_verified);
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_posts_user_created ON posts(user_id, created_at DESC);
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_reels_user_created ON reels(user_id, created_at DESC);
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_comments_post_created ON comments(post_id, created_at DESC);
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_comments_reel_created ON comments(reel_id, created_at DESC);
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_stories_user_expires_created ON stories(user_id, expires_at, created_at DESC);
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_followers_follower ON followers(follower_id);
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_followers_followed ON followers(followed_id);
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_post_likes_post ON post_likes(post_id);
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_reel_likes_reel ON reel_likes(reel_id);
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_notifications_user_created ON notifications(user_id, created_at DESC);
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_blocked_users_blocker ON blocked_users(blocker_id);
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_blocked_users_blocked ON blocked_users(blocked_id);
