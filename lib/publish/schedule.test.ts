import { PgDialect } from "drizzle-orm/pg-core";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { DraftRecord } from "@/lib/drafts/records";

const mocks = vi.hoisted(() => ({
  execute: vi.fn(),
  getDraft: vi.fn(),
  getSocialAccount: vi.fn(),
  enqueueJob: vi.fn(),
  cancelJob: vi.fn(),
  requestWake: vi.fn(),
  approveDraft: vi.fn(),
}));

vi.mock("@/lib/db/client", () => ({ db: { execute: mocks.execute } }));
vi.mock("@/lib/drafts/store", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/drafts/store")>()),
  getDraft: mocks.getDraft,
}));
vi.mock("@/lib/social/accounts", () => ({ getSocialAccount: mocks.getSocialAccount }));
vi.mock("@/lib/jobs/store", () => ({ enqueueJob: mocks.enqueueJob, cancelJob: mocks.cancelJob }));
vi.mock("@/lib/jobs/qstash", () => ({ requestWake: mocks.requestWake }));
vi.mock("@/lib/review", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/review")>()),
  approveDraft: mocks.approveDraft,
}));

const {
  approveAndSchedule,
  cancelPublish,
  recoverStuckPublishing,
  rescheduleDraft,
  retryDraft,
  schedulePublish,
  scheduleWaitingDrafts,
  unscheduleForPlatform,
} = await import("@/lib/publish/schedule");

const NOW = new Date("2026-12-11T10:00:00.000Z");

function render(query: unknown) {
  return new PgDialect().sqlToQuery(query as Parameters<PgDialect["sqlToQuery"]>[0]);
}

function draft(overrides: Partial<DraftRecord> = {}): DraftRecord {
  return {
    id: "d1",
    ideaId: "i1",
    brandId: "b1",
    platform: "x",
    status: "approved",
    revision: 2,
    hook: "h",
    text: "t",
    posts: [],
    mediaIds: [],
    imagePrompt: null,
    scheduledAt: null,
    approvedAt: null,
    approvedVia: null,
    notes: "",
    revisionRequestedAt: null,
    externalUrl: null,
    publishedAt: null,
    error: null,
    createdAt: "2026-12-11T09:00:00.000Z",
    updatedAt: "2026-12-11T09:00:00.000Z",
    ...overrides,
  };
}

function rawRow(overrides: Record<string, unknown> = {}) {
  return {
    id: "d1",
    idea_id: "i1",
    brand_id: "b1",
    platform: "x",
    status: "scheduled",
    revision: 2,
    hook: "h",
    text: "t",
    thread_parts: [],
    media_ids: [],
    image_prompt: null,
    scheduled_at: null,
    approved_at: null,
    approved_via: null,
    notes: "",
    revision_requested_at: null,
    external_url: null,
    created_at: "2026-12-11T09:00:00.000Z",
    updated_at: "2026-12-11T09:00:00.000Z",
    ...overrides,
  };
}

const ACTIVE = { id: "a1", status: "active" };

beforeEach(() => {
  vi.resetAllMocks();
  mocks.getSocialAccount.mockResolvedValue(ACTIVE);
  mocks.enqueueJob.mockResolvedValue({ id: "j1", nextRunAt: NOW });
  mocks.requestWake.mockResolvedValue(true);
  mocks.cancelJob.mockResolvedValue(true);
  mocks.execute.mockResolvedValue({ rows: [rawRow()] });
});

