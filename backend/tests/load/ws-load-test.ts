import http from "node:http";
import type { AddressInfo } from "node:net";
import { WebSocket } from "ws";
import { WsHub } from "../../src/realtime/wsHub";
import type { BallRecord, BallRow } from "../../src/services/matchService";

export interface ClientStats {
  id: number;
  connected: boolean;
  receivedSeqs: number[];
  duplicates: number;
  outOfOrder: number;
  latenciesMs: number[];
}

export interface LoadTestReport {
  mode: "local-in-process" | "remote";
  url: string;
  totalClients: number;
  successfulConnections: number;
  failedConnections: number;
  totalBallsObserved: number;
  missingEvents: number;
  duplicateEvents: number;
  outOfOrderEvents: number;
  reconnectVerified: boolean;
  p50LatencyMs: number;
  p95LatencyMs: number;
  maxLatencyMs: number;
  targetMetUnder1000ms: boolean;
}

function percentile(values: number[], p: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return Number((sorted[idx] ?? 0).toFixed(2));
}

function makeBallRecord(seq: number): BallRecord {
  return {
    id: String(seq),
    matchId: "demo",
    seq,
    innings: 1,
    over: Math.floor((seq - 1) / 6) + 1,
    ball: ((seq - 1) % 6) + 1,
    batter: "V. Kohli",
    nonStriker: "R. Sharma",
    bowler: "M. Starc",
    batRuns: 1,
    extras: 0,
    extraType: null,
    totalRuns: 1,
    isWicket: false,
    wicketType: null,
    legal: true,
    commentary: null,
    scoreAfter: {
      runs: seq,
      wickets: 0,
      legalBalls: seq,
      overs: `${Math.floor(seq / 6)}.${seq % 6}`,
      oversValue: Math.floor(seq / 6) + (seq % 6) / 10,
      runRate: 6
    },
    createdAt: new Date().toISOString()
  };
}

function makeBallRow(seq: number): BallRow {
  return {
    id: seq,
    match_id: "demo",
    seq,
    innings: 1,
    over_number: Math.floor((seq - 1) / 6) + 1,
    ball_number: ((seq - 1) % 6) + 1,
    batter: "V. Kohli",
    non_striker_name: "R. Sharma",
    bowler: "M. Starc",
    bat_runs: 1,
    extras: 0,
    extra_type: null,
    total_runs: 1,
    is_wicket: false,
    wicket_type: null,
    legal: true,
    total_score_after: seq,
    wickets_after: 0,
    legal_balls_after: seq,
    commentary: null,
    created_at: new Date().toISOString()
  };
}

