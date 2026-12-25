import { type DbPoolLike, withTransaction } from "../db/pool";
import { AiProviderError, type AiProvider } from "./aiProvider";
import {
  type BallCommentaryInput,
  type CommentaryRecord,
  type CommentarySource,
  buildFallbackCommentary,
  generateAiCommentary
} from "./commentaryService";

export type CommentaryReadyListener = (record: CommentaryRecord) => void;

export interface CommentaryWorkerOptions {
  pool: Pick<DbPoolLike, "query" | "connect">;
  aiProvider: AiProvider;
  onCommentaryReady?: CommentaryReadyListener;
  pollIntervalMs?: number;
  concurrency?: number;
  maxAttempts?: number;
  leaseDurationMs?: number;
  baseBackoffMs?: number;
}

interface ClaimedJob extends BallCommentaryInput {
  id: string | number;
  match_id: string;
  seq: number;
  attempts: number;
}

/**
 * Database-backed background worker for asynchronous AI ball commentary.
 *
 * Key guarantees:
 * - Claims pending or expired-lease jobs via FOR UPDATE SKIP LOCKED inside a short transaction.
 * - Releases the DB connection BEFORE invoking the external AI provider.
 * - Uses bounded concurrency, exponential backoff retries, and deterministic fallback commentary.
 * - Broadcasts commentary only after PostgreSQL commits the completed row.
 */
export class CommentaryWorker {
  private readonly pool: Pick<DbPoolLike, "query" | "connect">;
  private readonly aiProvider: AiProvider;
  private readonly onCommentaryReady?: CommentaryReadyListener;
  private readonly pollIntervalMs: number;
  private readonly concurrency: number;
  private readonly maxAttempts: number;
  private readonly leaseDurationMs: number;
  private readonly baseBackoffMs: number;

  private timer: NodeJS.Timeout | null = null;
  private activeCount = 0;
  private stopping = false;
  private activePromises = new Set<Promise<void>>();

  constructor(options: CommentaryWorkerOptions) {
    this.pool = options.pool;
    this.aiProvider = options.aiProvider;
    this.onCommentaryReady = options.onCommentaryReady;
    this.pollIntervalMs = Math.max(100, options.pollIntervalMs ?? 1000);
    this.concurrency = Math.max(1, Math.min(5, options.concurrency ?? 2));
    this.maxAttempts = Math.max(1, options.maxAttempts ?? 3);
    this.leaseDurationMs = Math.max(1000, options.leaseDurationMs ?? 30_000);
    this.baseBackoffMs = Math.max(100, options.baseBackoffMs ?? 1000);
  }

  public start(): void {
    if (this.timer !== null) {
      return;
    }
    this.stopping = false;
    this.timer = setInterval(() => {
      this.drain();
    }, this.pollIntervalMs);
    this.timer.unref();
    this.drain();
  }

  public async stop(): Promise<void> {
    this.stopping = true;
    if (this.timer !== null) {
      clearInterval(this.timer);
      this.timer = null;
    }
    if (this.activePromises.size > 0) {
      await Promise.allSettled(Array.from(this.activePromises));
    }
  }

  public isRunning(): boolean {
    return this.timer !== null;
  }

  /**
   * Triggers immediate polling for newly queued jobs without blocking callers.
   */
  public kick(): void {
    if (!this.stopping) {
      this.drain();
    }
  }

  public async processOne(): Promise<CommentaryRecord | null> {
    const job = await this.claimNextJob();
    if (!job) {
      return null;
    }

    const ballInput: BallCommentaryInput = {
      innings: Number(job.innings),
      over_number: Number(job.over_number),
      ball_number: Number(job.ball_number),
      batter: job.batter,
      bowler: job.bowler,
      bat_runs: Number(job.bat_runs),
      extras: Number(job.extras),
      extra_type: job.extra_type ?? null,
      total_runs: Number(job.total_runs),
      legal: Boolean(job.legal),
      is_wicket: Boolean(job.is_wicket),
      wicket_type: job.wicket_type ?? null
    };

    try {
      const commentary = await generateAiCommentary(this.aiProvider, ballInput);
      return await this.completeJob(job, commentary, "ai");
    } catch (error) {
      const errorCode =
        error instanceof AiProviderError ? error.code : "INVALID_COMMENTARY";

      if (job.attempts < this.maxAttempts && errorCode !== "UNCONFIGURED") {
        const backoffMs = this.baseBackoffMs * 2 ** (job.attempts - 1);
        await this.rescheduleJob(job.id, errorCode, backoffMs);
        return null;
      }

      const fallback = buildFallbackCommentary(ballInput);
      return await this.completeJob(job, fallback, "fallback", errorCode);
    }
  }

