import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/access/status", () => ({ isBrandOwnerApproved: vi.fn() }));
vi.mock("@/lib/notify/publishing", () => ({
  notifyFailedJob: vi.fn(),
  notifyPublishedJob: vi.fn(),
  notifyReconnectJob: vi.fn(),
}));
vi.mock("@/lib/publish/run", () => ({ runPublishJob: vi.fn() }));
vi.mock("@/lib/social/upkeep", () => ({ runTokenUpkeep: vi.fn() }));

import { holdJobsForInactiveBrands, JOB_HANDLERS } from "@/lib/jobs/handlers";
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

describe("JOB_HANDLERS", () => {
  it("covers all five kinds", () => {
    expect(Object.keys(JOB_HANDLERS).sort()).toEqual(
      ["notify_failed", "notify_published", "notify_reconnect", "publish_post", "token_upkeep"],
    );
  });
});
