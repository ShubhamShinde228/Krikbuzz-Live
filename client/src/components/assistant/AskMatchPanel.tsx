import { type FormEvent, useState } from "react";
import { askMatchQuestion } from "../../services/aiService";
import { ApiError } from "../../services/api";

const SUGGESTED_QUESTIONS = [
  "Who is the top scorer?",
  "What is the current score?",
  "How many wickets have fallen?",
  "What is the current run rate?",
  "How many overs have been completed?"
];

interface AskMatchPanelProps {
  matchId: string;
}

export function AskMatchPanel({ matchId }: AskMatchPanelProps) {
  const [question, setQuestion] = useState("");
  const [answer, setAnswer] = useState<string | null>(null);
  const [asking, setAsking] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submitQuestion = async (q: string) => {
    const trimmed = q.trim();
    if (!trimmed || asking) {
      return;
    }
    setQuestion(trimmed);
    setAsking(true);
    setError(null);
    setAnswer(null);

    try {
      const res = await askMatchQuestion(matchId, trimmed);
      setAnswer(res.answer);
    } catch (err) {
      if (err instanceof ApiError) {
        setError(err.message);
      } else {
        setError("Could not reach Ask the Match right now.");
      }
    } finally {
      setAsking(false);
    }
  };

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    void submitQuestion(question);
  };

  return (
    <section className="card" aria-label="Ask the Match AI assistant">
      <div className="card-header">
        <h2 className="card-title">Ask the Match</h2>
        <span className="badge badge-ai">SQL-Grounded</span>
      </div>

      <div className="chip-row" aria-label="Suggested questions">
        {SUGGESTED_QUESTIONS.map((q) => (
          <button
            key={q}
            type="button"
            className="chip-btn"
            disabled={asking}
            onClick={() => void submitQuestion(q)}
          >
            {q}
          </button>
        ))}
      </div>

      <form onSubmit={handleSubmit}>
        <label htmlFor="ask-input" className="sr-only">
          Ask a question about the match
        </label>
        <div style={{ display: "flex", gap: 8 }}>
          <input
            id="ask-input"
            type="text"
            className="input"
            placeholder="Ask about score, top scorer, wickets..."
            value={question}
            maxLength={300}
            onChange={(e) => setQuestion(e.target.value)}
            disabled={asking}
          />
          <button type="submit" className="btn btn-secondary" disabled={asking || !question.trim()}>
            {asking ? "..." : "Ask"}
          </button>
        </div>
      </form>

      {error && (
        <div className="status-msg status-error" role="alert">
          {error}
        </div>
      )}

      {answer && (
        <div className="answer-box" role="status" aria-live="polite">
          {answer}
        </div>
      )}
    </section>
  );
}
