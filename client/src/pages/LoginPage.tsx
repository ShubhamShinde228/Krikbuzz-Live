import { type FormEvent, useState } from "react";
import { ApiError } from "../services/api";

interface LoginPageProps {
  onLogin: (email: string, password: string) => Promise<void>;
  onNavigate: (page: "match" | "signup") => void;
}

export function LoginPage({ onLogin, onNavigate }: LoginPageProps) {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!email.trim() || !password) {
      setError("Please enter your email and password.");
      return;
    }

    setLoading(true);
    setError(null);
    try {
      await onLogin(email.trim(), password);
      onNavigate("match");
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Unable to log in.");
    } finally {
      setLoading(false);
    }
  };

  return (
    <main className="app-shell">
      <div className="card auth-page">
        <div className="card-header">
          <h1 className="card-title" style={{ fontSize: "1.25rem" }}>Log in to Krikbuzz Live</h1>
          <button type="button" className="btn btn-ghost btn-sm" onClick={() => onNavigate("match")}>
            Back
          </button>
        </div>

        <form onSubmit={handleSubmit} noValidate>
          <div className="field">
            <label htmlFor="login-email">Email</label>
            <input
              id="login-email"
              type="email"
              className="input"
              autoComplete="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              required
            />
          </div>

          <div className="field">
            <label htmlFor="login-password">Password</label>
            <input
              id="login-password"
              type="password"
              className="input"
              autoComplete="current-password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              required
            />
          </div>

          {error && (
            <div className="status-msg status-error" role="alert">
              {error}
            </div>
          )}

          <button type="submit" className="btn btn-primary" style={{ width: "100%", marginTop: 12 }} disabled={loading}>
            {loading ? "Signing in..." : "Log in"}
          </button>
        </form>

        <p className="brand-subtitle" style={{ textAlign: "center", marginTop: 16 }}>
          New here?{" "}
          <button type="button" className="btn btn-ghost btn-sm" onClick={() => onNavigate("signup")}>
            Create fan account
          </button>
        </p>
      </div>
    </main>
  );
}
