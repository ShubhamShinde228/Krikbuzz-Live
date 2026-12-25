import type { LeaderboardEntry } from "../../types/prediction";

interface LeaderboardCardProps {
  entries: LeaderboardEntry[];
}

export function LeaderboardCard({ entries }: LeaderboardCardProps) {
  return (
    <section className="card" aria-label="Prediction leaderboard">
      <div className="card-header">
        <h2 className="card-title">Live Leaderboard</h2>
        <span className="brand-subtitle">{entries.length} players</span>
      </div>

      {entries.length === 0 ? (
        <div className="empty-state">No predictions yet. Be the first to predict an over!</div>
      ) : (
        <table className="lb-table">
          <thead>
            <tr>
              <th scope="col">#</th>
              <th scope="col">Fan</th>
              <th scope="col" className="lb-num">Exact</th>
              <th scope="col" className="lb-num">Preds</th>
              <th scope="col" className="lb-num">Pts</th>
            </tr>
          </thead>
          <tbody>
            {entries.map((entry) => (
              <tr key={entry.user_id}>
                <td>{entry.rank}</td>
                <td>{entry.name}</td>
                <td className="lb-num">{entry.correct_predictions}</td>
                <td className="lb-num">{entry.total_predictions}</td>
                <td className="lb-num"><strong>{entry.total_points}</strong></td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  );
}
