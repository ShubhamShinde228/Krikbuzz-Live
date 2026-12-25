import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it, vi } from "vitest";
import { WebSocket } from "ws";
import { WsHub } from "../src/realtime/wsHub";
import type { BallRecord, BallRow } from "../src/services/matchService";

function makeBallRow(seq: number, matchId = "demo"): BallRow {
  return {
    id: seq,
    match_id: matchId,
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
    created_at: "2026-12-25T10:00:00.000Z"
  };
}

function makeBallRecord(seq: number, matchId = "demo"): BallRecord {
  return {
    id: String(seq),
    matchId,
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
    createdAt: "2026-12-25T10:00:00.000Z"
  };
}

function collectMessages(ws: WebSocket): Array<{ type: string; seq?: number; code?: string }> {
  const received: Array<{ type: string; seq?: number; code?: string }> = [];
  ws.on("message", (data) => {
    received.push(JSON.parse(data.toString()));
  });
  return received;
}

function waitForOpen(ws: WebSocket): Promise<void> {
  return new Promise((resolve, reject) => {
    ws.once("open", () => resolve());
    ws.once("error", reject);
  });
}

function waitForClose(ws: WebSocket): Promise<{ code: number; reason: string }> {
  return new Promise((resolve) => {
    ws.once("close", (code, reason) => resolve({ code, reason: reason.toString() }));
  });
}

