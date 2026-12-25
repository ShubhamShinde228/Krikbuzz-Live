import type { DbPoolLike } from "../db/pool";
import {
  type BallEventListener,
  type BallRecord,
  type OverCompletedListener,
  commitNextBall
} from "../services/matchService";

export interface BallSimulatorOptions {
  pool: Pick<DbPoolLike, "connect">;
  matchId?: string;
  intervalMs?: number;
  onBallCommitted?: BallEventListener;
  onOverCompleted?: OverCompletedListener;
  rng?: () => number;
}

/**
 * Single-instance, non-overlapping match simulator.
 * Guarantees at most one active timer and at most one in-flight DB transaction at a time.
 */
export class BallSimulator {
  private readonly pool: Pick<DbPoolLike, "connect">;
  private readonly matchId: string;
  private readonly intervalMs: number;
  private readonly onBallCommitted?: BallEventListener;
  private readonly onOverCompleted?: OverCompletedListener;
  private readonly rng?: () => number;

  private timer: NodeJS.Timeout | null = null;
  private inFlight = false;

  constructor(options: BallSimulatorOptions) {
    this.pool = options.pool;
    this.matchId = options.matchId ?? "demo";
    this.intervalMs = Math.max(250, options.intervalMs ?? 3000);
    this.onBallCommitted = options.onBallCommitted;
    this.onOverCompleted = options.onOverCompleted;
    this.rng = options.rng;
  }

  public isRunning(): boolean {
    return this.timer !== null;
  }

  public isBusy(): boolean {
    return this.inFlight;
  }

  public start(): void {
    if (this.timer !== null) {
      return;
    }

    this.timer = setInterval(() => {
      void this.tick();
    }, this.intervalMs);

    // Do not prevent graceful process exit if something else shuts down.
    this.timer.unref();
  }

  public stop(): void {
    if (this.timer !== null) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  public async tick(): Promise<BallRecord | null> {
    if (this.inFlight) {
      return null;
    }

    this.inFlight = true;
    try {
      return await commitNextBall(this.pool, this.matchId, {
        rng: this.rng,
        onBallCommitted: this.onBallCommitted,
        onOverCompleted: this.onOverCompleted
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : "Unknown simulator error";
      console.error(`[simulator] Delivery tick failed for '${this.matchId}': ${message}`);
      return null;
    } finally {
      this.inFlight = false;
    }
  }
}
