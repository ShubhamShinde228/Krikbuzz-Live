import type { IncomingMessage, Server as HttpServer } from "node:http";
import { WebSocket, WebSocketServer } from "ws";
import type { DbPoolLike } from "../db/pool";
import { type BallRecord, getBallsSince } from "../services/matchService";
import type { ChatMessage } from "../services/chatService";
import type { CommentaryRecord } from "../services/commentaryService";
import type { LeaderboardEntry } from "../services/predictionService";

export interface BallWsMessage extends BallRecord {
  type: "ball";
}

export interface ErrorWsMessage {
  type: "error";
  code: string;
  message: string;
}

export interface GenericWsMessage {
  type: string;
  [key: string]: unknown;
}

type ClientMode = "replaying" | "live";

interface ClientSession {
  ws: WebSocket;
  matchId: string;
  mode: ClientMode;
  isAlive: boolean;
  closed: boolean;
  lastSentSeq: number;
  buffer: BallWsMessage[];
}

export interface WsHubOptions {
  server: HttpServer;
  pool: Pick<DbPoolLike, "query">;
  path?: string;
  heartbeatIntervalMs?: number;
}

const MATCH_ID_PATTERN = /^[a-zA-Z0-9_-]{1,64}$/;
const NON_NEGATIVE_INT_PATTERN = /^\d+$/;

export function formatBallMessage(ball: BallRecord): BallWsMessage {
  return {
    type: "ball",
    ...ball
  };
}

function sendJson(ws: WebSocket, payload: BallWsMessage | ErrorWsMessage | GenericWsMessage): boolean {
  if (ws.readyState !== WebSocket.OPEN) {
    return false;
  }
  try {
    ws.send(JSON.stringify(payload));
    return true;
  } catch {
    return false;
  }
}

export class WsHub {
  private readonly wss: WebSocketServer;
  private readonly pool: Pick<DbPoolLike, "query">;
  private readonly rooms = new Map<string, Set<ClientSession>>();
  private readonly sentCommentaries = new Map<string, Set<number>>();
  private readonly heartbeatTimer: NodeJS.Timeout;

  constructor(options: WsHubOptions) {
    this.pool = options.pool;
    this.wss = new WebSocketServer({
      server: options.server,
      path: options.path ?? "/ws"
    });

    this.wss.on("connection", (ws: WebSocket, req: IncomingMessage) => {
      void this.handleConnection(ws, req);
    });

    const heartbeatMs = Math.max(1000, options.heartbeatIntervalMs ?? 30000);
    this.heartbeatTimer = setInterval(() => {
      this.runHeartbeat();
    }, heartbeatMs);
    this.heartbeatTimer.unref();
  }

  public getClientCount(matchId?: string): number {
    if (matchId) {
      return this.rooms.get(matchId)?.size ?? 0;
    }
    let total = 0;
    for (const room of this.rooms.values()) {
      total += room.size;
    }
    return total;
  }

  public broadcastBall(ball: BallRecord): void {
    const room = this.rooms.get(ball.matchId);
    if (!room || room.size === 0) {
      return;
    }

    const message = formatBallMessage(ball);

    for (const session of Array.from(room)) {
      if (session.closed || session.ws.readyState !== WebSocket.OPEN) {
        this.cleanupSession(session);
        continue;
      }

      if (ball.seq <= session.lastSentSeq) {
        continue;
      }

      if (session.mode === "replaying") {
        session.buffer.push(message);
        continue;
      }

      if (sendJson(session.ws, message)) {
        session.lastSentSeq = ball.seq;
      } else {
        this.cleanupSession(session);
      }
    }
  }

  public broadcastLeaderboard(matchId: string, leaderboard: LeaderboardEntry[]): void {
    this.broadcastEvent(matchId, {
      type: "leaderboard",
      matchId,
      leaderboard
    });
  }

  public broadcastChat(matchId: string, message: ChatMessage): void {
    this.broadcastEvent(matchId, {
      type: "chat",
      matchId,
      message: {
        id: message.id,
        user_id: message.user_id,
        name: message.name,
        text: message.text,
        created_at: message.created_at
      }
    });
  }

  public broadcastCommentary(record: CommentaryRecord): void {
    let seenSeqs = this.sentCommentaries.get(record.matchId);
    if (!seenSeqs) {
      seenSeqs = new Set<number>();
      this.sentCommentaries.set(record.matchId, seenSeqs);
    }
    if (seenSeqs.has(record.seq)) {
      return;
    }
    seenSeqs.add(record.seq);
    if (seenSeqs.size > 5000) {
      const oldest = seenSeqs.values().next().value;
      if (oldest !== undefined) {
        seenSeqs.delete(oldest);
      }
    }

    this.broadcastEvent(record.matchId, {
      type: "commentary",
      matchId: record.matchId,
      seq: record.seq,
      commentary: record.commentary,
      source: record.source
    });
  }

  public broadcastEvent(matchId: string, payload: GenericWsMessage): void {
    const room = this.rooms.get(matchId);
    if (!room || room.size === 0) {
      return;
    }

    for (const session of Array.from(room)) {
      if (session.closed || session.ws.readyState !== WebSocket.OPEN) {
        this.cleanupSession(session);
        continue;
      }
      sendJson(session.ws, payload);
    }
  }

  public async close(): Promise<void> {
    clearInterval(this.heartbeatTimer);

    for (const room of this.rooms.values()) {
      for (const session of Array.from(room)) {
        session.closed = true;
        try {
          session.ws.close(1001, "Server shutting down");
        } catch {
          // Ignore close errors during shutdown
        }
      }
      room.clear();
    }
    this.rooms.clear();

    await new Promise<void>((resolve) => {
      this.wss.close(() => resolve());
    });
  }

