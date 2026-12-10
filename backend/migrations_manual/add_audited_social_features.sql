-- Neurality audited features. PostgreSQL only. Idempotent; review and back up before applying.
-- This file is intentionally not executed by application startup or by this task.

CREATE TABLE IF NOT EXISTS muted_users (
    id SERIAL PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    muted_user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT uq_muted_user UNIQUE (user_id, muted_user_id),
    CONSTRAINT ck_muted_user_not_self CHECK (user_id <> muted_user_id)
);
CREATE INDEX IF NOT EXISTS ix_muted_users_user_id ON muted_users(user_id);
CREATE INDEX IF NOT EXISTS ix_muted_users_muted_user_id ON muted_users(muted_user_id);

CREATE TABLE IF NOT EXISTS restricted_users (
    id SERIAL PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    restricted_user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT uq_restricted_user UNIQUE (user_id, restricted_user_id),
    CONSTRAINT ck_restricted_user_not_self CHECK (user_id <> restricted_user_id)
);
CREATE INDEX IF NOT EXISTS ix_restricted_users_user_id ON restricted_users(user_id);
CREATE INDEX IF NOT EXISTS ix_restricted_users_restricted_user_id ON restricted_users(restricted_user_id);

CREATE TABLE IF NOT EXISTS support_tickets (
    id SERIAL PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    subject VARCHAR(160) NOT NULL,
    message VARCHAR(4000) NOT NULL,
    status VARCHAR(20) NOT NULL DEFAULT 'open',
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS ix_support_tickets_user_id ON support_tickets(user_id);
CREATE INDEX IF NOT EXISTS ix_support_tickets_status ON support_tickets(status);
CREATE INDEX IF NOT EXISTS ix_support_tickets_created_at ON support_tickets(created_at);

ALTER TABLE reels ADD COLUMN IF NOT EXISTS is_archived BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE reels ADD COLUMN IF NOT EXISTS comments_enabled BOOLEAN NOT NULL DEFAULT TRUE;
CREATE INDEX IF NOT EXISTS ix_reels_is_archived ON reels(is_archived);

CREATE TABLE IF NOT EXISTS pinned_reels (
    id SERIAL PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    reel_id INTEGER NOT NULL REFERENCES reels(id) ON DELETE CASCADE,
    position INTEGER NOT NULL DEFAULT 0,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT uq_pinned_reel UNIQUE (user_id, reel_id)
);
CREATE INDEX IF NOT EXISTS ix_pinned_reels_user_id ON pinned_reels(user_id);

-- disappearing timers and full-text message search
ALTER TABLE message_requests ADD COLUMN IF NOT EXISTS first_message VARCHAR(500);
ALTER TABLE chat_settings ADD COLUMN IF NOT EXISTS disappearing_timer INTEGER NOT NULL DEFAULT 0;
ALTER TABLE conversation_members ADD COLUMN IF NOT EXISTS last_read_at TIMESTAMP;
ALTER TABLE messages ADD COLUMN IF NOT EXISTS expires_at TIMESTAMP;
ALTER TABLE messages ADD COLUMN IF NOT EXISTS is_edited BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE messages ADD COLUMN IF NOT EXISTS is_pinned BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE messages ADD COLUMN IF NOT EXISTS search_vector tsvector
    GENERATED ALWAYS AS (to_tsvector('simple', coalesce(content, ''))) STORED;
CREATE INDEX IF NOT EXISTS ix_messages_search_vector ON messages USING GIN(search_vector);
CREATE INDEX IF NOT EXISTS ix_messages_conversation_created ON messages(conversation_id, created_at DESC);

CREATE TABLE IF NOT EXISTS unread_counters (
    id TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
    count INTEGER NOT NULL DEFAULT 0,
    last_message_id TEXT,
    updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT uq_unread_counters_user_conv UNIQUE (user_id, conversation_id)
);

CREATE TABLE IF NOT EXISTS message_deletions (
    id TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
    message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    deleted_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT uq_message_deletion_user UNIQUE (message_id, user_id)
);
CREATE TABLE IF NOT EXISTS message_reads (
    id TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
    message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    read_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT uq_message_read_user UNIQUE (message_id, user_id)
);
CREATE TABLE IF NOT EXISTS pinned_messages (
    id TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
    conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
    message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
    pinned_by INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    pinned_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT uq_pinned_message_conversation UNIQUE (conversation_id, message_id)
);
CREATE INDEX IF NOT EXISTS ix_message_deletions_user_message ON message_deletions(user_id, message_id);
CREATE INDEX IF NOT EXISTS ix_message_reads_user_read_at ON message_reads(user_id, read_at DESC);
CREATE INDEX IF NOT EXISTS ix_pinned_messages_conversation_time ON pinned_messages(conversation_id, pinned_at DESC);

-- Fail before creating case-insensitive unique indexes if legacy duplicates need manual resolution.
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM users GROUP BY lower(username) HAVING count(*) > 1) THEN
        RAISE EXCEPTION 'Duplicate usernames ignoring case exist; resolve them before this migration.';
    END IF;
    IF EXISTS (SELECT 1 FROM users WHERE email IS NOT NULL GROUP BY lower(email) HAVING count(*) > 1) THEN
        RAISE EXCEPTION 'Duplicate emails ignoring case exist; resolve them before this migration.';
    END IF;
END $$;
CREATE UNIQUE INDEX IF NOT EXISTS uq_users_username_lower_audited ON users(lower(username));
CREATE UNIQUE INDEX IF NOT EXISTS uq_users_email_lower_audited ON users(lower(email)) WHERE email IS NOT NULL;
