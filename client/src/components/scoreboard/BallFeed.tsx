import type { BallRecord, CommentaryEntry } from "../../types/ball";

interface BallFeedProps {
  balls: BallRecord[];
  commentaryBySeq: Record<number, CommentaryEntry>;
}

function getPillInfo(ball: BallRecord): { label: string; className: string } {
  if (ball.isWicket) return { label: "W", className: "ball-pill wicket" };
  if (ball.extraType === "wide") return { label: `${ball.totalRuns}Wd`, className: "ball-pill extra" };
  if (ball.extraType === "no_ball") return { label: `${ball.totalRuns}Nb`, className: "ball-pill extra" };
  if (ball.extraType === "leg_bye") return { label: `${ball.extras}Lb`, className: "ball-pill extra" };
  if (ball.extraType === "bye") return { label: `${ball.extras}B`, className: "ball-pill extra" };
  if (ball.batRuns === 6) return { label: "6", className: "ball-pill six" };
  if (ball.batRuns === 4) return { label: "4", className: "ball-pill four" };
  return { label: String(ball.totalRuns), className: "ball-pill" };
}

export function BallFeed({ balls, commentaryBySeq }: BallFeedProps) {
  return (
    <section className="card" aria-label="Ball-by-ball commentary feed">
      <div className="card-header">
        <h2 className="card-title">Ball-by-Ball Feed</h2>
        <span className="brand-subtitle">{balls.length} recent deliveries</span>
      </div>

      {balls.length === 0 ? (
        <div className="empty-state">Waiting for the next delivery...</div>
      ) : (
        <div className="ball-list" role="log" aria-live="polite" aria-label="Recent deliveries">
          {balls.map((ball) => {
            const pill = getPillInfo(ball);
            const commentary = commentaryBySeq[ball.seq];
            return (
              <article key={ball.seq} className="ball-row" data-seq={ball.seq}>
                <div className={pill.className} aria-label={`Outcome ${pill.label}`}>
                  {pill.label}
                </div>
                <div>
                  <div className="ball-meta">
                    <span>
                      {ball.over}.{ball.ball} &middot; {ball.bowler} to {ball.batter}
                    </span>
                    <span className="brand-subtitle">
                      Inn {ball.innings} &middot; #{ball.seq}
                    </span>
                  </div>
                  <p className="ball-commentary">
                    {commentary ? (
                      <>
                        {commentary.commentary}{" "}
                        <span className="badge badge-ai">
                          {commentary.source === "ai" ? "AI" : "Auto"}
                        </span>
                      </>
                    ) : ball.commentary ? (
                      ball.commentary
                    ) : (
                      <span style={{ color: "var(--text-muted)" }}>
                        Generating commentary...
                      </span>
                    )}
                  </p>
                </div>
              </article>
            );
          })}
        </div>
      )}
    </section>
  );
}
