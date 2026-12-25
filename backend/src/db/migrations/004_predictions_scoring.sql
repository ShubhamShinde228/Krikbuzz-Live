-- Phase 5: Over predictions and persistent scoring.
-- Convention: innings and over_number are 1-based everywhere.

DROP INDEX IF EXISTS uq_predictions_no_over;
DROP INDEX IF EXISTS idx_predictions_match_status;

ALTER TABLE predictions DROP CONSTRAINT IF EXISTS uq_predictions_with_over;
ALTER TABLE predictions DROP CONSTRAINT IF EXISTS chk_predictions_type;
ALTER TABLE predictions DROP CONSTRAINT IF EXISTS chk_predictions_value_nonempty;
ALTER TABLE predictions DROP CONSTRAINT IF EXISTS chk_predictions_target_over;
ALTER TABLE predictions DROP CONSTRAINT IF EXISTS chk_predictions_status;
ALTER TABLE predictions DROP CONSTRAINT IF EXISTS chk_predictions_points;

ALTER TABLE predictions
  DROP COLUMN IF EXISTS prediction_type,
  DROP COLUMN IF EXISTS predicted_value,
  DROP COLUMN IF EXISTS target_over,
  DROP COLUMN IF EXISTS status,
  DROP COLUMN IF EXISTS points_awarded,
  DROP COLUMN IF EXISTS resolved_at;

ALTER TABLE predictions
  ADD COLUMN IF NOT EXISTS innings INTEGER NOT NULL DEFAULT 1,
  ADD COLUMN IF NOT EXISTS over_number INTEGER NOT NULL DEFAULT 1,
  ADD COLUMN IF NOT EXISTS bucket VARCHAR(8) NOT NULL DEFAULT '0-5',
  ADD COLUMN IF NOT EXISTS actual_runs INTEGER,
  ADD COLUMN IF NOT EXISTS actual_bucket VARCHAR(8),
  ADD COLUMN IF NOT EXISTS points INTEGER,
  ADD COLUMN IF NOT EXISTS scored_at TIMESTAMPTZ;

ALTER TABLE predictions ALTER COLUMN innings DROP DEFAULT;
ALTER TABLE predictions ALTER COLUMN over_number DROP DEFAULT;
ALTER TABLE predictions ALTER COLUMN bucket DROP DEFAULT;

ALTER TABLE predictions DROP CONSTRAINT IF EXISTS chk_predictions_innings;
ALTER TABLE predictions ADD CONSTRAINT chk_predictions_innings CHECK (innings >= 1);

ALTER TABLE predictions DROP CONSTRAINT IF EXISTS chk_predictions_over_number;
ALTER TABLE predictions ADD CONSTRAINT chk_predictions_over_number CHECK (over_number >= 1);

ALTER TABLE predictions DROP CONSTRAINT IF EXISTS chk_predictions_bucket;
ALTER TABLE predictions ADD CONSTRAINT chk_predictions_bucket CHECK (bucket IN ('0-5', '6-10', '11+'));

ALTER TABLE predictions DROP CONSTRAINT IF EXISTS chk_predictions_actual_runs;
ALTER TABLE predictions ADD CONSTRAINT chk_predictions_actual_runs CHECK (actual_runs IS NULL OR actual_runs >= 0);

ALTER TABLE predictions DROP CONSTRAINT IF EXISTS chk_predictions_actual_bucket;
ALTER TABLE predictions ADD CONSTRAINT chk_predictions_actual_bucket CHECK (
  actual_bucket IS NULL OR actual_bucket IN ('0-5', '6-10', '11+')
);

ALTER TABLE predictions DROP CONSTRAINT IF EXISTS chk_predictions_points;
ALTER TABLE predictions ADD CONSTRAINT chk_predictions_points CHECK (points IS NULL OR points IN (0, 3, 10));

ALTER TABLE predictions DROP CONSTRAINT IF EXISTS uq_predictions_match_user_innings_over;
ALTER TABLE predictions
  ADD CONSTRAINT uq_predictions_match_user_innings_over
  UNIQUE (match_id, user_id, innings, over_number);

CREATE INDEX IF NOT EXISTS idx_predictions_match_innings_over_unscored
  ON predictions (match_id, innings, over_number)
  WHERE scored_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_predictions_match_user_scored
  ON predictions (match_id, user_id)
  WHERE scored_at IS NOT NULL;