describe("schedulePublish", () => {
  const input = { brandId: "b1", draftId: "d1", revision: 2, now: NOW };

  it("waits for an account and writes nothing", async () => {
    mocks.getDraft.mockResolvedValue(draft());
    mocks.getSocialAccount.mockResolvedValue(null);
    expect(await schedulePublish(input)).toEqual({ kind: "waiting_for_account" });
    expect(mocks.getSocialAccount).toHaveBeenCalledWith("b1", "x");
    expect(mocks.execute).not.toHaveBeenCalled();
    expect(mocks.enqueueJob).not.toHaveBeenCalled();
  });

  it("waits when the account needs reauth", async () => {
    mocks.getDraft.mockResolvedValue(draft());
    mocks.getSocialAccount.mockResolvedValue({ id: "a1", status: "needs_reauth" });
    expect(await schedulePublish(input)).toEqual({ kind: "waiting_for_account" });
    expect(mocks.enqueueJob).not.toHaveBeenCalled();
  });

  it("schedules a time two hours ahead", async () => {
    const at = new Date(NOW.getTime() + 2 * 3_600_000).toISOString();
    mocks.getDraft.mockResolvedValue(draft({ scheduledAt: at }));
    expect(await schedulePublish(input)).toEqual({ kind: "scheduled", at, now: false });
    expect(mocks.enqueueJob).toHaveBeenCalledWith({
      brandId: "b1",
      kind: "publish_post",
      payload: { draftId: "d1", revision: 2 },
      runAt: new Date(at),
      dedupeKey: "publish:d1",
    });
    expect(mocks.requestWake).toHaveBeenCalledWith({ id: "j1", nextRunAt: NOW });
  });

  it.each([
    ["30 seconds ahead", new Date(NOW.getTime() + 30_000).toISOString()],
    ["null", null],
    ["in the past", new Date(NOW.getTime() - 3_600_000).toISOString()],
  ])("publishes now when scheduled_at is %s", async (_label, scheduledAt) => {
    mocks.getDraft.mockResolvedValue(draft({ scheduledAt }));
    expect(await schedulePublish(input)).toEqual({ kind: "scheduled", at: NOW.toISOString(), now: true });
    expect(mocks.enqueueJob).toHaveBeenCalledWith(expect.objectContaining({ runAt: NOW, dedupeKey: "publish:d1" }));
  });

  it("is not schedulable when the update returns no row", async () => {
    mocks.getDraft.mockResolvedValue(draft());
    mocks.execute.mockResolvedValue({ rows: [] });
    expect(await schedulePublish(input)).toEqual({ kind: "not_schedulable" });
    expect(mocks.enqueueJob).not.toHaveBeenCalled();
  });

  it("is not schedulable when the draft moved on", async () => {
    mocks.getDraft.mockResolvedValue(draft({ revision: 3 }));
    expect(await schedulePublish(input)).toEqual({ kind: "not_schedulable" });
    mocks.getDraft.mockResolvedValue(draft({ status: "skipped" }));
    expect(await schedulePublish(input)).toEqual({ kind: "not_schedulable" });
    expect(mocks.execute).not.toHaveBeenCalled();
  });

  it("still reports scheduled when the wake request fails", async () => {
    mocks.getDraft.mockResolvedValue(draft());
    mocks.requestWake.mockRejectedValue(new Error("qstash down"));
    expect((await schedulePublish(input)).kind).toBe("scheduled");
  });
});

describe("approveAndSchedule", () => {
  it("schedules the approved revision", async () => {
    mocks.approveDraft.mockResolvedValue({ ok: true, draft: draft() });
    mocks.getDraft.mockResolvedValue(draft());
    const result = await approveAndSchedule({
      brandId: "b1",
      draftId: "d1",
      expectedRevision: 2,
      via: "web",
      now: NOW,
    });
    expect(result.review.ok).toBe(true);
    expect(result.schedule).toEqual({ kind: "scheduled", at: NOW.toISOString(), now: true });
  });

  it("does not schedule when approve fails", async () => {
    mocks.approveDraft.mockResolvedValue({ ok: false, reason: "invalid_state", draft: draft() });
    const result = await approveAndSchedule({ brandId: "b1", draftId: "d1", expectedRevision: 2, via: "web", now: NOW });
    expect(result.schedule).toBeNull();
    expect(mocks.enqueueJob).not.toHaveBeenCalled();
  });

  it("enqueues exactly once for two concurrent approvals", async () => {
    mocks.approveDraft
      .mockResolvedValueOnce({ ok: true, draft: draft() })
      .mockResolvedValueOnce({ ok: false, reason: "invalid_state", draft: draft({ status: "scheduled" }) });
    mocks.getDraft.mockResolvedValue(draft());
    const args = { brandId: "b1", draftId: "d1", expectedRevision: 2, via: "whatsapp", now: NOW } as const;
    const [first, second] = await Promise.all([approveAndSchedule(args), approveAndSchedule(args)]);
    expect(first.schedule?.kind).toBe("scheduled");
    expect(second.review).toMatchObject({ ok: false, reason: "invalid_state" });
    expect(second.schedule).toBeNull();
    expect(mocks.enqueueJob).toHaveBeenCalledTimes(1);
  });
});

