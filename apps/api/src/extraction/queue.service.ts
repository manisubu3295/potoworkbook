import { Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import { Queue } from 'bullmq';
import { config } from '../common/config';
import { PipelineService } from './pipeline.service';

export const EXTRACTION_QUEUE = 'extraction';
/** a short outage of the bill reader is retried (10 s, 20 s, 40 s, 80 s) before the bill falls back to manual entry */
export const EXTRACTION_ATTEMPTS = 5;
export const redisConnection = () => {
  const u = new URL(config.redisUrl);
  const db = Number(u.pathname.replace(/^\//, '') || 0);
  return {
    host: u.hostname,
    port: Number(u.port || 6379),
    username: u.username ? decodeURIComponent(u.username) : undefined,
    password: u.password ? decodeURIComponent(u.password) : undefined,
    db: Number.isInteger(db) && db >= 0 ? db : 0,
    // rediss:// = TLS (managed Redis)
    tls: u.protocol === 'rediss:' ? {} : undefined,
    maxRetriesPerRequest: null,
  };
};

/**
 * Extraction jobs go to Redis/BullMQ and are processed by `npm run worker`.
 * QUEUE_INLINE=true (tests, single-box dev) runs them in-process instead.
 */
@Injectable()
export class ExtractionQueue implements OnModuleDestroy {
  private log = new Logger('ExtractionQueue');
  private queue?: Queue;
  private inline = process.env.QUEUE_INLINE === 'true';
  /** promises of inline jobs, so tests can await them */
  readonly pending = new Set<Promise<void>>();

  constructor(private pipeline: PipelineService) {
    if (!this.inline) this.queue = new Queue(EXTRACTION_QUEUE, { connection: redisConnection() });
  }

  async enqueue(fileId: string): Promise<boolean> {
    if (this.inline) {
      const p = this.pipeline.processFile(fileId).catch((e) => this.log.error(e.message));
      this.pending.add(p);
      void p.finally(() => this.pending.delete(p));
      return true;
    }
    // never hang an upload on Redis: if the queue does not answer in time the file stays UPLOADED
    // and the worker's sweep (requeueStranded) puts it on the queue once Redis is back
    const add = this.queue!.add('file', { fileId }, { jobId: fileId, attempts: EXTRACTION_ATTEMPTS, backoff: { type: 'exponential', delay: 10_000 }, removeOnComplete: 1000, removeOnFail: 5000 });
    let timer: NodeJS.Timeout | undefined;
    const ok = await Promise.race([
      add.then(() => true),
      new Promise<boolean>((res) => (timer = setTimeout(() => res(false), Number(process.env.QUEUE_ADD_TIMEOUT_MS ?? 5000)))),
    ]).catch((e) => {
      this.log.warn(`queue unavailable for ${fileId}: ${e.message}`);
      return false;
    });
    clearTimeout(timer);
    if (!ok) {
      add.catch(() => undefined);
      this.log.warn(`file ${fileId} saved; it will be queued when Redis answers again`);
    }
    return ok;
  }

  /** Files saved while the queue was down: put them on the queue (the job id is the file id, so never twice). */
  async requeueStranded(olderThanMs = 60_000) {
    const stranded = await this.pipeline.strandedFiles(olderThanMs);
    let n = 0;
    for (const id of stranded) if (await this.enqueue(id)) n++;
    if (n) this.log.log(`requeued ${n} file(s) saved while the queue was down`);
    return n;
  }

  /** Is anything processing jobs? (inline mode always is) */
  async health(): Promise<{ inline: boolean; workers: number; waiting: number; active: number; failed: number }> {
    if (this.inline) return { inline: true, workers: 1, waiting: 0, active: this.pending.size, failed: 0 };
    // Redis down: answer at once with "no worker" instead of hanging the page
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<null>((res) => (timer = setTimeout(() => res(null), 3000)));
    const got = await Promise.race([
      Promise.all([this.queue!.getWorkers().catch(() => []), this.queue!.getJobCounts('waiting', 'active', 'failed', 'delayed')]),
      timeout,
    ]).catch(() => null);
    clearTimeout(timer);
    if (!got) return { inline: false, workers: 0, waiting: 0, active: 0, failed: 0 };
    const [workers, counts] = got;
    return { inline: false, workers: workers.length, waiting: (counts.waiting ?? 0) + (counts.delayed ?? 0), active: counts.active ?? 0, failed: counts.failed ?? 0 };
  }

  async drain() {
    while (this.pending.size) await Promise.all([...this.pending]);
  }

  async onModuleDestroy() {
    await this.queue?.close();
  }
}
