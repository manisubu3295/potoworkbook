import { Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import { Queue } from 'bullmq';
import { config } from '../common/config';
import { PipelineService } from './pipeline.service';

export const EXTRACTION_QUEUE = 'extraction';
export const redisConnection = () => {
  const u = new URL(config.redisUrl);
  return { host: u.hostname, port: Number(u.port || 6379), password: u.password || undefined, maxRetriesPerRequest: null };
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

  async enqueue(fileId: string) {
    if (this.inline) {
      const p = this.pipeline.processFile(fileId).catch((e) => this.log.error(e.message));
      this.pending.add(p);
      void p.finally(() => this.pending.delete(p));
      return;
    }
    await this.queue!.add('file', { fileId }, { jobId: fileId, attempts: 2, backoff: { type: 'exponential', delay: 10_000 }, removeOnComplete: 1000, removeOnFail: 5000 });
  }

  /** Is anything processing jobs? (inline mode always is) */
  async health(): Promise<{ inline: boolean; workers: number; waiting: number; active: number; failed: number }> {
    if (this.inline) return { inline: true, workers: 1, waiting: 0, active: this.pending.size, failed: 0 };
    const [workers, counts] = await Promise.all([this.queue!.getWorkers().catch(() => []), this.queue!.getJobCounts('waiting', 'active', 'failed', 'delayed')]);
    return { inline: false, workers: workers.length, waiting: (counts.waiting ?? 0) + (counts.delayed ?? 0), active: counts.active ?? 0, failed: counts.failed ?? 0 };
  }

  async drain() {
    while (this.pending.size) await Promise.all([...this.pending]);
  }

  async onModuleDestroy() {
    await this.queue?.close();
  }
}