  private drain(): void {
    while (!this.stopping && this.activeCount < this.concurrency) {
      this.activeCount += 1;
      let task!: Promise<void>;
      task = (async () => {
        try {
          let processed = await this.processOne();
          while (processed !== null && !this.stopping) {
            processed = await this.processOne();
          }
        } catch (err) {
          const message = err instanceof Error ? err.message : "Unknown worker error";
          console.error(`[commentaryWorker] Error: ${message}`);
        } finally {
          this.activeCount -= 1;
          this.activePromises.delete(task);
        }
      })();
      this.activePromises.add(task);
    }
  }

  private async claimNextJob(): Promise<ClaimedJob | null> {
    const leaseSeconds = Math.ceil(this.leaseDurationMs / 1000);
    return withTransaction(this.pool, async (client) => {
      const claimRes = await client.query<ClaimedJob>(
        `
        WITH next_job AS (
          SELECT id
          FROM ball_commentaries
          WHERE (status = 'pending' AND available_at <= NOW())
             OR (status = 'processing' AND locked_until <= NOW())
          ORDER BY available_at ASC, seq ASC
          LIMIT 1
          FOR UPDATE SKIP LOCKED
        )
        UPDATE ball_commentaries c
        SET
          status = 'processing',
          attempts = c.attempts + 1,
          locked_until = NOW() + make_interval(secs => $1),
          updated_at = NOW()
        FROM next_job, balls b
        WHERE c.id = next_job.id
          AND b.match_id = c.match_id
          AND b.seq = c.seq
        RETURNING
          c.id,
          c.match_id,
          c.seq,
          c.attempts,
          b.innings,
          b.over_number,
          b.ball_number,
          b.batter,
          b.bowler,
          b.bat_runs,
          b.extras,
          b.extra_type,
          b.total_runs,
          b.legal,
          b.is_wicket,
          b.wicket_type;
        `,
        [leaseSeconds]
      );

      return claimRes.rows[0] ?? null;
    });
  }

  private async rescheduleJob(
    id: string | number,
    errorCode: string,
    backoffMs: number
  ): Promise<void> {
    const backoffSeconds = Math.max(1, Math.ceil(backoffMs / 1000));
    await this.pool.query(
      `
      UPDATE ball_commentaries
      SET
        status = 'pending',
        locked_until = NULL,
        available_at = NOW() + make_interval(secs => $2),
        last_error_code = $3,
        updated_at = NOW()
      WHERE id = $1 AND status = 'processing';
      `,
      [id, backoffSeconds, errorCode]
    );
  }

  private async completeJob(
    job: ClaimedJob,
    commentary: string,
    source: CommentarySource,
    errorCode: string | null = null
  ): Promise<CommentaryRecord | null> {
    const result = await withTransaction(this.pool, async (client) => {
      const updateRes = await client.query<{
        match_id: string;
        seq: number;
        commentary: string;
        source: CommentarySource;
        updated_at: string | Date;
      }>(
        `
        UPDATE ball_commentaries
        SET
          commentary = $2,
          source = $3,
          status = 'completed',
          locked_until = NULL,
          last_error_code = $4,
          updated_at = NOW()
        WHERE id = $1 AND status <> 'completed'
        RETURNING match_id, seq, commentary, source, updated_at;
        `,
        [job.id, commentary, source, errorCode]
      );

      const row = updateRes.rows[0];
      if (!row) {
        return null;
      }

      // Mirror completed commentary onto balls.commentary for convenient single-table reads.
      await client.query(
        `
        UPDATE balls
        SET commentary = $3
        WHERE match_id = $1 AND seq = $2;
        `,
        [row.match_id, row.seq, row.commentary]
      );

      return {
        matchId: row.match_id,
        seq: Number(row.seq),
        commentary: row.commentary,
        source: row.source,
        updatedAt:
          row.updated_at instanceof Date ? row.updated_at.toISOString() : String(row.updated_at)
      };
    });

    if (result && this.onCommentaryReady) {
      try {
        this.onCommentaryReady(result);
      } catch (err) {
        const message = err instanceof Error ? err.message : "Unknown commentary listener error";
        console.error(`[commentaryWorker] Post-commit listener failed: ${message}`);
      }
    }

    return result;
  }
}
