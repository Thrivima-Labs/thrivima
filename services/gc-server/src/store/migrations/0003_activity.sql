-- Schema version 3: member activity, invitation emails, review verdict
-- history and lesson progress.

-- When the user last made an authenticated request (refreshed at most once a
-- minute). NULL until their first request after this migration.
ALTER TABLE users ADD COLUMN last_active_at INTEGER;

-- When the invitation was last emailed (NULL: never; the admin shares the
-- sign-up link themselves).
ALTER TABLE invites ADD COLUMN sent_at INTEGER;

-- Every verdict a reviewer gave, in order. review_reviewers keeps only the
-- latest state per reviewer (the merge gate reads it); this is the record
-- the review timeline shows.
CREATE TABLE IF NOT EXISTS review_verdicts (
    id         TEXT PRIMARY KEY,
    review_id  TEXT NOT NULL REFERENCES reviews(id) ON DELETE CASCADE,
    user_id    TEXT NOT NULL REFERENCES users(id),
    verdict    TEXT NOT NULL,            -- approved | changes_requested
    comment_id TEXT,                     -- the comment posted with it, if any
    created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS review_verdicts_review ON review_verdicts(review_id, created_at);

-- Reviews from before version 3 kept only each reviewer's latest verdict:
-- that one is all the history there is.
INSERT INTO review_verdicts (id, review_id, user_id, verdict, comment_id, created_at)
SELECT lower(hex(randomblob(16))), review_id, user_id, state, NULL, updated_at
FROM review_reviewers WHERE state IN ('approved', 'changes_requested');

-- Learn: how far each lesson got, per account. Mirrors the browser's record
-- (apps/web/src/learn/progress.ts): the best run, and the first completion.
CREATE TABLE IF NOT EXISTS lesson_progress (
    user_id      TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    lesson_id    TEXT NOT NULL,
    done         INTEGER NOT NULL,
    total        INTEGER NOT NULL,
    completed_at INTEGER,
    updated_at   INTEGER NOT NULL,
    PRIMARY KEY (user_id, lesson_id)
);
