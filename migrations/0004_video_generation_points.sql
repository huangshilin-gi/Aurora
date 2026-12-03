CREATE TABLE video_generation_points (
    id UUID PRIMARY KEY,
    user_id UUID NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    provider_task_id TEXT,
    points INTEGER NOT NULL CHECK (points > 0),
    status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'succeeded', 'failed'))
);

CREATE INDEX video_generation_points_pending_user_idx
    ON video_generation_points (user_id) WHERE status = 'pending';
