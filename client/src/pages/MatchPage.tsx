import { useCallback, useEffect, useState } from "react";
import { AskMatchPanel } from "../components/assistant/AskMatchPanel";
import { ChatPanel } from "../components/chat/ChatPanel";
import { MatchHeader } from "../components/layout/MatchHeader";
import { LeaderboardCard } from "../components/leaderboard/LeaderboardCard";
import { PredictionCard } from "../components/predictions/PredictionCard";
import { BallFeed } from "../components/scoreboard/BallFeed";
import { Scoreboard } from "../components/scoreboard/Scoreboard";
import { useBallFeed } from "../hooks/useBallFeed";
import { useCommentary } from "../hooks/useCommentary";
import { useMatch } from "../hooks/useMatch";
import { useWebSocket } from "../hooks/useWebSocket";
import { fetchChatHistory } from "../services/chatService";
import {
  fetchBallsSince,
  fetchCommentariesSince,
  simulateNextBall
} from "../services/matchService";
import { fetchLeaderboard } from "../services/predictionService";
import type { AuthUser } from "../types/auth";
import type { BallRecord } from "../types/ball";
import type { ChatMessage } from "../types/chat";
import type { LeaderboardEntry } from "../types/prediction";

const DEMO_MATCH_ID = "demo";
const RECENT_HISTORY_WINDOW = 30;

type MobileTab = "score" | "predictions" | "chat" | "ai";

interface MatchPageProps {
  user: AuthUser | null;
  token: string | null;
  onNavigate: (page: "match" | "login" | "signup") => void;
  onLogout: () => void;
}

function mergeChatMessages(existing: ChatMessage[], incoming: ChatMessage[]): ChatMessage[] {
  const byId = new Map<string, ChatMessage>();
  for (const m of existing) byId.set(m.id, m);
  for (const m of incoming) byId.set(m.id, m);
  return Array.from(byId.values()).slice(-100);
}

