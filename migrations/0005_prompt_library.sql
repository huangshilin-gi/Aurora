CREATE TABLE IF NOT EXISTS prompt_library (
    id UUID PRIMARY KEY,
    owner_id UUID NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 80),
    description TEXT NOT NULL DEFAULT '' CHECK (length(description) <= 500),
    content TEXT NOT NULL CHECK (length(content) <= 100000),
    created_at_ms BIGINT NOT NULL,
    updated_at_ms BIGINT NOT NULL
);

CREATE INDEX IF NOT EXISTS prompt_library_owner_updated_idx
    ON prompt_library (owner_id, updated_at_ms DESC, created_at_ms DESC);

CREATE INDEX IF NOT EXISTS prompt_library_owner_name_idx
    ON prompt_library (owner_id, LOWER(name));
