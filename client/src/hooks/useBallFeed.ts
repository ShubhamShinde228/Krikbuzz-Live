import { useCallback, useRef, useState } from "react";
import type { BallRecord } from "../types/ball";

const MAX_DISPLAYED_BALLS = 60;

export function mergeBalls(existing: BallRecord[], incoming: BallRecord[]): BallRecord[] {
  const bySeq = new Map<number, BallRecord>();
  for (const b of existing) {
    bySeq.set(b.seq, b);
  }
  for (const b of incoming) {
    bySeq.set(b.seq, b);
  }
  return Array.from(bySeq.values())
    .sort((a, b) => b.seq - a.seq)
    .slice(0, MAX_DISPLAYED_BALLS);
}

export function useBallFeed() {
  const [balls, setBalls] = useState<BallRecord[]>([]);
  const lastSeqRef = useRef<number>(0);

  const ingestBalls = useCallback((incoming: BallRecord[]): number => {
    if (incoming.length === 0) {
      return lastSeqRef.current;
    }

    let maxIncoming = lastSeqRef.current;
    for (const ball of incoming) {
      if (ball.seq > maxIncoming) {
        maxIncoming = ball.seq;
      }
    }
    lastSeqRef.current = maxIncoming;

    setBalls((prev) => mergeBalls(prev, incoming));
    return maxIncoming;
  }, []);

  const setBaselineSeq = useCallback((seq: number) => {
    if (seq > lastSeqRef.current) {
      lastSeqRef.current = seq;
    }
  }, []);

  return {
    balls,
    lastSeqRef,
    ingestBalls,
    setBaselineSeq
  };
}