async function waitForCount<T>(arr: T[], count: number, timeoutMs = 2000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (arr.length < count) {
    if (Date.now() > deadline) {
      throw new Error(`Timed out waiting for ${count} messages (got ${arr.length})`);
    }
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

describe("Native WebSocket Hub (/ws)", () => {
  let server: http.Server | null = null;
  let hub: WsHub | null = null;

  afterEach(async () => {
    await hub?.close();
    hub = null;
    if (server) {
      await new Promise<void>((resolve) => server!.close(() => resolve()));
      server = null;
    }
  });

  async function startServer(queryImpl: (sql: string, params?: unknown[]) => Promise<{ rows: unknown[]; rowCount: number }>) {
    server = http.createServer();
    hub = new WsHub({
      server,
      pool: { query: vi.fn(queryImpl) },
      path: "/ws",
      heartbeatIntervalMs: 60000
    });
    await new Promise<void>((resolve) => server!.listen(0, "127.0.0.1", () => resolve()));
    const { port } = server.address() as AddressInfo;
    return { port, hub };
  }

  it("broadcasts the same committed ball to multiple clients, then replays missed balls on reconnect", async () => {
    const stored: BallRow[] = [];
    const { port, hub: activeHub } = await startServer(async (sql, params) => {
      if (sql.includes("FROM balls") && sql.includes("seq > $2")) {
        const matchId = String(params?.[0]);
        const since = Number(params?.[1]);
        const rows = stored
          .filter((b) => b.match_id === matchId && b.seq > since)
          .sort((a, b) => a.seq - b.seq);
        return { rows, rowCount: rows.length };
      }
      return { rows: [], rowCount: 0 };
    });

    const c1 = new WebSocket(`ws://127.0.0.1:${port}/ws?matchId=demo&since=0`);
    const c2 = new WebSocket(`ws://127.0.0.1:${port}/ws?matchId=demo&since=0`);
    const c1Msgs = collectMessages(c1);
    const c2Msgs = collectMessages(c2);

    await Promise.all([waitForOpen(c1), waitForOpen(c2)]);
    await new Promise((r) => setTimeout(r, 30));

    // Deliver balls 1 and 2 to both clients.
    for (const seq of [1, 2]) {
      stored.push(makeBallRow(seq));
      activeHub.broadcastBall(makeBallRecord(seq));
    }

    await Promise.all([waitForCount(c1Msgs, 2), waitForCount(c2Msgs, 2)]);
    expect(c1Msgs.map((m) => m.type)).toEqual(["ball", "ball"]);
    expect(c1Msgs.map((m) => m.seq)).toEqual([1, 2]);
    expect(c2Msgs.map((m) => m.seq)).toEqual([1, 2]);

    // Disconnect client 2.
    const c2Closed = waitForClose(c2);
    c2.close();
    await c2Closed;

    // Generate balls 3, 4, 5 while client 2 is offline.
    for (const seq of [3, 4, 5]) {
      stored.push(makeBallRow(seq));
      activeHub.broadcastBall(makeBallRecord(seq));
    }
    await waitForCount(c1Msgs, 5);
    expect(c1Msgs.map((m) => m.seq)).toEqual([1, 2, 3, 4, 5]);

    // Reconnect client 2 with since=2 and expect exact ordered replay [3, 4, 5].
    const c2Reconnected = new WebSocket(`ws://127.0.0.1:${port}/ws?matchId=demo&since=2`);
    const replayMsgs = collectMessages(c2Reconnected);
    await waitForOpen(c2Reconnected);
    await waitForCount(replayMsgs, 3);

    expect(replayMsgs.map((m) => m.seq)).toEqual([3, 4, 5]);

    // New live ball 6 arrives on both connections with no duplicates or gaps.
    stored.push(makeBallRow(6));
    activeHub.broadcastBall(makeBallRecord(6));
    await Promise.all([waitForCount(c1Msgs, 6), waitForCount(replayMsgs, 4)]);
    expect(c1Msgs.map((m) => m.seq)).toEqual([1, 2, 3, 4, 5, 6]);
    expect(replayMsgs.map((m) => m.seq)).toEqual([3, 4, 5, 6]);

    c1.close();
    c2Reconnected.close();
  });

  it("buffers live events during replay and deduplicates overlapping seq without losing a ball", async () => {
    let releaseDbQuery!: () => void;
    let markDbQueryStarted!: () => void;
    const dbQueryStarted = new Promise<void>((resolve) => {
      markDbQueryStarted = resolve;
    });

    const { port, hub: activeHub } = await startServer(async (sql) => {
      if (sql.includes("FROM balls") && sql.includes("seq > $2")) {
        markDbQueryStarted();
        await new Promise<void>((resolve) => {
          releaseDbQuery = resolve;
        });
        // DB replay returns balls 2 and 3.
        return { rows: [makeBallRow(2), makeBallRow(3)], rowCount: 2 };
      }
      return { rows: [], rowCount: 0 };
    });

    const client = new WebSocket(`ws://127.0.0.1:${port}/ws?matchId=demo&since=1`);
    const msgs = collectMessages(client);
    await waitForOpen(client);
    await dbQueryStarted;

    // While DB query is still in flight, live ball 3 (duplicate) and ball 4 (new!) are broadcast.
    activeHub.broadcastBall(makeBallRecord(3));
    activeHub.broadcastBall(makeBallRecord(4));

    // Now let the DB query resolve.
    releaseDbQuery();

    await waitForCount(msgs, 3);
    // Allow extra tick to verify no duplicate ball 3 sneaks through.
    await new Promise((r) => setTimeout(r, 30));

    expect(msgs.map((m) => m.seq)).toEqual([2, 3, 4]);
    client.close();
  });

  it("rejects invalid matchId and malformed since query parameters with code 1008", async () => {
    const { port } = await startServer(async () => ({ rows: [], rowCount: 0 }));

    const badMatch = new WebSocket(`ws://127.0.0.1:${port}/ws?matchId=&since=0`);
    const badMatchMsgs = collectMessages(badMatch);
    const badMatchClose = await waitForClose(badMatch);
    expect(badMatchClose.code).toBe(1008);
    expect(badMatchMsgs[0]?.code).toBe("INVALID_MATCH_ID");

    const badSince = new WebSocket(`ws://127.0.0.1:${port}/ws?matchId=demo&since=abc`);
    const badSinceMsgs = collectMessages(badSince);
    const badSinceClose = await waitForClose(badSince);
    expect(badSinceClose.code).toBe(1008);
    expect(badSinceMsgs[0]?.code).toBe("INVALID_SINCE");
  });

  it("cleans up clients that disconnect during replay", async () => {
    let releaseDbQuery!: () => void;
    let markDbQueryStarted!: () => void;
    const dbQueryStarted = new Promise<void>((resolve) => {
      markDbQueryStarted = resolve;
    });

    const { port, hub: activeHub } = await startServer(async () => {
      markDbQueryStarted();
      await new Promise<void>((resolve) => {
        releaseDbQuery = resolve;
      });
      return { rows: [makeBallRow(1), makeBallRow(2)], rowCount: 2 };
    });

    const client = new WebSocket(`ws://127.0.0.1:${port}/ws?matchId=demo&since=0`);
    await waitForOpen(client);
    await dbQueryStarted;

    expect(activeHub.getClientCount("demo")).toBe(1);
    const closed = waitForClose(client);
    client.close();
    await closed;

    releaseDbQuery();
    await new Promise((r) => setTimeout(r, 30));

    expect(activeHub.getClientCount("demo")).toBe(0);
  });
});
