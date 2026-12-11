import { PgDialect } from "drizzle-orm/pg-core";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ execute: vi.fn() }));

vi.mock("@/lib/db/client", () => ({ db: { execute: mocks.execute } }));

const {
  cancelJob,
  claimDueJobs,
  completeJob,
  enqueueJob,
  failJob,
  listJobsNeedingWake,
  markWakeRequested,
  releaseJob,
} = await import("@/lib/jobs/store");

const NOW = "2026-12-11T10:00:00.000Z";

function rawRow(overrides: Record<string, unknown> = {}) {
  return {
    id: "j1",
    brand_id: "b1",
    kind: "publish_post",
    payload: { draftId: "d1", revision: 2 },
    next_run_at: NOW,
    status: "pending",
    attempts: 0,
    lease_token: null,
    last_error: null,
    dedupe_key: "publish:d1",
    ...overrides,
  };
}

function render(query: unknown) {
  return new PgDialect().sqlToQuery(query as Parameters<PgDialect["sqlToQuery"]>[0]);
}

function lastQuery() {
  return render(mocks.execute.mock.calls.at(-1)?.[0]);
}

beforeEach(() => {
  mocks.execute.mockReset();
  mocks.execute.mockResolvedValue({ rows: [] });
});

describe("enqueueJob", () => {
  const input = {
    brandId: "b1",
    kind: "publish_post" as const,
    payload: { draftId: "d1", revision: 2 },
    runAt: new Date(NOW),
    dedupeKey: "publish:d1",
  };

  it("upserts on dedupe_key unless a running job holds it", async () => {
    mocks.execute.mockResolvedValue({ rows: [rawRow()] });
    const job = await enqueueJob(input);
    const q = lastQuery();
    expect(q.sql).toContain('on conflict ("dedupe_key") do update');
    expect(q.sql).toContain(`"scheduled_job"."status" <> 'running'`);
    expect(q.sql).toContain(`"status" = 'pending'`);
    expect(q.sql).toContain('"attempts" = 0');
    expect(q.sql).toContain('"wake_requested_for" = null');
    expect(job).toMatchObject({ id: "j1", brandId: "b1", kind: "publish_post", nextRunAt: new Date(NOW) });
  });

  it("returns null when a running job holds the key", async () => {
    expect(await enqueueJob(input)).toBeNull();
  });
});

describe("claimDueJobs", () => {
  it("claims pending and expired-lease jobs in one statement", async () => {
    mocks.execute.mockResolvedValue({ rows: [rawRow({ status: "running", attempts: 1, lease_token: "t1" })] });
    const jobs = await claimDueJobs({ limit: 5, leaseMs: 300_000 });
    expect(mocks.execute).toHaveBeenCalledTimes(1);
    const q = lastQuery();
    expect(q.sql).toContain("for update skip locked");
    expect(q.sql).toContain("interval '30 seconds'");
    expect(q.sql).toContain(`"status" = 'pending'`);
    expect(q.sql).toContain(`"status" = 'running' and "lease_until" < now()`);
    expect(q.sql).toContain('"attempts" = "attempts" + 1');
    expect(q.sql).toContain("returning *");
    expect(q.params).toContain(5);
    expect(jobs).toHaveLength(1);
    expect(jobs[0]).toMatchObject({ id: "j1", attempts: 1, leaseToken: "t1", status: "running" });
  });
});

describe("state changes", () => {
  it("completeJob filters on the lease token", async () => {
    await completeJob("j1", "t1");
    const q = lastQuery();
    expect(q.sql).toContain(`"status" = 'done'`);
    expect(q.sql).toContain('"lease_token" =');
    expect(q.params).toContain("t1");
  });

  it("releaseJob filters on the lease token and can keep attempts", async () => {
    await releaseJob("j1", "t1", { at: new Date(NOW), error: "boom", resetAttempts: false });
    const q = lastQuery();
    expect(q.sql).toContain(`"status" = 'pending'`);
    expect(q.sql).toContain('"lease_token" =');
    expect(q.params).toContain(false);
    await releaseJob("j1", "t1", { at: new Date(NOW), error: null, resetAttempts: true });
    expect(lastQuery().params).toContain(true);
  });

  it("failJob filters on the lease token", async () => {
    await failJob("j1", "t1", "bad");
    const q = lastQuery();
    expect(q.sql).toContain(`"status" = 'failed'`);
    expect(q.sql).toContain('"lease_token" =');
  });

  it("cancelJob only cancels pending jobs", async () => {
    expect(await cancelJob("publish:d1")).toBe(false);
    mocks.execute.mockResolvedValue({ rows: [{ id: "j1" }] });
    expect(await cancelJob("publish:d1")).toBe(true);
    const q = lastQuery();
    expect(q.sql).toContain(`"status" = 'cancelled'`);
    expect(q.sql).toContain(`"status" = 'pending'`);
  });
});

describe("wake bookkeeping", () => {
  it("lists pending jobs whose wake is missing or stale", async () => {
    mocks.execute.mockResolvedValue({ rows: [{ id: "j1", next_run_at: NOW }] });
    const jobs = await listJobsNeedingWake(60_000);
    const q = lastQuery();
    expect(q.sql).toContain(`"status" = 'pending'`);
    expect(q.sql).toContain('"wake_requested_for" is null or "wake_requested_for" <> "next_run_at"');
    expect(jobs).toEqual([{ id: "j1", nextRunAt: new Date(NOW) }]);
  });

  it("markWakeRequested records the run time", async () => {
    await markWakeRequested("j1", new Date(NOW));
    expect(lastQuery().sql).toContain('"wake_requested_for"');
  });
});
