-- Phase 7: Persistent outbox/job table for asynchronous AI ball commentary.

CREATE TABLE IF NOT EXISTS ball_commentaries (
  id BIGSERIAL PRIMARY KEY,
  match_id VARCHAR(64) NOT NULL,
  seq INTEGER NOT NULL,
  commentary TEXT,
  status VARCHAR(16) NOT NULL DEFAULT 'pending',
  source VARCHAR(16),
  attempts INTEGER NOT NULL DEFAULT 0,
  available_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  locked_until TIMESTAMPTZ,
  last_error_code VARCHAR(40),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT fk_ball_commentaries_ball
    FOREIGN KEY (match_id, seq) REFERENCES balls(match_id, seq) ON DELETE CASCADE,
  CONSTRAINT uq_ball_commentaries_match_seq UNIQUE (match_id, seq),
  CONSTRAINT chk_ball_commentaries_status CHECK (status IN ('pending', 'processing', 'completed')),
  CONSTRAINT chk_ball_commentaries_source CHECK (source IS NULL OR source IN ('ai', 'fallback')),
  CONSTRAINT chk_ball_commentaries_attempts CHECK (attempts >= 0),
  CONSTRAINT chk_ball_commentaries_completed CHECK (
    status <> 'completed' OR (commentary IS NOT NULL AND source IS NOT NULL)
  )
);

CREATE INDEX IF NOT EXISTS idx_ball_commentaries_claimable
  ON ball_commentaries (status, available_at ASC, locked_until ASC, seq ASC)
  WHERE status IN ('pending', 'processing');

CREATE INDEX IF NOT EXISTS idx_ball_commentaries_match_seq_asc
  ON ball_commentaries (match_id, seq ASC)
  WHERE status = 'completed';
