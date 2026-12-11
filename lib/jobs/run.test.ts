import { beforeEach, describe, expect, it, vi } from "vitest";
import type { JobRecord } from "@/lib/jobs/types";

const store = vi.hoisted(() => ({
  claimDueJobs: vi.fn(),
  completeJob: vi.fn(),
  releaseJob: vi.fn(),
  failJob: vi.fn(),
}));

vi.mock("@/lib/jobs/store", () => store);

const { runDueJobs, safeJobError } = await import("@/lib/jobs/run");

const NOW = new Date("2026-12-11T10:00:00.000Z");

function job(overrides: Partial<JobRecord> = {}): JobRecord {
  return {
    id: "j1",
    brandId: "b1",
    kind: "token_upkeep",
    payload: { accountId: "a1" },
    nextRunAt: NOW,
    status: "running",
    attempts: 1,
    leaseToken: "t1",
    lastError: null,
    dedupeKey: "upkeep:a1",
    ...overrides,
  } as JobRecord;
}

function queue(...batches: JobRecord[][]) {
  for (const batch of batches) store.claimDueJobs.mockResolvedValueOnce(batch);
  store.claimDueJobs.mockResolvedValue([]);
}

beforeEach(() => {
  for (const fn of Object.values(store)) fn.mockReset();
  store.claimDueJobs.mockResolvedValue([]);
  vi.spyOn(console, "error").mockImplementation(() => {});
});

const now = () => NOW;

describe("runDueJobs", () => {
  it("completes a done job", async () => {
    queue([job()]);
    const result = await runDueJobs({
      handlers: { token_upkeep: async () => ({ kind: "done" }) },
      budgetMs: 10_000,
      now,
    });
    expect(store.completeJob).toHaveBeenCalledWith("j1", "t1");
    expect(result).toEqual({ ran: 1, retried: 0, failed: 0 });
  });

  it("releases a reschedule outcome with attempts reset", async () => {
    const at = new Date(NOW.getTime() + 1000);
    queue([job()]);
    await runDueJobs({ handlers: { token_upkeep: async () => ({ kind: "reschedule", at }) }, budgetMs: 10_000, now });
    expect(store.releaseJob).toHaveBeenCalledWith("j1", "t1", { at, error: null, resetAttempts: true });
  });

  it("releases a retry outcome with resetAttempts true", async () => {
    const at = new Date(NOW.getTime() + 5000);
    queue([job()]);
    const result = await runDueJobs({
      handlers: { token_upkeep: async () => ({ kind: "retry", at, error: "later" }) },
      budgetMs: 10_000,
      now,
    });
    expect(store.releaseJob).toHaveBeenCalledWith("j1", "t1", { at, error: "later", resetAttempts: true });
    expect(result.retried).toBe(1);
  });

  it("fails a failed outcome", async () => {
    queue([job()]);
    const result = await runDueJobs({
      handlers: { token_upkeep: async () => ({ kind: "failed", error: "nope" }) },
      budgetMs: 10_000,
      now,
    });
    expect(store.failJob).toHaveBeenCalledWith("j1", "t1", "nope");
    expect(result.failed).toBe(1);
  });

  it("releases a throwing handler at now + 60 s without resetting attempts", async () => {
    queue([job({ attempts: 1 })]);
    const result = await runDueJobs({
      handlers: {
        token_upkeep: async () => {
          throw new Error("boom");
        },
      },
      budgetMs: 10_000,
      now,
    });
    expect(store.releaseJob).toHaveBeenCalledWith("j1", "t1", {
      at: new Date(NOW.getTime() + 60_000),
      error: "boom",
      resetAttempts: false,
    });
    expect(result.retried).toBe(1);
  });

  it("fails a throwing handler once attempts reach the maximum", async () => {
    queue([job({ attempts: 4 })]);
    const result = await runDueJobs({
      handlers: {
        token_upkeep: async () => {
          throw new Error("boom");
        },
      },
      budgetMs: 10_000,
      now,
    });
    expect(store.failJob).toHaveBeenCalledWith("j1", "t1", "boom");
    expect(store.releaseJob).not.toHaveBeenCalled();
    expect(result.failed).toBe(1);
  });

  it("treats an unknown kind like a throw", async () => {
    queue([job({ attempts: 2 })]);
    await runDueJobs({ handlers: {}, budgetMs: 10_000, now });
    expect(store.releaseJob).toHaveBeenCalledWith(
      "j1",
      "t1",
      expect.objectContaining({ at: new Date(NOW.getTime() + 300_000), resetAttempts: false }),
    );
  });

  it("stops after the first batch when the budget is zero", async () => {
    queue([job()], [job({ id: "j2" })]);
    await runDueJobs({ handlers: { token_upkeep: async () => ({ kind: "done" }) }, budgetMs: 0, now });
    expect(store.claimDueJobs).toHaveBeenCalledTimes(1);
    expect(store.completeJob).toHaveBeenCalledTimes(1);
  });

  it("keeps going when one job throws", async () => {
    queue([job({ id: "j1" }), job({ id: "j2", leaseToken: "t2" })]);
    let calls = 0;
    const result = await runDueJobs({
      handlers: {
        token_upkeep: async () => {
          calls += 1;
          if (calls === 1) throw new Error("boom");
          return { kind: "done" };
        },
      },
      budgetMs: 10_000,
      now,
    });
    expect(store.completeJob).toHaveBeenCalledWith("j2", "t2");
    expect(result).toEqual({ ran: 2, retried: 1, failed: 0 });
  });

  it("logs only the kind and id of a failed job", async () => {
    queue([job({ attempts: 4 })]);
    await runDueJobs({
      handlers: {
        token_upkeep: async () => {
          throw new Error("secret-token");
        },
      },
      budgetMs: 10_000,
      now,
    });
    const logged = JSON.stringify(vi.mocked(console.error).mock.calls);
    expect(logged).toContain("token_upkeep");
    expect(logged).toContain("j1");
    expect(logged).not.toContain("secret-token");
  });

  it("redacts token-like runs and caps the stored error", async () => {
    queue([job({ attempts: 1 })]);
    await runDueJobs({
      handlers: {
        token_upkeep: async () => {
          throw new Error("denied Bearer abcdefghijklmnopqrstuvwxyz0123456789");
        },
      },
      budgetMs: 10_000,
      now,
    });
    const stored = store.releaseJob.mock.calls[0][2].error as string;
    expect(stored).not.toContain("abcdefghijklmnopqrstuvwxyz0123456789");
    expect(stored).toContain("[redacted]");
  });

  it("redacts outcome error strings too", async () => {
    queue([job()]);
    await runDueJobs({
      handlers: { token_upkeep: async () => ({ kind: "failed", error: "x".repeat(500) }) },
      budgetMs: 10_000,
      now,
    });
    expect(store.failJob.mock.calls[0][2].length).toBeLessThanOrEqual(200);
  });
});

describe("safeJobError", () => {
  it("caps long messages and keeps short ones", () => {
    expect(safeJobError(new Error("a b ".repeat(200))).length).toBeLessThanOrEqual(200);
    expect(safeJobError("rate limited")).toBe("rate limited");
  });
});
