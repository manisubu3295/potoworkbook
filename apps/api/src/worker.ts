import 'reflect-metadata';
import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { assertProductionConfig } from './common/production-check';
import { Worker } from 'bullmq';
import { AppModule } from './app.module';
import { PipelineService } from './extraction/pipeline.service';
import { EXTRACTION_QUEUE, ExtractionQueue, redisConnection } from './extraction/queue.service';

/** Background worker: reads bills (rules, OCR, AI). Run several for throughput. */
async function main() {
  assertProductionConfig();
  const app = await NestFactory.createApplicationContext(AppModule, { logger: ['log', 'warn', 'error'] });
  const pipeline = app.get(PipelineService);
  const log = new Logger('Worker');
  const concurrency = Number(process.env.WORKER_CONCURRENCY ?? 2);
  const worker = new Worker(
    EXTRACTION_QUEUE,
    // the last attempt falls back to manual entry; earlier ones leave the file for a retry if the reader is down
    async (job) => pipeline.processFile(job.data.fileId, { retryLater: job.attemptsMade + 1 < (job.opts.attempts ?? 1) }),
    { connection: redisConnection(), concurrency },
  );
  worker.on('error', (err) => log.warn(`queue connection: ${err.message}`));
  // files saved while Redis was down are queued once it is back
  const queue = app.get(ExtractionQueue);
  const sweep = setInterval(() => queue.requeueStranded().catch((e) => log.warn(`sweep: ${e.message}`)), Number(process.env.REQUEUE_EVERY_MS ?? 60_000));
  worker.on('completed', (job) => log.log(`done ${job.data.fileId}`));
  worker.on('failed', (job, err) => log.error(`failed ${job?.data.fileId}: ${err.message}`));
  log.log(`Extraction worker started (concurrency ${concurrency})`);
  const stop = async () => {
    clearInterval(sweep);
    await worker.close();
    await app.close();
    process.exit(0);
  };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
}

main();