  private async handleConnection(ws: WebSocket, req: IncomingMessage): Promise<void> {
    const url = new URL(req.url ?? "/", "http://localhost");
    const matchId = (url.searchParams.get("matchId") ?? "").trim();
    const rawSince = url.searchParams.get("since");

    if (!MATCH_ID_PATTERN.test(matchId)) {
      sendJson(ws, {
        type: "error",
        code: "INVALID_MATCH_ID",
        message: "Query parameter 'matchId' is required and must be valid"
      });
      ws.close(1008, "Invalid matchId");
      return;
    }

    let since = 0;
    if (rawSince !== null && rawSince.trim() !== "") {
      const trimmedSince = rawSince.trim();
      if (!NON_NEGATIVE_INT_PATTERN.test(trimmedSince)) {
        sendJson(ws, {
          type: "error",
          code: "INVALID_SINCE",
          message: "Query parameter 'since' must be a non-negative integer"
        });
        ws.close(1008, "Invalid since");
        return;
      }
      since = Number(trimmedSince);
      if (!Number.isSafeInteger(since) || since < 0) {
        sendJson(ws, {
          type: "error",
          code: "INVALID_SINCE",
          message: "Query parameter 'since' must be a non-negative integer"
        });
        ws.close(1008, "Invalid since");
        return;
      }
    }

    // CRITICAL: Register session in 'replaying' mode BEFORE querying PostgreSQL
    // so live deliveries arriving during the DB query are buffered instead of lost.
    const session: ClientSession = {
      ws,
      matchId,
      mode: "replaying",
      isAlive: true,
      closed: false,
      lastSentSeq: since,
      buffer: []
    };

    this.addSession(session);

    ws.on("pong", () => {
      session.isAlive = true;
    });

    ws.on("close", () => {
      this.cleanupSession(session);
    });

    ws.on("error", () => {
      this.cleanupSession(session);
    });

    try {
      // Allow 'demo' to connect even before its first simulated delivery is written.
      if (matchId !== "demo") {
        const existsRes = await this.pool.query<{ id: string }>(
          "SELECT id FROM matches WHERE id = $1 LIMIT 1;",
          [matchId]
        );
        if (session.closed || ws.readyState !== WebSocket.OPEN) {
          this.cleanupSession(session);
          return;
        }
        if (existsRes.rows.length === 0) {
          sendJson(ws, {
            type: "error",
            code: "MATCH_NOT_FOUND",
            message: "Match not found"
          });
          this.cleanupSession(session);
          ws.close(1008, "Match not found");
          return;
        }
      }

      const missedBalls = await getBallsSince(this.pool, matchId, since);
      if (session.closed || ws.readyState !== WebSocket.OPEN) {
        this.cleanupSession(session);
        return;
      }

      // 1. Send stored missed deliveries in ascending sequence order.
      for (const ball of missedBalls) {
        if (session.closed || ws.readyState !== WebSocket.OPEN) {
          this.cleanupSession(session);
          return;
        }
        if (ball.seq <= session.lastSentSeq) {
          continue;
        }
        if (!sendJson(ws, formatBallMessage(ball))) {
          this.cleanupSession(session);
          return;
        }
        session.lastSentSeq = ball.seq;
      }

      // 2. Flush buffered live events that arrived during replay, deduplicating by seq.
      while (session.buffer.length > 0) {
        if (session.closed || ws.readyState !== WebSocket.OPEN) {
          this.cleanupSession(session);
          return;
        }
        const pending = session.buffer.splice(0, session.buffer.length);
        pending.sort((a, b) => a.seq - b.seq);
        for (const msg of pending) {
          if (msg.seq <= session.lastSentSeq) {
            continue;
          }
          if (!sendJson(ws, msg)) {
            this.cleanupSession(session);
            return;
          }
          session.lastSentSeq = msg.seq;
        }
      }

      // 3. Switch seamlessly to live delivery.
      session.mode = "live";
    } catch (error) {
      const message = error instanceof Error ? error.message : "Replay failed";
      console.error(`[ws] Replay failed for match '${matchId}': ${message}`);
      if (!session.closed && ws.readyState === WebSocket.OPEN) {
        sendJson(ws, {
          type: "error",
          code: "REPLAY_FAILED",
          message: "Unable to replay match deliveries"
        });
        ws.close(1011, "Replay failed");
      }
      this.cleanupSession(session);
    }
  }

  private addSession(session: ClientSession): void {
    let room = this.rooms.get(session.matchId);
    if (!room) {
      room = new Set<ClientSession>();
      this.rooms.set(session.matchId, room);
    }
    room.add(session);
  }

  private cleanupSession(session: ClientSession): void {
    if (session.closed) {
      return;
    }
    session.closed = true;
    session.buffer.length = 0;

    const room = this.rooms.get(session.matchId);
    if (room) {
      room.delete(session);
      if (room.size === 0) {
        this.rooms.delete(session.matchId);
      }
    }
  }

  private runHeartbeat(): void {
    for (const room of Array.from(this.rooms.values())) {
      for (const session of Array.from(room)) {
        if (session.closed || session.ws.readyState !== WebSocket.OPEN) {
          this.cleanupSession(session);
          continue;
        }
        if (!session.isAlive) {
          this.cleanupSession(session);
          session.ws.terminate();
          continue;
        }
        session.isAlive = false;
        try {
          session.ws.ping();
        } catch {
          this.cleanupSession(session);
        }
      }
    }
  }
}
