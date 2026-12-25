import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mergeBalls } from "../src/hooks/useBallFeed";
import { useWebSocket } from "../src/hooks/useWebSocket";
import type { BallRecord } from "../src/types/ball";

function makeBall(seq: number): BallRecord {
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
    scoreAfter: { runs: seq, wickets: 0, legalBalls: seq, overs: `0.${seq}`, oversValue: seq / 10, runRate: 6 },
    createdAt: "2026-12-25T10:00:00.000Z"
  };
}

class FakeWebSocket {
  public static instances: FakeWebSocket[] = [];
  public url: string;
  public readyState = 1;
  public onopen: (() => void) | null = null;
  public onmessage: ((event: { data: string }) => void) | null = null;
  public onclose: (() => void) | null = null;
  public onerror: (() => void) | null = null;

  constructor(url: string) {
    this.url = url;
    FakeWebSocket.instances.push(this);
  }

  public close() {
    this.readyState = 3;
    this.onclose?.();
  }
}

describe("mergeBalls deduplication & ordering", () => {
  it("deduplicates by seq and orders newest first", () => {
    const merged = mergeBalls([makeBall(2), makeBall(1)], [makeBall(2), makeBall(3)]);
    expect(merged.map((b) => b.seq)).toEqual([3, 2, 1]);
  });
});

describe("useWebSocket reconnect & event routing", () => {
  const OriginalWs = globalThis.WebSocket;

  beforeEach(() => {
    vi.useFakeTimers();
    FakeWebSocket.instances = [];
    globalThis.WebSocket = FakeWebSocket as unknown as typeof WebSocket;
  });

  afterEach(() => {
    vi.useRealTimers();
    globalThis.WebSocket = OriginalWs;
  });

  it("handles ball, commentary, chat, leaderboard, and reconnects with last seq", () => {
    let lastSeq = 5;
    const onBall = vi.fn((b: BallRecord) => {
      if (b.seq > lastSeq) lastSeq = b.seq;
    });
    const onCommentary = vi.fn();
    const onLeaderboard = vi.fn();
    const onChat = vi.fn();
    const onReconnect = vi.fn();

    const { result } = renderHook(() =>
      useWebSocket({
        matchId: "demo",
        enabled: true,
        getLastSeq: () => lastSeq,
        onBall,
        onCommentary,
        onLeaderboard,
        onChat,
        onReconnect
      })
    );

    const ws1 = FakeWebSocket.instances[0]!;
    expect(ws1.url).toContain("matchId=demo");
    expect(ws1.url).toContain("since=5");

    act(() => {
      ws1.onopen?.();
    });
    expect(result.current.status).toBe("connected");

    act(() => {
      ws1.onmessage?.({ data: JSON.stringify({ type: "ball", ...makeBall(6) }) });
      ws1.onmessage?.({
        data: JSON.stringify({ type: "commentary", matchId: "demo", seq: 6, commentary: "Nice!", source: "ai" })
      });
      ws1.onmessage?.({ data: JSON.stringify({ type: "leaderboard", matchId: "demo", leaderboard: [] }) });
      ws1.onmessage?.({
        data: JSON.stringify({
          type: "chat",
          matchId: "demo",
          message: { id: "c1", user_id: "u1", name: "Fan", text: "Six!", created_at: "2026-12-25T10:00:00Z" }
        })
      });
    });

    expect(onBall).toHaveBeenCalledOnce();
    expect(onCommentary).toHaveBeenCalledWith({
      matchId: "demo",
      seq: 6,
      commentary: "Nice!",
      source: "ai"
    });
    expect(onLeaderboard).toHaveBeenCalledOnce();
    expect(onChat).toHaveBeenCalledOnce();

    // Simulate disconnect -> exponential backoff reconnect using lastSeq=6 (NOT 0!)
    act(() => {
      ws1.close();
    });
    expect(result.current.status).toBe("reconnecting");

    act(() => {
      vi.advanceTimersByTime(1000);
    });
    const ws2 = FakeWebSocket.instances[1]!;
    expect(ws2.url).toContain("since=6");

    act(() => {
      ws2.onopen?.();
    });
    expect(result.current.status).toBe("connected");
    expect(onReconnect).toHaveBeenCalledOnce();
  });
});
