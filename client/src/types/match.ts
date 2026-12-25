export interface MatchSummary {
  id: string;
  title: string;
  team_a: string;
  team_b: string;
  format: string;
  overs_limit: number;
  venue: string;
  status: string;
  batting_team: string | null;
  bowling_team: string | null;
  current_innings: number;
  runs: number;
  wickets: number;
  balls_bowled: number;
  last_seq: number;
  target: number | null;
  result_summary: string | null;
  overs: string;
  run_rate: number;
  created_at: string;
  updated_at: string;
}

export interface MatchesResponse {
  matches: MatchSummary[];
}
