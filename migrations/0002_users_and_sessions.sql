CREATE TABLE IF NOT EXISTS users (
    id UUID PRIMARY KEY,
    username TEXT NOT NULL,
    account TEXT NOT NULL,
    password_hash TEXT NOT NULL,
    invitation_code TEXT NOT NULL CHECK (invitation_code = '9999'),
    created_at_ms BIGINT NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS users_account_unique_idx
    ON users (LOWER(account));

CREATE TABLE IF NOT EXISTS auth_sessions (
    id UUID PRIMARY KEY,
    user_id UUID NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    token_hash TEXT NOT NULL UNIQUE,
    expires_at TIMESTAMPTZ NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS auth_sessions_user_id_idx
    ON auth_sessions (user_id);

ALTER TABLE canvas_assets
    ADD COLUMN IF NOT EXISTS owner_id TEXT NOT NULL DEFAULT 'admin';

CREATE INDEX IF NOT EXISTS canvas_assets_owner_created_idx
    ON canvas_assets (owner_id, created_at_ms DESC);
