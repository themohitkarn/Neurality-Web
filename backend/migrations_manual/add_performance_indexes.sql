-- Performance indexes for Neurality
-- Run manually against PostgreSQL/Neon

-- Session lookup by user
CREATE INDEX IF NOT EXISTS idx_device_sessions_user_id ON device_sessions(user_id);

-- Refresh token lookup
CREATE INDEX IF NOT EXISTS idx_device_sessions_refresh_token ON device_sessions(refresh_token);

-- OTP lookup by identifier + purpose
CREATE INDEX IF NOT EXISTS idx_otp_identifier_purpose ON otp_verifications(identifier, purpose, is_verified);

-- Feed query by user + chronological order
CREATE INDEX IF NOT EXISTS idx_posts_user_created ON posts(user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_reels_user_created ON reels(user_id, created_at DESC);

-- Follower relationship lookups
CREATE INDEX IF NOT EXISTS idx_followers_follower ON followers(follower_id);
CREATE INDEX IF NOT EXISTS idx_followers_followed ON followers(followed_id);

-- Like count queries
CREATE INDEX IF NOT EXISTS idx_post_likes_post ON post_likes(post_id);
CREATE INDEX IF NOT EXISTS idx_reel_likes_reel ON reel_likes(reel_id);

-- Notification feed
CREATE INDEX IF NOT EXISTS idx_notifications_user_created ON notifications(user_id, created_at DESC);

-- Block filtering
CREATE INDEX IF NOT EXISTS idx_blocked_users_blocker ON blocked_users(blocker_id);
CREATE INDEX IF NOT EXISTS idx_blocked_users_blocked ON blocked_users(blocked_id);

-- Run the duplicate checks below first. Resolve any returned rows before creating
-- these indexes; signup checks alone cannot prevent concurrent duplicate claims.
-- SELECT lower(username), count(*) FROM users GROUP BY lower(username) HAVING count(*) > 1;
-- SELECT lower(email), count(*) FROM users WHERE email IS NOT NULL GROUP BY lower(email) HAVING count(*) > 1;
-- SELECT phone_number, count(*) FROM users WHERE phone_number IS NOT NULL GROUP BY phone_number HAVING count(*) > 1;
CREATE UNIQUE INDEX IF NOT EXISTS uq_users_username_lower ON users (lower(username));
CREATE UNIQUE INDEX IF NOT EXISTS uq_users_email_lower ON users (lower(email)) WHERE email IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS uq_users_phone_number ON users (phone_number) WHERE phone_number IS NOT NULL;
