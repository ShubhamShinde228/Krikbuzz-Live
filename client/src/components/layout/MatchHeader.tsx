import type { WsConnectionStatus } from "../../hooks/useWebSocket";
import type { AuthUser } from "../../types/auth";

interface MatchHeaderProps {
  wsStatus: WsConnectionStatus;
  user: AuthUser | null;
  onNavigate: (page: "match" | "login" | "signup") => void;
  onLogout: () => void;
  onSimulate?: () => void;
  simulating?: boolean;
}

export function MatchHeader({
  wsStatus,
  user,
  onNavigate,
  onLogout,
  onSimulate,
  simulating = false
}: MatchHeaderProps) {
  const statusBadge =
    wsStatus === "connected" ? (
      <span className="badge badge-live" role="status" aria-live="polite">
        <span className="badge-dot" aria-hidden="true" />
        LIVE
      </span>
    ) : wsStatus === "reconnecting" || wsStatus === "connecting" ? (
      <span className="badge badge-warn" role="status" aria-live="polite">
        {wsStatus === "reconnecting" ? "Reconnecting..." : "Connecting..."}
      </span>
    ) : (
      <span className="badge badge-error" role="status" aria-live="polite">
        Disconnected
      </span>
    );

  return (
    <header className="match-header">
      <div className="brand-group">
        <div className="brand-mark" aria-hidden="true">KB</div>
        <div>
          <h1 className="brand-title">Krikbuzz Live</h1>
          <p className="brand-subtitle">Real-time cricket match centre</p>
        </div>
        <span className="badge badge-demo">Demo Simulation</span>
        {statusBadge}
      </div>

      <nav className="header-actions" aria-label="Account and match controls">
        {user?.role === "admin" && onSimulate && (
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            onClick={onSimulate}
            disabled={simulating}
          >
            {simulating ? "Simulating..." : "Simulate Ball"}
          </button>
        )}

        {user ? (
          <>
            <span className="brand-subtitle" aria-label="Signed in user">
              {user.name} ({user.role})
            </span>
            <button type="button" className="btn btn-ghost btn-sm" onClick={onLogout}>
              Log out
            </button>
          </>
        ) : (
          <>
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => onNavigate("login")}>
              Log in
            </button>
            <button type="button" className="btn btn-primary btn-sm" onClick={() => onNavigate("signup")}>
              Sign up
            </button>
          </>
        )}
      </nav>
    </header>
  );
}
