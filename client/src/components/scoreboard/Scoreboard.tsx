import type { BallRecord } from "../../types/ball";
import type { MatchSummary } from "../../types/match";

interface ScoreboardProps {
  match: MatchSummary;
  latestBall: BallRecord | null;
}

function describeBallBadge(ball: BallRecord): string {
  if (ball.isWicket) return "W";
  if (ball.extraType === "wide") return `${ball.totalRuns}Wd`;
  if (ball.extraType === "no_ball") return `${ball.totalRuns}Nb`;
  if (ball.extraType === "leg_bye") return `${ball.extras}Lb`;
  if (ball.extraType === "bye") return `${ball.extras}B`;
  return String(ball.totalRuns);
}

export function Scoreboard({ match, latestBall }: ScoreboardProps) {
  const battingTeam = match.batting_team ?? match.team_a;
  const bowlingTeam = match.bowling_team ?? match.team_b;

  return (
    <section className="card scoreboard" aria-label="Live scoreboard">
      <div className="score-top">
        <div>
          <div className="score-team">
            {battingTeam} vs {bowlingTeam} &middot; Innings {match.current_innings}
          </div>
          <div className="score-main" data-testid="score-display">
            {match.runs}/{match.wickets}
          </div>
        </div>

        <div style={{ textAlign: "right" }}>
          <div className="stat-label">Overs ({match.overs_limit} max)</div>
          <div className="stat-value" style={{ fontSize: "1.5rem" }} data-testid="overs-display">
            {match.overs}
          </div>
        </div>
      </div>

      <div className="score-meta">
        <div className="stat">
          <span className="stat-label">Run Rate</span>
          <span className="stat-value" data-testid="run-rate-display">
            {match.run_rate.toFixed(2)}
          </span>
        </div>
        <div className="stat">
          <span className="stat-label">Venue</span>
          <span className="stat-value" style={{ fontSize: "0.9rem", fontWeight: 600 }}>
            {match.venue}
          </span>
        </div>
        {match.target !== null && (
          <div className="stat">
            <span className="stat-label">Target</span>
            <span className="stat-value">{match.target}</span>
          </div>
        )}
        {latestBall && (
          <div className="stat">
            <span className="stat-label">Last Ball</span>
            <span className="stat-value">
              {describeBallBadge(latestBall)} ({latestBall.over}.{latestBall.ball})
            </span>
          </div>
        )}
      </div>
    </section>
  );
}