describe("retryDraft", () => {
  const input = { brandId: "b1", draftId: "d1", expectedRevision: 2, now: NOW };

  it("refuses a scheduled draft", async () => {
    mocks.getDraft.mockResolvedValue(draft({ status: "scheduled" }));
    const result = await retryDraft(input);
    expect(result.review).toMatchObject({ ok: false, reason: "invalid_state" });
    expect(result.schedule).toBeNull();
    expect(mocks.execute).not.toHaveBeenCalled();
    expect(mocks.enqueueJob).not.toHaveBeenCalled();
  });

  it("reports a missing or stale draft", async () => {
    mocks.getDraft.mockResolvedValueOnce(null);
    expect((await retryDraft(input)).review).toMatchObject({ ok: false, reason: "not_found" });
    mocks.getDraft.mockResolvedValueOnce(draft({ status: "failed", revision: 5 }));
    expect((await retryDraft(input)).review).toMatchObject({ ok: false, reason: "stale" });
  });

  it("publishes a failed draft now even when scheduled_at is past", async () => {
    const past = new Date(NOW.getTime() - 3_600_000).toISOString();
    mocks.getDraft.mockResolvedValue(draft({ status: "failed", scheduledAt: past }));
    const result = await retryDraft(input);
    expect(result.review.ok).toBe(true);
    expect(result.schedule).toEqual({ kind: "scheduled", at: NOW.toISOString(), now: true });
  });
});

describe("rescheduleDraft", () => {
  it("rejects a time it cannot read", async () => {
    expect(await rescheduleDraft({ brandId: "b1", draftId: "d1", scheduledAt: "not a time", now: NOW })).toEqual({
      ok: false,
      message: "I couldn't read that time.",
    });
    expect(mocks.execute).not.toHaveBeenCalled();
  });

  it("updates the time and schedules again", async () => {
    const at = new Date(NOW.getTime() + 3 * 3_600_000).toISOString();
    mocks.execute.mockResolvedValueOnce({ rows: [rawRow({ scheduled_at: at })] });
    mocks.getDraft.mockResolvedValue(draft({ status: "scheduled", scheduledAt: at }));
    mocks.execute.mockResolvedValueOnce({ rows: [rawRow({ scheduled_at: at })] });
    const result = await rescheduleDraft({ brandId: "b1", draftId: "d1", scheduledAt: at, now: NOW });
    expect(result).toEqual({ ok: true, schedule: { kind: "scheduled", at, now: false } });
  });

  // An explicit Reschedule of an approved draft re-approves it now, so the
  // waiting cutoffs can't strand it; scheduled and failed drafts keep theirs.
  const REAPPROVE = `"approved_at" = case when "status" = 'approved' then now() else "approved_at" end`;

  it("sets approved_at to now when the draft it updates is approved", async () => {
    const at = new Date(NOW.getTime() + 3 * 3_600_000).toISOString();
    mocks.execute.mockResolvedValueOnce({ rows: [rawRow({ status: "approved", scheduled_at: at })] });
    mocks.getDraft.mockResolvedValue(draft({ status: "approved", scheduledAt: at }));
    await rescheduleDraft({ brandId: "b1", draftId: "d1", scheduledAt: at, now: NOW });
    const query = render(mocks.execute.mock.calls[0]?.[0]);
    expect(query.sql).toContain(REAPPROVE);
    expect(query.sql).toContain(`"status" in ('approved', 'scheduled', 'failed')`);
  });

  it("leaves approved_at as it is on a scheduled draft", async () => {
    const at = new Date(NOW.getTime() + 3 * 3_600_000).toISOString();
    mocks.execute.mockResolvedValueOnce({ rows: [rawRow({ scheduled_at: at })] });
    mocks.getDraft.mockResolvedValue(draft({ status: "scheduled", scheduledAt: at }));
    await rescheduleDraft({ brandId: "b1", draftId: "d1", scheduledAt: at, now: NOW });
    const query = render(mocks.execute.mock.calls[0]?.[0]);
    // The only write to approved_at is the case on 'approved'; any other
    // status keeps its value.
    expect(query.sql.match(/"approved_at" =/g)).toHaveLength(1);
    expect(query.sql).toContain(REAPPROVE);
    expect(query.sql).not.toMatch(/set "status"/);
  });

  it("says the draft changed when no row matches", async () => {
    mocks.execute.mockResolvedValueOnce({ rows: [] });
    const at = new Date(NOW.getTime() + 3 * 3_600_000).toISOString();
    expect(await rescheduleDraft({ brandId: "b1", draftId: "d1", scheduledAt: at, now: NOW })).toEqual({
      ok: false,
      message: "That draft changed. Showing the latest.",
    });
  });
});

