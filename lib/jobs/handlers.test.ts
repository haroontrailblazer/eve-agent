import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/access/status", () => ({ isBrandOwnerApproved: vi.fn() }));
vi.mock("@/lib/notify/publishing", () => ({
  notifyFailedJob: vi.fn(),
  notifyPublishedJob: vi.fn(),
  notifyReconnectJob: vi.fn(),
}));
vi.mock("@/lib/publish/run", () => ({ runPublishJob: vi.fn() }));
vi.mock("@/lib/social/upkeep", () => ({ runTokenUpkeep: vi.fn() }));

import { isBrandOwnerApproved } from "@/lib/access/status";
import { HELD_JOB_DELAY_MS, holdJobsForInactiveBrands, JOB_HANDLERS } from "@/lib/jobs/handlers";
import { notifyFailedJob, notifyPublishedJob, notifyReconnectJob } from "@/lib/notify/publishing";
import { runPublishJob } from "@/lib/publish/run";
import { runTokenUpkeep } from "@/lib/social/upkeep";
import type { JobRecord } from "@/lib/jobs/types";

const now = new Date("2026-12-11T10:00:00Z");
const job = {
  id: "j1",
  brandId: "b1",
  kind: "publish_post",
  payload: { draftId: "d1", revision: 1 },
  nextRunAt: now,
  status: "running",
  attempts: 0,
  leaseToken: "t",
  lastError: null,
  dedupeKey: "k",
} satisfies JobRecord<"publish_post">;

describe("holdJobsForInactiveBrands", () => {
  it("reschedules an inactive brand's job an hour out without running it", async () => {
    const inner = vi.fn(async () => ({ kind: "done" as const }));
    const wrapped = holdJobsForInactiveBrands({ publish_post: inner }, async () => false);

    await expect(wrapped.publish_post!(job, now)).resolves.toEqual({
      kind: "reschedule",
      at: new Date("2026-12-11T11:00:00.000Z"),
    });
    expect(inner).not.toHaveBeenCalled();
  });

  it("returns the inner outcome for an active brand", async () => {
    const inner = vi.fn(async () => ({ kind: "done" as const }));
    const wrapped = holdJobsForInactiveBrands({ publish_post: inner }, async () => true);

    await expect(wrapped.publish_post!(job, now)).resolves.toEqual({ kind: "done" });
    expect(inner).toHaveBeenCalledWith(job, now);
  });
});

describe("holdJobsForInactiveBrands errors", () => {
  it("propagates a failing brand check without running the handler", async () => {
    const inner = vi.fn(async () => ({ kind: "done" as const }));
    const wrapped = holdJobsForInactiveBrands({ publish_post: inner }, async () => {
      throw new Error("db down");
    });

    await expect(wrapped.publish_post!(job, now)).rejects.toThrow("db down");
    expect(inner).not.toHaveBeenCalled();
  });
});

const BASES = {
  publish_post: runPublishJob,
  notify_published: notifyPublishedJob,
  notify_failed: notifyFailedJob,
  notify_reconnect: notifyReconnectJob,
  token_upkeep: runTokenUpkeep,
} as const;

const asMock = (fn: unknown) => fn as ReturnType<typeof vi.fn>;

describe("JOB_HANDLERS wiring", () => {
  it.each(Object.keys(BASES) as (keyof typeof BASES)[])(
    "runs the matching base handler for %s when the owner is approved",
    async (kind) => {
      vi.mocked(isBrandOwnerApproved).mockResolvedValue(true);
      const outcome = { kind: "done" as const };
      for (const fn of Object.values(BASES)) asMock(fn).mockReset();
      asMock(BASES[kind]).mockResolvedValue(outcome);
      const j = { ...job, kind } as never;

      await expect((JOB_HANDLERS[kind] as (a: unknown, b: Date) => Promise<unknown>)(j, now)).resolves.toBe(outcome);
      expect(isBrandOwnerApproved).toHaveBeenCalledWith("b1");
      expect(BASES[kind]).toHaveBeenCalledWith(j, now);
      for (const [other, fn] of Object.entries(BASES)) {
        if (other !== kind) expect(fn).not.toHaveBeenCalled();
      }
    },
  );

  it.each(Object.keys(BASES) as (keyof typeof BASES)[])(
    "holds %s when the owner is not approved",
    async (kind) => {
      vi.mocked(isBrandOwnerApproved).mockResolvedValue(false);
      for (const fn of Object.values(BASES)) asMock(fn).mockReset();

      await expect(
        (JOB_HANDLERS[kind] as (a: unknown, b: Date) => Promise<unknown>)({ ...job, kind }, now),
      ).resolves.toEqual({ kind: "reschedule", at: new Date(now.getTime() + HELD_JOB_DELAY_MS) });
      for (const fn of Object.values(BASES)) expect(fn).not.toHaveBeenCalled();
    },
  );
});

describe("JOB_HANDLERS", () => {
  it("covers all five kinds", () => {
    expect(Object.keys(JOB_HANDLERS).sort()).toEqual(
      ["notify_failed", "notify_published", "notify_reconnect", "publish_post", "token_upkeep"],
    );
  });
});