export function MatchPage({ user, token, onNavigate, onLogout }: MatchPageProps) {
  const { match, loading, error, loadMatch, applyBallToMatch } = useMatch(DEMO_MATCH_ID);
  const { balls, lastSeqRef, ingestBalls, setBaselineSeq } = useBallFeed();
  const { commentaryBySeq, lastCommentarySeqRef, ingestCommentaries } = useCommentary();

  const [wsEnabled, setWsEnabled] = useState(false);
  const [leaderboard, setLeaderboard] = useState<LeaderboardEntry[]>([]);
  const [chatMessages, setChatMessages] = useState<ChatMessage[]>([]);
  const [activeTab, setActiveTab] = useState<MobileTab>("score");
  const [simulating, setSimulating] = useState(false);
  const [simError, setSimError] = useState<string | null>(null);

  const refreshAncillaryData = useCallback(async (matchId: string, commentarySince: number) => {
    const [lbRes, chatRes, comRes] = await Promise.allSettled([
      fetchLeaderboard(matchId),
      fetchChatHistory(matchId, 50),
      fetchCommentariesSince(matchId, commentarySince)
    ]);

    if (lbRes.status === "fulfilled") {
      setLeaderboard(lbRes.value.leaderboard);
    }
    if (chatRes.status === "fulfilled") {
      setChatMessages((prev) => mergeChatMessages(prev, chatRes.value.messages));
    }
    if (comRes.status === "fulfilled") {
      ingestCommentaries(comRes.value.commentaries);
    }
  }, [ingestCommentaries]);

  // Initial load: fetch match metadata, bounded recent ball history, initialize lastSeq, THEN connect WS.
  useEffect(() => {
    let active = true;

    async function bootstrap() {
      const loadedMatch = await loadMatch();
      if (!active) return;

      const targetId = loadedMatch?.id ?? DEMO_MATCH_ID;
      const since = Math.max(0, (loadedMatch?.last_seq ?? 0) - RECENT_HISTORY_WINDOW);
      setBaselineSeq(since);

      const [ballsRes] = await Promise.allSettled([
        fetchBallsSince(targetId, since),
        refreshAncillaryData(targetId, since)
      ]);

      if (!active) return;
      if (ballsRes.status === "fulfilled") {
        const latest = ingestBalls(ballsRes.value.balls);
        if (latest > 0) {
          setBaselineSeq(latest);
        }
      }
      setWsEnabled(true);
    }

    void bootstrap();
    return () => {
      active = false;
    };
  }, [loadMatch, ingestBalls, setBaselineSeq, refreshAncillaryData]);

  const handleIncomingBall = useCallback(
    (ball: BallRecord) => {
      ingestBalls([ball]);
      applyBallToMatch(ball);
    },
    [ingestBalls, applyBallToMatch]
  );

  const handleIncomingChat = useCallback((message: ChatMessage) => {
    setChatMessages((prev) => mergeChatMessages(prev, [message]));
  }, []);

  const handleReconnect = useCallback(() => {
    void refreshAncillaryData(DEMO_MATCH_ID, lastCommentarySeqRef.current);
  }, [refreshAncillaryData, lastCommentarySeqRef]);

  const { status: wsStatus } = useWebSocket({
    matchId: match?.id ?? DEMO_MATCH_ID,
    enabled: wsEnabled,
    getLastSeq: () => lastSeqRef.current,
    onBall: handleIncomingBall,
    onCommentary: (entry) => ingestCommentaries([entry]),
    onLeaderboard: setLeaderboard,
    onChat: handleIncomingChat,
    onReconnect: handleReconnect
  });

  const handleSimulate = async () => {
    if (!token || user?.role !== "admin") return;
    setSimulating(true);
    setSimError(null);
    try {
      const res = await simulateNextBall(match?.id ?? DEMO_MATCH_ID, token);
      handleIncomingBall(res.ball);
    } catch (err) {
      setSimError(err instanceof Error ? err.message : "Failed to simulate ball");
    } finally {
      setSimulating(false);
    }
  };

  return (
    <main className="app-shell">
      <MatchHeader
        wsStatus={wsStatus}
        user={user}
        onNavigate={onNavigate}
        onLogout={onLogout}
        onSimulate={user?.role === "admin" ? () => void handleSimulate() : undefined}
        simulating={simulating}
      />

      {simError && (
        <div className="status-msg status-error" role="alert" style={{ marginBottom: 12 }}>
          {simError}
        </div>
      )}

      {loading ? (
        <section className="card" aria-busy="true" aria-label="Loading match">
          <div className="skeleton" style={{ width: "45%", height: 22, marginBottom: 12 }} />
          <div className="skeleton" style={{ width: "30%", height: 42, marginBottom: 12 }} />
          <div className="skeleton" style={{ width: "80%" }} />
        </section>
      ) : error ? (
        <section className="card" role="alert">
          <p className="status-msg status-error">{error}</p>
          <button
            type="button"
            className="btn btn-secondary"
            style={{ marginTop: 12 }}
            onClick={() => void loadMatch()}
          >
            Retry
          </button>
        </section>
      ) : !match ? (
        <section className="card empty-state">No live match found yet.</section>
      ) : (
        <>
          <Scoreboard match={match} latestBall={balls[0] ?? null} />

          <div className="mobile-tabs" role="tablist" aria-label="Match centre sections">
            {(
              [
                ["score", "Score"],
                ["predictions", "Predict"],
                ["chat", "Chat"],
                ["ai", "AI"]
              ] as const
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                role="tab"
                aria-selected={activeTab === key}
                className="tab-btn"
                onClick={() => setActiveTab(key)}
              >
                {label}
              </button>
            ))}
          </div>

          <div className="dashboard-grid">
            <div className="main-stack">
              <div className={activeTab === "score" ? "" : "panel-hidden-mobile"}>
                <BallFeed balls={balls} commentaryBySeq={commentaryBySeq} />
              </div>

              <div className={activeTab === "ai" ? "" : "panel-hidden-mobile"}>
                <AskMatchPanel matchId={match.id} />
              </div>
            </div>

            <div className="side-stack">
              <div className={activeTab === "predictions" ? "" : "panel-hidden-mobile"}>
                <PredictionCard
                  match={match}
                  latestBall={balls[0] ?? null}
                  user={user}
                  token={token}
                  onRequireLogin={() => onNavigate("login")}
                />
              </div>

              <div className={activeTab === "predictions" ? "" : "panel-hidden-mobile"}>
                <LeaderboardCard entries={leaderboard} />
              </div>

              <div className={activeTab === "chat" ? "" : "panel-hidden-mobile"}>
                <ChatPanel
                  matchId={match.id}
                  messages={chatMessages}
                  user={user}
                  token={token}
                  onMessageAccepted={handleIncomingChat}
                  onRequireLogin={() => onNavigate("login")}
                />
              </div>
            </div>
          </div>
        </>
      )}
    </main>
  );
}
