import { useEffect, useRef, useState } from "react";
import { buildWsUrl } from "../services/api";
import type { BallRecord, CommentaryEntry } from "../types/ball";
import type { ChatMessage } from "../types/chat";
import type { LeaderboardEntry } from "../types/prediction";

export type WsConnectionStatus = "connecting" | "connected" | "reconnecting" | "disconnected";

export interface UseWebSocketOptions {
  matchId: string;
  enabled: boolean;
  getLastSeq: () => number;
  onBall: (ball: BallRecord) => void;
  onCommentary: (entry: CommentaryEntry) => void;
  onLeaderboard: (entries: LeaderboardEntry[]) => void;
  onChat: (message: ChatMessage) => void;
  onReconnect?: () => void;
}

const INITIAL_BACKOFF_MS = 1000;
const MAX_BACKOFF_MS = 15000;

export function useWebSocket({
  matchId,
  enabled,
  getLastSeq,
  onBall,
  onCommentary,
  onLeaderboard,
  onChat,
  onReconnect
}: UseWebSocketOptions): { status: WsConnectionStatus } {
  const [status, setStatus] = useState<WsConnectionStatus>("disconnected");
  const handlersRef = useRef({ onBall, onCommentary, onLeaderboard, onChat, onReconnect, getLastSeq });
  handlersRef.current = { onBall, onCommentary, onLeaderboard, onChat, onReconnect, getLastSeq };

  useEffect(() => {
    if (!enabled) {
      setStatus("disconnected");
      return;
    }

    let disposed = false;
    let socket: WebSocket | null = null;
    let retryTimer: number | null = null;
    let backoffMs = INITIAL_BACKOFF_MS;
    let hasConnectedOnce = false;

    const connect = () => {
      if (disposed) {
        return;
      }

      setStatus(hasConnectedOnce ? "reconnecting" : "connecting");
      const since = handlersRef.current.getLastSeq();
      const ws = new WebSocket(buildWsUrl(matchId, since));
      socket = ws;

      ws.onopen = () => {
        if (disposed) {
          ws.close();
          return;
        }
        const isReconnect = hasConnectedOnce;
        hasConnectedOnce = true;
        backoffMs = INITIAL_BACKOFF_MS;
        setStatus("connected");
        if (isReconnect) {
          handlersRef.current.onReconnect?.();
        }
      };

      ws.onmessage = (event) => {
        try {
          const msg = JSON.parse(String(event.data)) as Record<string, unknown>;
          if (msg.type === "ball" && typeof msg.seq === "number") {
            handlersRef.current.onBall(msg as unknown as BallRecord);
          } else if (msg.type === "commentary" && typeof msg.seq === "number") {
            handlersRef.current.onCommentary({
              matchId: String(msg.matchId ?? matchId),
              seq: msg.seq,
              commentary: String(msg.commentary ?? ""),
              source: msg.source === "ai" ? "ai" : "fallback"
            });
          } else if (msg.type === "leaderboard" && Array.isArray(msg.leaderboard)) {
            handlersRef.current.onLeaderboard(msg.leaderboard as LeaderboardEntry[]);
          } else if (msg.type === "chat" && msg.message && typeof msg.message === "object") {
            handlersRef.current.onChat(msg.message as ChatMessage);
          }
        } catch {
          // Ignore malformed frame safely
        }
      };

      ws.onclose = () => {
        if (disposed) {
          return;
        }
        setStatus("reconnecting");
        const delay = backoffMs;
        backoffMs = Math.min(MAX_BACKOFF_MS, backoffMs * 2);
        retryTimer = window.setTimeout(connect, delay);
      };

      ws.onerror = () => {
        if (!disposed && ws.readyState === WebSocket.OPEN) {
          ws.close();
        }
      };
    };

    connect();

    return () => {
      disposed = true;
      if (retryTimer !== null) {
        window.clearTimeout(retryTimer);
      }
      if (socket) {
        socket.onopen = null;
        socket.onmessage = null;
        socket.onclose = null;
        socket.onerror = null;
        socket.close();
      }
    };
  }, [matchId, enabled]);

  return { status };
}
