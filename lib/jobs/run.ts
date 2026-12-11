import { claimDueJobs, completeJob, failJob, releaseJob } from "@/lib/jobs/store";
import type { JobHandlers, JobOutcome, JobRecord } from "@/lib/jobs/types";

export const JOB_LEASE_MS = 300_000;
export const JOB_RETRY_DELAYS_MS = [60_000, 300_000, 900_000] as const;
export const MAX_JOB_ATTEMPTS = 4;

// Anything written to last_error passes through here: long token-like runs are
// redacted and the text is capped, so a provider error can't leak a secret.
export function safeJobError(value: unknown): string {
  const text = value instanceof Error ? value.message : typeof value === "string" ? value : "Job handler threw.";
  return text.replace(/[A-Za-z0-9._~+/=-]{24,}/g, "[redacted]").slice(0, 200);
}

type Tally = { ran: number; retried: number; failed: number };

async function runOne(job: JobRecord, handlers: JobHandlers, now: () => Date, tally: Tally): Promise<void> {
  const token = job.leaseToken;
  if (!token) return;
  let outcome: JobOutcome;
  try {
    const handler = handlers[job.kind] as ((j: JobRecord, at: Date) => Promise<JobOutcome>) | undefined;
    if (!handler) throw new Error(`No handler for job kind ${job.kind}.`);
    outcome = await handler(job, now());
  } catch (error) {
    const message = safeJobError(error);
    if (job.attempts >= MAX_JOB_ATTEMPTS) {
      outcome = { kind: "failed", error: message };
    } else {
      const delay = JOB_RETRY_DELAYS_MS[Math.min(job.attempts, JOB_RETRY_DELAYS_MS.length) - 1] ?? JOB_RETRY_DELAYS_MS[0];
      await releaseJob(job.id, token, {
        at: new Date(now().getTime() + delay),
        error: message,
        resetAttempts: false,
      });
      tally.retried += 1;
      return;
    }
  }

  switch (outcome.kind) {
    case "done":
      await completeJob(job.id, token);
      return;
    case "reschedule":
      await releaseJob(job.id, token, { at: outcome.at, error: null, resetAttempts: true });
      return;
    case "retry":
      await releaseJob(job.id, token, { at: outcome.at, error: safeJobError(outcome.error), resetAttempts: true });
      tally.retried += 1;
      return;
    case "failed":
      await failJob(job.id, token, safeJobError(outcome.error));
      tally.failed += 1;
      console.error(`job failed kind=${job.kind} id=${job.id}`);
      return;
  }
}

export async function runDueJobs(input: {
  readonly handlers: JobHandlers;
  readonly budgetMs: number;
  readonly now?: () => Date;
  readonly batchSize?: number;
}): Promise<Tally> {
  const now = input.now ?? (() => new Date());
  const batchSize = input.batchSize ?? 5;
  const started = Date.now();
  const tally: Tally = { ran: 0, retried: 0, failed: 0 };

  do {
    const batch = await claimDueJobs({ limit: batchSize, leaseMs: JOB_LEASE_MS });
    if (batch.length === 0) break;
    for (const job of batch) {
      try {
        await runOne(job, input.handlers, now, tally);
      } catch {
        // A store write failed; the lease expires and the job is claimed again.
        console.error(`job settle failed kind=${job.kind} id=${job.id}`);
      }
      tally.ran += 1;
    }
  } while (Date.now() - started < input.budgetMs);

  return tally;
}
