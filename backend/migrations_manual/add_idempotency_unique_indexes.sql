-- Idempotent unique indexes and duplicate cleanup for Neurality (PostgreSQL/Neon).
-- Do NOT wrap this file in BEGIN/COMMIT because CREATE UNIQUE INDEX CONCURRENTLY
-- cannot execute inside an explicit transaction block. Run with psql autocommit.
-- IMPORTANT: Review and back up before running against production.

-- 1. De-duplicate saved_posts rows for post saves (keep earliest row per user+post).
DELETE FROM saved_posts
WHERE id IN (
    SELECT id
    FROM (
        SELECT id,
               ROW_NUMBER() OVER (PARTITION BY user_id, post_id ORDER BY created_at ASC, id ASC) AS rn
        FROM saved_posts
        WHERE post_id IS NOT NULL
    ) ranked
    WHERE ranked.rn > 1
);

-- 2. De-duplicate saved_posts rows for reel saves (keep earliest row per user+reel).
DELETE FROM saved_posts
WHERE id IN (
    SELECT id
    FROM (
        SELECT id,
               ROW_NUMBER() OVER (PARTITION BY user_id, reel_id ORDER BY created_at ASC, id ASC) AS rn
        FROM saved_posts
        WHERE reel_id IS NOT NULL
    ) ranked
    WHERE ranked.rn > 1
);

-- 3. De-duplicate story_reactions rows per user+story (keep newest reaction emoji).
DELETE FROM story_reactions
WHERE id IN (
    SELECT id
    FROM (
        SELECT id,
               ROW_NUMBER() OVER (PARTITION BY user_id, story_id ORDER BY created_at DESC, id DESC) AS rn
        FROM story_reactions
    ) ranked
    WHERE ranked.rn > 1
);

-- 4. De-duplicate story_seen rows per user+story (keep earliest view timestamp).
DELETE FROM story_seen
WHERE id IN (
    SELECT id
    FROM (
        SELECT id,
               ROW_NUMBER() OVER (PARTITION BY user_id, story_id ORDER BY created_at ASC, id ASC) AS rn
        FROM story_seen
    ) ranked
    WHERE ranked.rn > 1
);

-- 5. Create idempotent unique indexes concurrently without blocking concurrent reads/writes.
CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS uq_saved_post_user_post
    ON saved_posts (user_id, post_id)
    WHERE post_id IS NOT NULL;

CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS uq_saved_post_user_reel
    ON saved_posts (user_id, reel_id)
    WHERE reel_id IS NOT NULL;

CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS uq_story_reaction_user_story
    ON story_reactions (user_id, story_id);

CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS uq_story_seen_user_story
    ON story_seen (user_id, story_id);
