import { useState } from "react";
import { ApiError } from "../../services/api";
import { submitPrediction } from "../../services/predictionService";
import type { AuthUser } from "../../types/auth";
import type { BallRecord } from "../../types/ball";
import type { MatchSummary } from "../../types/match";
import type { PredictionBucket } from "../../types/prediction";

const BUCKETS: PredictionBucket[] = ["0-5", "6-10", "11+"];

interface PredictionCardProps {
  match: MatchSummary;
  latestBall: BallRecord | null;
  user: AuthUser | null;
  token: string | null;
  onRequireLogin: () => void;
}

export function computeUpcomingOver(match: MatchSummary, latestBall: BallRecord | null): number {
  const currentOver = Math.floor(match.balls_bowled / 6) + 1;
  const currentOverStarted =
    match.balls_bowled % 6 > 0 ||
    (latestBall !== null &&
      latestBall.innings === match.current_innings &&
      latestBall.over === currentOver);
  return currentOverStarted ? currentOver + 1 : currentOver;
}

export function PredictionCard({
  match,
  latestBall,
  user,
  token,
  onRequireLogin
}: PredictionCardProps) {
  const upcomingOver = computeUpcomingOver(match, latestBall);
  const inningsEnded =
    match.wickets >= 10 ||
    match.balls_bowled >= match.overs_limit * 6 ||
    upcomingOver > match.overs_limit;

  const [selectedBucket, setSelectedBucket] = useState<PredictionBucket>("6-10");
  const [submitting, setSubmitting] = useState(false);
  const [feedback, setFeedback] = useState<{ kind: "success" | "error" | "info"; text: string } | null>(null);

  const handleSubmit = async () => {
    if (!user || !token) {
      onRequireLogin();
      return;
    }
    if (user.role !== "fan") {
      setFeedback({ kind: "info", text: "Only fan accounts can submit over predictions." });
      return;
    }
    if (inningsEnded) {
      setFeedback({ kind: "info", text: "Current innings is ending. Wait for the next innings." });
      return;
    }

    setSubmitting(true);
    setFeedback(null);
    try {
      const res = await submitPrediction(
        match.id,
        { innings: match.current_innings, over: upcomingOver, bucket: selectedBucket },
        token
      );
      setFeedback({
        kind: "success",
        text: `Locked in "${res.prediction.bucket}" for Innings ${res.prediction.innings}, Over ${res.prediction.over}.`
      });
    } catch (err) {
      if (err instanceof ApiError) {
        if (err.code === "DUPLICATE_PREDICTION") {
          setFeedback({ kind: "info", text: "You already predicted this over." });
        } else if (err.status === 409) {
          setFeedback({ kind: "error", text: err.message });
        } else {
          setFeedback({ kind: "error", text: err.message });
        }
      } else {
        setFeedback({ kind: "error", text: "Could not submit prediction right now." });
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <section className="card" aria-label="Over predictions">
      <div className="card-header">
        <h2 className="card-title">Predict Next Over</h2>
        <span className="badge badge-demo">
          Inn {match.current_innings} &middot; Over {upcomingOver}
        </span>
      </div>

      <p className="brand-subtitle" style={{ marginBottom: 8 }}>
        Exact match: 10 pts &middot; Adjacent bucket: 3 pts
      </p>

      <div className="bucket-grid" role="group" aria-label="Predicted run buckets">
        {BUCKETS.map((bucket) => (
          <button
            key={bucket}
            type="button"
            className="bucket-btn"
            aria-pressed={selectedBucket === bucket}
            onClick={() => setSelectedBucket(bucket)}
            disabled={submitting || inningsEnded}
          >
            {bucket} runs
          </button>
        ))}
      </div>

      <button
        type="button"
        className="btn btn-primary"
        style={{ width: "100%" }}
        onClick={handleSubmit}
        disabled={submitting || inningsEnded}
      >
        {!user
          ? "Log in to Predict"
          : inningsEnded
            ? "Over Locked"
            : submitting
              ? "Submitting..."
              : `Submit Prediction (${selectedBucket})`}
      </button>

      {feedback && (
        <div
          className={`status-msg status-${feedback.kind}`}
          role="status"
          aria-live="polite"
        >
          {feedback.text}
        </div>
      )}
    </section>
  );
}
