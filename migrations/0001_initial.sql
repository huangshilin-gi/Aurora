CREATE TABLE IF NOT EXISTS canvases (
    id UUID PRIMARY KEY,
    owner_id TEXT NOT NULL DEFAULT 'admin',
    title TEXT NOT NULL,
    created_at_ms BIGINT NOT NULL,
    updated_at_ms BIGINT NOT NULL,
    sort_order_ms BIGINT NOT NULL,
    document JSONB NOT NULL,
    summary JSONB NOT NULL,
    CONSTRAINT canvases_document_id_matches
        CHECK (document->>'id' = id::text)
);

CREATE INDEX IF NOT EXISTS canvases_owner_sort_order_idx
    ON canvases (owner_id, sort_order_ms DESC);

CREATE TABLE IF NOT EXISTS creation_generations (
    id UUID PRIMARY KEY,
    owner_id TEXT NOT NULL DEFAULT 'admin',
    kind TEXT NOT NULL CHECK (kind IN ('image', 'video')),
    status TEXT NOT NULL CHECK (status IN ('generating', 'succeeded', 'failed')),
    created_at_ms BIGINT NOT NULL,
    updated_at_ms BIGINT NOT NULL,
    node JSONB NOT NULL
);

CREATE INDEX IF NOT EXISTS creation_generations_owner_created_idx
    ON creation_generations (owner_id, created_at_ms DESC);

CREATE TABLE IF NOT EXISTS canvas_assets (
    asset_id TEXT PRIMARY KEY,
    mime_type TEXT NOT NULL DEFAULT 'application/octet-stream',
    byte_length BIGINT NOT NULL CHECK (byte_length >= 0),
    content BYTEA NOT NULL,
    created_at_ms BIGINT NOT NULL
);