export async function runLocal50ClientLoadTest(
  clientCount = 50,
  ballCount = 5
): Promise<LoadTestReport> {
  const stored: BallRow[] = [];
  const sentAtBySeq = new Map<number, number>();
  const server = http.createServer();
  const hub = new WsHub({
    server,
    pool: {
      query: async (sql: string, params?: unknown[]) => {
        if (sql.includes("FROM balls") && sql.includes("seq > $2")) {
          const since = Number(params?.[1] ?? 0);
          const rows = stored.filter((b) => b.seq > since).sort((a, b) => a.seq - b.seq);
          return { rows, rowCount: rows.length };
        }
        return { rows: [], rowCount: 0 };
      }
    },
    path: "/ws",
    heartbeatIntervalMs: 60000
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const { port } = server.address() as AddressInfo;
  const wsUrl = `ws://127.0.0.1:${port}/ws?matchId=demo&since=0`;

  const clients: Array<{ ws: WebSocket; stats: ClientStats }> = [];

  try {
    await Promise.all(
      Array.from({ length: clientCount }, (_, idx) => {
        const stats: ClientStats = {
          id: idx + 1,
          connected: false,
          receivedSeqs: [],
          duplicates: 0,
          outOfOrder: 0,
          latenciesMs: []
        };
        return new Promise<void>((resolve) => {
          const ws = new WebSocket(wsUrl);
          const seen = new Set<number>();
          let prevSeq = 0;

          ws.on("message", (raw) => {
            const msg = JSON.parse(raw.toString()) as { type?: string; seq?: number };
            if (msg.type !== "ball" || typeof msg.seq !== "number") return;
            const now = performance.now();
            if (seen.has(msg.seq)) {
              stats.duplicates += 1;
              return;
            }
            if (msg.seq < prevSeq) {
              stats.outOfOrder += 1;
            }
            seen.add(msg.seq);
            prevSeq = msg.seq;
            stats.receivedSeqs.push(msg.seq);
            const sentAt = sentAtBySeq.get(msg.seq);
            if (sentAt !== undefined) {
              stats.latenciesMs.push(now - sentAt);
            }
          });

          ws.once("open", () => {
            stats.connected = true;
            clients.push({ ws, stats });
            resolve();
          });
          ws.once("error", () => resolve());
        });
      })
    );

    await new Promise((r) => setTimeout(r, 80));

    // Broadcast balls 1..ballCount and measure fan-out latency.
    for (let seq = 1; seq <= ballCount; seq++) {
      stored.push(makeBallRow(seq));
      sentAtBySeq.set(seq, performance.now());
      hub.broadcastBall(makeBallRecord(seq));
      await new Promise((r) => setTimeout(r, 25));
    }

    await new Promise((r) => setTimeout(r, 100));

    // Disconnect 5 clients, emit 2 more balls, reconnect with since=ballCount, verify replay.
    const subset = clients.slice(0, 5);
    await Promise.all(
      subset.map(
        (c) =>
          new Promise<void>((resolve) => {
            c.ws.once("close", () => resolve());
            c.ws.close();
          })
      )
    );

    for (let seq = ballCount + 1; seq <= ballCount + 2; seq++) {
      stored.push(makeBallRow(seq));
      hub.broadcastBall(makeBallRecord(seq));
    }

    let reconnectVerified = true;
    await Promise.all(
      subset.map(
        () =>
          new Promise<void>((resolve) => {
            const replayed: number[] = [];
            const rws = new WebSocket(`ws://127.0.0.1:${port}/ws?matchId=demo&since=${ballCount}`);
            rws.on("message", (raw) => {
              const msg = JSON.parse(raw.toString()) as { type?: string; seq?: number };
              if (msg.type === "ball" && typeof msg.seq === "number") {
                replayed.push(msg.seq);
              }
            });
            setTimeout(() => {
              if (replayed.join(",") !== `${ballCount + 1},${ballCount + 2}`) {
                reconnectVerified = false;
              }
              rws.close();
              resolve();
            }, 120);
          })
      )
    );

    const allLatencies = clients.flatMap((c) => c.stats.latenciesMs);
    let missingEvents = 0;
    let duplicateEvents = 0;
    let outOfOrderEvents = 0;

    for (const c of clients) {
      for (let seq = 1; seq <= ballCount; seq++) {
        if (!c.stats.receivedSeqs.includes(seq)) missingEvents += 1;
      }
      duplicateEvents += c.stats.duplicates;
      outOfOrderEvents += c.stats.outOfOrder;
    }

    const p50 = percentile(allLatencies, 50);
    const p95 = percentile(allLatencies, 95);
    const max = percentile(allLatencies, 100);

    return {
      mode: "local-in-process",
      url: wsUrl,
      totalClients: clientCount,
      successfulConnections: clients.length,
      failedConnections: clientCount - clients.length,
      totalBallsObserved: allLatencies.length,
      missingEvents,
      duplicateEvents,
      outOfOrderEvents,
      reconnectVerified,
      p50LatencyMs: p50,
      p95LatencyMs: p95,
      maxLatencyMs: max,
      targetMetUnder1000ms: max < 1000 && missingEvents === 0 && duplicateEvents === 0
    };
  } finally {
    for (const c of clients) {
      try {
        c.ws.close();
      } catch {
        // Ignore
      }
    }
    await hub.close();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

if (require.main === module) {
  runLocal50ClientLoadTest(50, 5)
    .then((report) => {
      console.log(JSON.stringify(report, null, 2));
      if (!report.targetMetUnder1000ms || !report.reconnectVerified) {
        process.exit(1);
      }
    })
    .catch((err) => {
      console.error("Load test failed:", err instanceof Error ? err.message : err);
      process.exit(1);
    });
}
