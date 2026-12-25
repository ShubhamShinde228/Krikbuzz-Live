-- Phase 3: Align matches and balls tables for transactional ball simulation & sequence replay.
-- Convention: over_number and ball_number are 1-based everywhere (backend, WS, predictions, UI).

ALTER TABLE matches
  ADD COLUMN IF NOT EXISTS last_seq INTEGER NOT NULL DEFAULT 0;

ALTER TABLE matches DROP CONSTRAINT IF EXISTS chk_matches_last_seq;
ALTER TABLE matches ADD CONSTRAINT chk_matches_last_seq CHECK (last_seq >= 0);

-- Allow continuous demo simulation to cycle past innings 4 without resetting seq.
ALTER TABLE matches DROP CONSTRAINT IF EXISTS chk_matches_innings;
ALTER TABLE matches ADD CONSTRAINT chk_matches_innings CHECK (current_innings >= 1);

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = current_schema() AND table_name = 'balls' AND column_name = 'sequence_number'
  ) THEN
    ALTER TABLE balls DROP CONSTRAINT IF EXISTS uq_balls_match_sequence;
    DROP INDEX IF EXISTS idx_balls_match_sequence_desc;
    ALTER TABLE balls RENAME COLUMN sequence_number TO seq;
  END IF;

  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = current_schema() AND table_name = 'balls' AND column_name = 'striker_name'
  ) THEN
    ALTER TABLE balls RENAME COLUMN striker_name TO batter;
  END IF;

  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = current_schema() AND table_name = 'balls' AND column_name = 'bowler_name'
  ) THEN
    ALTER TABLE balls RENAME COLUMN bowler_name TO bowler;
  END IF;

  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = current_schema() AND table_name = 'balls' AND column_name = 'runs_scored'
  ) THEN
    ALTER TABLE balls RENAME COLUMN runs_scored TO bat_runs;
  END IF;
END $$;

ALTER TABLE balls
  ALTER COLUMN non_striker_name SET DEFAULT '';

ALTER TABLE balls
  ADD COLUMN IF NOT EXISTS total_runs INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS legal BOOLEAN NOT NULL DEFAULT TRUE,
  ADD COLUMN IF NOT EXISTS total_score_after INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS wickets_after INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS legal_balls_after INTEGER NOT NULL DEFAULT 0;

ALTER TABLE balls DROP CONSTRAINT IF EXISTS chk_balls_sequence_number;
ALTER TABLE balls DROP CONSTRAINT IF EXISTS chk_balls_seq;
ALTER TABLE balls ADD CONSTRAINT chk_balls_seq CHECK (seq >= 1);

ALTER TABLE balls DROP CONSTRAINT IF EXISTS uq_balls_match_seq;
ALTER TABLE balls ADD CONSTRAINT uq_balls_match_seq UNIQUE (match_id, seq);

ALTER TABLE balls DROP CONSTRAINT IF EXISTS chk_balls_innings;
ALTER TABLE balls ADD CONSTRAINT chk_balls_innings CHECK (innings >= 1);

ALTER TABLE balls DROP CONSTRAINT IF EXISTS chk_balls_over_number;
ALTER TABLE balls ADD CONSTRAINT chk_balls_over_number CHECK (over_number >= 1);

ALTER TABLE balls DROP CONSTRAINT IF EXISTS chk_balls_total_runs;
ALTER TABLE balls ADD CONSTRAINT chk_balls_total_runs CHECK (total_runs >= 0);

ALTER TABLE balls DROP CONSTRAINT IF EXISTS chk_balls_total_score_after;
ALTER TABLE balls ADD CONSTRAINT chk_balls_total_score_after CHECK (total_score_after >= 0);

ALTER TABLE balls DROP CONSTRAINT IF EXISTS chk_balls_wickets_after;
ALTER TABLE balls ADD CONSTRAINT chk_balls_wickets_after CHECK (wickets_after BETWEEN 0 AND 10);

ALTER TABLE balls DROP CONSTRAINT IF EXISTS chk_balls_legal_balls_after;
ALTER TABLE balls ADD CONSTRAINT chk_balls_legal_balls_after CHECK (legal_balls_after >= 0);

CREATE INDEX IF NOT EXISTS idx_balls_match_seq_asc
  ON balls (match_id, seq ASC);

CREATE INDEX IF NOT EXISTS idx_balls_match_seq_desc
  ON balls (match_id, seq DESC);
