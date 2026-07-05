/**
 * Dead-letter queue access for the admin panel (docs/admin-panel.md §3.5). BullMQ keeps failed jobs
 * (up to `removeOnFail`) on the same queue; this exposes them read-only with retry/discard actions.
 * Full payloads (message text/amounts) live only here — admin-visible, auto-purged (Rule #10).
 */
import type { DlqJob } from '@budget/shared';
import { messagesQueue } from '../queue.js';

/** Failed-job count — a Dashboard KPI. */
export function dlqCount(): Promise<number> {
  return messagesQueue.getFailedCount();
}

/** Pending work depth (waiting + active + delayed) — a Dashboard KPI. */
export async function queueDepth(): Promise<number> {
  const counts = await messagesQueue.getJobCounts('waiting', 'active', 'delayed');
  return (counts.waiting ?? 0) + (counts.active ?? 0) + (counts.delayed ?? 0);
}

/** A page of failed jobs with their payload + error, newest first. */
export async function listDlq(limit: number): Promise<DlqJob[]> {
  const jobs = await messagesQueue.getJobs(['failed'], 0, Math.max(0, limit - 1), false);
  return jobs.map((j) => ({
    id: String(j.id),
    name: j.name,
    attemptsMade: j.attemptsMade,
    failedReason: j.failedReason ?? null,
    timestamp: j.timestamp,
    data: j.data,
  }));
}

/** Re-enqueue a failed job for another attempt. Returns false if the id no longer exists. */
export async function retryDlq(id: string): Promise<boolean> {
  const job = await messagesQueue.getJob(id);
  if (!job) return false;
  await job.retry('failed');
  return true;
}

/** Drop a failed job permanently. Returns false if the id no longer exists. */
export async function discardDlq(id: string): Promise<boolean> {
  const job = await messagesQueue.getJob(id);
  if (!job) return false;
  await job.remove();
  return true;
}
