import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { db } from "@/lib/db/client";
import type { JobKind, JobPayloads, JobRecord, JobStatus } from "@/lib/jobs/types";

// The durable job queue. neon-http has no transactions, so every write is one
// conditional statement: enqueue is an upsert, claims take a lease, and every
// state change after a claim is guarded on the lease token.

export const CLAIM_EARLY_MS = 30_000;

function toDate(value: unknown): Date {
  return value instanceof Date ? value : new Date(String(value));
}

function toJob(row: Record<string, unknown>): JobRecord {
  return {
    id: String(row.id),
    brandId: String(row.brand_id),
    kind: row.kind as JobKind,
    payload: row.payload as JobPayloads[JobKind],
    nextRunAt: toDate(row.next_run_at),
    status: row.status as JobStatus,
    attempts: Number(row.attempts),
    leaseToken: row.lease_token === null || row.lease_token === undefined ? null : String(row.lease_token),
    lastError: row.last_error === null || row.last_error === undefined ? null : String(row.last_error),
    dedupeKey: String(row.dedupe_key),
  } as JobRecord;
}

// Returns null when a running job holds the dedupe key.
export async function enqueueJob<K extends JobKind>(input: {
  readonly brandId: string;
  readonly kind: K;
  readonly payload: JobPayloads[K];
  readonly runAt: Date;
  readonly dedupeKey: string;
}): Promise<JobRecord<K> | null> {
  const result = await db.execute(sql`
insert into "scheduled_job" ("id", "brand_id", "kind", "payload", "next_run_at", "dedupe_key")
values (${randomUUID()}, ${input.brandId}, ${input.kind}, ${JSON.stringify(input.payload)}::jsonb, ${input.runAt.toISOString()}::timestamptz, ${input.dedupeKey})
on conflict ("dedupe_key") do update set
  "payload" = excluded."payload", "next_run_at" = excluded."next_run_at", "status" = 'pending',
  "attempts" = 0, "last_error" = null, "lease_until" = null, "lease_token" = null,
  "wake_requested_for" = null, "updated_at" = now()
where "scheduled_job"."status" <> 'running'
returning *`);
  const row = result.rows[0];
  return row ? (toJob(row) as JobRecord<K>) : null;
}

export async function claimDueJobs(input: {
  readonly limit: number;
  readonly leaseMs: number;
}): Promise<JobRecord[]> {
  const result = await db.execute(sql`
update "scheduled_job" set "status" = 'running', "lease_token" = ${randomUUID()}, "lease_until" = now() + ${input.leaseMs}::double precision * interval '1 millisecond', "attempts" = "attempts" + 1, "updated_at" = now()
where "id" in (
  select "id" from "scheduled_job"
  where ("status" = 'pending' and "next_run_at" <= now() + interval '30 seconds')
     or ("status" = 'running' and "lease_until" < now())
  order by "next_run_at" limit ${input.limit} for update skip locked)
returning *`);
  return result.rows.map(toJob);
}

export async function completeJob(id: string, leaseToken: string): Promise<void> {
  await db.execute(sql`
update "scheduled_job" set "status" = 'done', "lease_until" = null, "lease_token" = null, "updated_at" = now()
where "id" = ${id} and "lease_token" = ${leaseToken}`);
}

export async function releaseJob(
  id: string,
  leaseToken: string,
  input: { readonly at: Date; readonly error: string | null; readonly resetAttempts: boolean },
): Promise<void> {
  await db.execute(sql`
update "scheduled_job" set "status" = 'pending', "next_run_at" = ${input.at.toISOString()}::timestamptz, "last_error" = ${input.error},
  "attempts" = case when ${input.resetAttempts} then 0 else "attempts" end,
  "lease_until" = null, "lease_token" = null, "wake_requested_for" = null, "updated_at" = now()
where "id" = ${id} and "lease_token" = ${leaseToken}`);
}

export async function failJob(id: string, leaseToken: string, error: string): Promise<void> {
  await db.execute(sql`
update "scheduled_job" set "status" = 'failed', "last_error" = ${error}, "lease_until" = null, "lease_token" = null, "updated_at" = now()
where "id" = ${id} and "lease_token" = ${leaseToken}`);
}

export async function cancelJob(dedupeKey: string): Promise<boolean> {
  const result = await db.execute(sql`
update "scheduled_job" set "status" = 'cancelled', "updated_at" = now()
where "dedupe_key" = ${dedupeKey} and "status" = 'pending'
returning "id"`);
  return result.rows.length > 0;
}

export async function listJobsNeedingWake(
  horizonMs: number,
): Promise<{ id: string; nextRunAt: Date }[]> {
  const result = await db.execute(sql`
select "id", "next_run_at" from "scheduled_job"
where "status" = 'pending'
  and "next_run_at" <= now() + ${horizonMs}::double precision * interval '1 millisecond'
  and ("wake_requested_for" is null or "wake_requested_for" <> "next_run_at")
order by "next_run_at"`);
  return result.rows.map((row) => ({ id: String(row.id), nextRunAt: toDate(row.next_run_at) }));
}

export async function markWakeRequested(id: string, runAt: Date): Promise<void> {
  await db.execute(sql`
update "scheduled_job" set "wake_requested_for" = ${runAt.toISOString()}::timestamptz
where "id" = ${id}`);
}