describe("scheduleWaitingDrafts", () => {
  it("schedules every waiting approved draft and counts them", async () => {
    mocks.execute.mockResolvedValueOnce({
      rows: [
        { id: "d1", brand_id: "b1", revision: 2 },
        { id: "d2", brand_id: "b1", revision: 2 },
      ],
    });
    mocks.getDraft.mockImplementation(async (_brand: string, id: string) => draft({ id }));
    mocks.execute.mockResolvedValue({ rows: [rawRow()] });
    expect(await scheduleWaitingDrafts({ brandId: "b1", platform: "x", now: NOW })).toBe(2);
    expect(mocks.enqueueJob).toHaveBeenCalledTimes(2);
  });

  it("counts only drafts that were scheduled", async () => {
    mocks.execute.mockResolvedValueOnce({ rows: [{ id: "d1", brand_id: "b1", revision: 2 }] });
    mocks.getDraft.mockResolvedValue(draft());
    mocks.getSocialAccount.mockResolvedValue(null);
    expect(await scheduleWaitingDrafts({ now: NOW })).toBe(0);
  });

  // C1: connecting an account must not post the stage 2 and 3 backlog. The
  // select leaves out drafts approved over 7 days ago, and drafts approved over
  // a day ago that are over a day past their time; they stay approved for an
  // explicit Reschedule or Skip. A draft approved in the last day is taken
  // whatever its time, so approving while disconnected is never lost.
  const ago = (ms: number) => new Date(NOW.getTime() - ms).toISOString();
  const HOUR = 3_600_000;
  const DAY = 24 * HOUR;

  // A fake select that applies the query's own cutoffs, read from its params.
  function installWaiting(drafts: DraftRecord[]) {
    mocks.getDraft.mockImplementation(async (_brand: string, id: string) => drafts.find((d) => d.id === id) ?? null);
    mocks.execute.mockImplementation(async (query: unknown) => {
      const q = render(query);
      if (!q.sql.trimStart().startsWith("select")) return { rows: [rawRow()] };
      const cutoff = (pattern: RegExp) => {
        const index = pattern.exec(q.sql)?.[1];
        if (!index) throw new Error(`missing guard ${pattern}`);
        return Date.parse(String(q.params[Number(index) - 1]));
      };
      const approvedAfter = cutoff(/d\."approved_at" >= \$(\d+)::timestamptz and \(/);
      const freshAfter = cutoff(/\(d\."approved_at" >= \$(\d+)::timestamptz or /);
      const timeAfter = cutoff(/or coalesce\(d\."scheduled_at", d\."approved_at"\) >= \$(\d+)::timestamptz\)/);
      const rows = drafts
        .filter((d) => d.approvedAt !== null && Date.parse(d.approvedAt) >= approvedAfter)
        .filter(
          (d) =>
            Date.parse(d.approvedAt ?? "") >= freshAfter ||
            Date.parse(d.scheduledAt ?? d.approvedAt ?? "") >= timeAfter,
        )
        .map((d) => ({ id: d.id, brand_id: d.brandId, revision: d.revision }));
      return { rows };
    });
  }

  it("selects with a 7 day approval cutoff, and a 24 hour lateness cutoff unless approved in the last day", async () => {
    mocks.execute.mockResolvedValueOnce({ rows: [] });
    await scheduleWaitingDrafts({ brandId: "b1", platform: "x", now: NOW });
    const query = render(mocks.execute.mock.calls[0]?.[0]);
    expect(query.sql).toContain(`d."status" = 'approved'`);
    const condition =
      /d\."approved_at" >= \$(\d+)::timestamptz and \(d\."approved_at" >= \$(\d+)::timestamptz or coalesce\(d\."scheduled_at", d\."approved_at"\) >= \$(\d+)::timestamptz\)/.exec(
        query.sql,
      );
    expect(condition).not.toBeNull();
    const param = (index: string | undefined) => query.params[Number(index) - 1];
    expect(param(condition?.[1])).toBe(ago(7 * DAY));
    expect(param(condition?.[2])).toBe(ago(DAY));
    expect(param(condition?.[3])).toBe(ago(DAY));
  });

  it("does not schedule a draft approved 8 days ago", async () => {
    installWaiting([draft({ id: "old", approvedAt: ago(8 * DAY), scheduledAt: null })]);
    expect(await scheduleWaitingDrafts({ now: NOW })).toBe(0);
    expect(mocks.getDraft).not.toHaveBeenCalled();
    expect(mocks.enqueueJob).not.toHaveBeenCalled();
  });

  it("schedules now a draft approved an hour ago whose time passed 2 hours ago", async () => {
    installWaiting([draft({ id: "d1", approvedAt: ago(HOUR), scheduledAt: ago(2 * HOUR) })]);
    expect(await scheduleWaitingDrafts({ now: NOW })).toBe(1);
    expect(mocks.enqueueJob).toHaveBeenCalledWith(expect.objectContaining({ runAt: NOW, dedupeKey: "publish:d1" }));
  });

  it("skips a draft approved 3 days ago whose time passed 2 days ago, and schedules the fresh one beside it", async () => {
    installWaiting([
      draft({ id: "late", approvedAt: ago(3 * DAY), scheduledAt: ago(2 * DAY) }),
      draft({ id: "d1", approvedAt: ago(HOUR), scheduledAt: null }),
    ]);
    expect(await scheduleWaitingDrafts({ now: NOW })).toBe(1);
    expect(mocks.getDraft).not.toHaveBeenCalledWith("b1", "late");
    expect(mocks.enqueueJob).toHaveBeenCalledTimes(1);
    expect(mocks.enqueueJob).toHaveBeenCalledWith(expect.objectContaining({ runAt: NOW, dedupeKey: "publish:d1" }));
  });

  it("schedules now a draft approved 5 minutes ago whose time passed 3 days ago", async () => {
    installWaiting([draft({ id: "d1", approvedAt: ago(5 * 60_000), scheduledAt: ago(3 * DAY) })]);
    expect(await scheduleWaitingDrafts({ now: NOW })).toBe(1);
    expect(mocks.enqueueJob).toHaveBeenCalledWith(expect.objectContaining({ runAt: NOW, dedupeKey: "publish:d1" }));
  });

  it("does not schedule a draft approved 30 days ago whose time passed 3 days ago", async () => {
    installWaiting([draft({ id: "d1", approvedAt: ago(30 * DAY), scheduledAt: ago(3 * DAY) })]);
    expect(await scheduleWaitingDrafts({ now: NOW })).toBe(0);
    expect(mocks.getDraft).not.toHaveBeenCalled();
    expect(mocks.enqueueJob).not.toHaveBeenCalled();
  });
});

describe("unscheduleForPlatform and cancelPublish", () => {
  it("moves scheduled drafts back to approved and cancels their jobs", async () => {
    mocks.execute.mockResolvedValueOnce({ rows: [{ id: "d1" }, { id: "d2" }] });
    expect(await unscheduleForPlatform({ brandId: "b1", platform: "x" })).toBe(2);
    expect(mocks.cancelJob).toHaveBeenCalledWith("publish:d1");
    expect(mocks.cancelJob).toHaveBeenCalledWith("publish:d2");
  });

  // A disconnect re-approves its posts now, so the 7 day cutoff can't strand
  // them on reconnect.
  it("sets approved_at to now on the drafts it moves back to approved", async () => {
    mocks.execute.mockResolvedValueOnce({ rows: [] });
    await unscheduleForPlatform({ brandId: "b1", platform: "x" });
    const query = render(mocks.execute.mock.calls[0]?.[0]);
    expect(query.sql).toContain(`set "status" = 'approved', "approved_at" = now()`);
    expect(query.sql).toContain(`"status" = 'scheduled'`);
  });

  it("cancels the publish job by key", async () => {
    await cancelPublish("d9");
    expect(mocks.cancelJob).toHaveBeenCalledWith("publish:d9");
  });
});

describe("recoverStuckPublishing", () => {
  it("moves drafts stuck in publishing back to scheduled and re-enqueues their jobs at now", async () => {
    mocks.execute
      .mockResolvedValueOnce({
        rows: [
          { id: "d1", brand_id: "b1", revision: 2 },
          { id: "d2", brand_id: "b2", revision: "5" },
        ],
      })
      .mockResolvedValueOnce({ rows: [] });
    mocks.enqueueJob.mockRejectedValueOnce(new Error("db blip"));

    await recoverStuckPublishing(NOW);

    const stuck = render(mocks.execute.mock.calls[0]?.[0]);
    expect(stuck.sql).toContain(`set "status" = 'scheduled'`);
    expect(stuck.sql).toContain(`where "status" = 'publishing' and "updated_at" < $1::timestamptz`);
    expect(stuck.params).toEqual([new Date(NOW.getTime() - 600_000).toISOString()]);
    expect(mocks.enqueueJob).toHaveBeenCalledTimes(2);
    expect(mocks.enqueueJob).toHaveBeenLastCalledWith({
      brandId: "b2",
      kind: "publish_post",
      payload: { draftId: "d2", revision: 5 },
      runAt: NOW,
      dedupeKey: "publish:d2",
    });
  });

  it("schedules past-due scheduled drafts whose job isn't pending or running, one failure not stopping the rest (R6)", async () => {
    mocks.execute
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({
        rows: [
          { id: "d1", brand_id: "b1", revision: 2 },
          { id: "d2", brand_id: "b1", revision: 2 },
        ],
      });
    mocks.getDraft.mockImplementation(async (_brand: string, id: string) => {
      if (id === "d1") throw new Error("db blip");
      return draft({ id, status: "scheduled" });
    });

    await recoverStuckPublishing(NOW);

    const orphaned = render(mocks.execute.mock.calls[1]?.[0]);
    expect(orphaned.sql).toContain(`d."status" = 'scheduled'`);
    expect(orphaned.sql).toContain(`d."scheduled_at" <= $1::timestamptz`);
    expect(orphaned.sql).toContain(`j."dedupe_key" = 'publish:' || d."id"`);
    expect(orphaned.sql).toContain(`j."status" in ('pending', 'running')`);
    expect(orphaned.params[0]).toBe(NOW.toISOString());
    expect(mocks.getDraft).toHaveBeenCalledWith("b1", "d2");
    expect(mocks.enqueueJob).toHaveBeenCalledTimes(1);
    expect(mocks.enqueueJob).toHaveBeenCalledWith(expect.objectContaining({ dedupeKey: "publish:d2", runAt: NOW }));
  });

  it("runs as a heartbeat step", async () => {
    const { HEARTBEAT_STEPS } = await import("@/lib/jobs/heartbeat");
    expect(HEARTBEAT_STEPS).toContain(recoverStuckPublishing);
  });
});
