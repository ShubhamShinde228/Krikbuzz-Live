-- Krikbuzz Live initial schema (PostgreSQL 13+)

CREATE TABLE IF NOT EXISTS users (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  username VARCHAR(40) NOT NULL UNIQUE,
  email VARCHAR(255) NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  role VARCHAR(20) NOT NULL DEFAULT 'user',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT chk_users_username_len CHECK (char_length(trim(username)) >= 3),
  CONSTRAINT chk_users_email_nonempty CHECK (char_length(trim(email)) >= 5 AND position('@' IN email) > 1),
  CONSTRAINT chk_users_role CHECK (role IN ('user', 'scorer', 'admin'))
);

CREATE TABLE IF NOT EXISTS matches (
  id VARCHAR(64) PRIMARY KEY,
  title VARCHAR(160) NOT NULL,
  team_a VARCHAR(80) NOT NULL,
  team_b VARCHAR(80) NOT NULL,
  format VARCHAR(16) NOT NULL DEFAULT 'T20',
  overs_limit INTEGER NOT NULL DEFAULT 20,
  venue VARCHAR(160) NOT NULL DEFAULT 'TBD',
  status VARCHAR(20) NOT NULL DEFAULT 'scheduled',
  batting_team VARCHAR(80),
  bowling_team VARCHAR(80),
  current_innings INTEGER NOT NULL DEFAULT 1,
  runs INTEGER NOT NULL DEFAULT 0,
  wickets INTEGER NOT NULL DEFAULT 0,
  balls_bowled INTEGER NOT NULL DEFAULT 0,
  target INTEGER,
  result_summary VARCHAR(240),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT chk_matches_id_nonempty CHECK (char_length(trim(id)) >= 1),
  CONSTRAINT chk_matches_teams_distinct CHECK (lower(trim(team_a)) <> lower(trim(team_b))),
  CONSTRAINT chk_matches_format CHECK (format IN ('T20', 'ODI', 'TEST', 'OTHER')),
  CONSTRAINT chk_matches_overs_limit CHECK (overs_limit > 0),
  CONSTRAINT chk_matches_status CHECK (status IN ('scheduled', 'live', 'completed', 'abandoned')),
  CONSTRAINT chk_matches_innings CHECK (current_innings BETWEEN 1 AND 4),
  CONSTRAINT chk_matches_runs CHECK (runs >= 0),
  CONSTRAINT chk_matches_wickets CHECK (wickets BETWEEN 0 AND 10),
  CONSTRAINT chk_matches_balls_bowled CHECK (balls_bowled >= 0),
  CONSTRAINT chk_matches_target CHECK (target IS NULL OR target > 0)
);

CREATE TABLE IF NOT EXISTS balls (
  id BIGSERIAL PRIMARY KEY,
  match_id VARCHAR(64) NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
  innings INTEGER NOT NULL,
  over_number INTEGER NOT NULL,
  ball_number INTEGER NOT NULL,
  sequence_number INTEGER NOT NULL,
  striker_name VARCHAR(80) NOT NULL,
  non_striker_name VARCHAR(80) NOT NULL,
  bowler_name VARCHAR(80) NOT NULL,
  runs_scored INTEGER NOT NULL DEFAULT 0,
  extras INTEGER NOT NULL DEFAULT 0,
  extra_type VARCHAR(16),
  is_wicket BOOLEAN NOT NULL DEFAULT FALSE,
  wicket_type VARCHAR(40),
  commentary TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_balls_match_sequence UNIQUE (match_id, sequence_number),
  CONSTRAINT chk_balls_innings CHECK (innings BETWEEN 1 AND 4),
  CONSTRAINT chk_balls_over_number CHECK (over_number >= 0),
  CONSTRAINT chk_balls_ball_number CHECK (ball_number >= 1),
  CONSTRAINT chk_balls_sequence_number CHECK (sequence_number >= 1),
  CONSTRAINT chk_balls_runs_scored CHECK (runs_scored >= 0),
  CONSTRAINT chk_balls_extras CHECK (extras >= 0),
  CONSTRAINT chk_balls_extra_type CHECK (
    extra_type IS NULL OR extra_type IN ('wide', 'no_ball', 'bye', 'leg_bye', 'penalty')
  ),
  CONSTRAINT chk_balls_wicket_type CHECK (
    (is_wicket = FALSE AND wicket_type IS NULL) OR (is_wicket = TRUE)
  )
);

CREATE TABLE IF NOT EXISTS predictions (
  id BIGSERIAL PRIMARY KEY,
  match_id VARCHAR(64) NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  prediction_type VARCHAR(32) NOT NULL,
  predicted_value VARCHAR(120) NOT NULL,
  target_over INTEGER,
  status VARCHAR(16) NOT NULL DEFAULT 'pending',
  points_awarded INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  resolved_at TIMESTAMPTZ,
  CONSTRAINT uq_predictions_with_over UNIQUE (match_id, user_id, prediction_type, target_over),
  CONSTRAINT chk_predictions_type CHECK (
    prediction_type IN ('match_winner', 'next_over_runs', 'next_ball_outcome', 'toss_winner')
  ),
  CONSTRAINT chk_predictions_value_nonempty CHECK (char_length(trim(predicted_value)) >= 1),
  CONSTRAINT chk_predictions_target_over CHECK (target_over IS NULL OR target_over >= 0),
  CONSTRAINT chk_predictions_status CHECK (status IN ('pending', 'won', 'lost', 'void')),
  CONSTRAINT chk_predictions_points CHECK (points_awarded >= 0)
);

CREATE TABLE IF NOT EXISTS chat_messages (
  id BIGSERIAL PRIMARY KEY,
  match_id VARCHAR(64) NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
  user_id UUID REFERENCES users(id) ON DELETE SET NULL,
  sender_name VARCHAR(60) NOT NULL,
  message TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT chk_chat_sender_nonempty CHECK (char_length(trim(sender_name)) >= 1),
  CONSTRAINT chk_chat_message_len CHECK (char_length(trim(message)) BETWEEN 1 AND 500)
);

-- Indexes for foreign keys and high-frequency query paths
CREATE INDEX IF NOT EXISTS idx_matches_status_created_at
  ON matches (status, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_balls_match_sequence_desc
  ON balls (match_id, sequence_number DESC);

CREATE INDEX IF NOT EXISTS idx_balls_match_innings_over
  ON balls (match_id, innings, over_number, ball_number);

CREATE INDEX IF NOT EXISTS idx_predictions_match_status
  ON predictions (match_id, status);

CREATE INDEX IF NOT EXISTS idx_predictions_user_created_at
  ON predictions (user_id, created_at DESC);

-- Prevent duplicate predictions when target_over IS NULL (NULL != NULL in UNIQUE constraints)
CREATE UNIQUE INDEX IF NOT EXISTS uq_predictions_no_over
  ON predictions (match_id, user_id, prediction_type)
  WHERE target_over IS NULL;

CREATE INDEX IF NOT EXISTS idx_chat_messages_match_created_at
  ON chat_messages (match_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_chat_messages_user_id
  ON chat_messages (user_id);
