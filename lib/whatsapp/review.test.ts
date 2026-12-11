import { beforeEach, describe, expect, it, vi } from "vitest";
import type { DraftRecord } from "@/lib/drafts/records";

const mocks = vi.hoisted(() => ({
  approveAndSchedule: vi.fn(),
  cancelPublish: vi.fn(),
  retryDraft: vi.fn(),
  getNotification: vi.fn(),
  getBrandSettings: vi.fn(),
  skipDraft: vi.fn(),
  getDraft: vi.fn(),
  listDraftsForIdea: vi.fn(),
  sendWhatsApp: vi.fn(),
  sendReviewCards: vi.fn(),
  touchWindow: vi.fn(),
  resolveChannelAuth: vi.fn(),
  redis: {
    set: vi.fn(),
    getdel: vi.fn(),
    del: vi.fn(),
  },
  hasRedis: true,
}));

vi.mock("@/lib/review", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/review")>()),
  skipDraft: mocks.skipDraft,
}));
vi.mock("@/lib/publish/schedule", () => ({
  approveAndSchedule: mocks.approveAndSchedule,
  cancelPublish: mocks.cancelPublish,
  retryDraft: mocks.retryDraft,
}));
vi.mock("@/lib/notify/store", () => ({ getNotification: mocks.getNotification }));
vi.mock("@/lib/db/brands", () => ({ getBrandSettings: mocks.getBrandSettings }));
vi.mock("@/lib/drafts/store", () => ({ getDraft: mocks.getDraft, listDraftsForIdea: mocks.listDraftsForIdea }));
vi.mock("@/lib/whatsapp/cloud-api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/whatsapp/cloud-api")>()),
  sendWhatsApp: mocks.sendWhatsApp,
}));
vi.mock("@/lib/whatsapp/deliver", () => ({ sendReviewCards: mocks.sendReviewCards }));
vi.mock("@/lib/whatsapp/window", () => ({ touchWindow: mocks.touchWindow }));
vi.mock("@/lib/channel-auth", () => ({ resolveChannelAuth: mocks.resolveChannelAuth }));
vi.mock("@/lib/redis", () => ({ getRedis: () => (mocks.hasRedis ? mocks.redis : null) }));

const { COPY } = await import("@/lib/whatsapp/copy");
const { failureFor } = await import("@/lib/review");
const { claimTap, handleHarpyAction, handleIncomingAction, reviewFailureReply, setPendingEdit, takePendingEdit } =
  await import("@/lib/whatsapp/review");

function draft(id: string, status: DraftRecord["status"], revision: number): DraftRecord {
  return {
    id,
    ideaId: "i1",
    brandId: "b1",
    platform: "linkedin",
    status,
    revision,
    hook: "hook",
    text: `text of ${id}`,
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
    createdAt: "2026-10-25T09:00:00.000Z",
    updatedAt: "2026-10-25T09:00:00.000Z",
  };
}

const base = { tapId: "wamid.tap1", waId: "4915", brandId: "b1" } as const;

// A failed approve or skip built the way lib/review.ts builds it: the guarded
// update matched no row, so the real failureFor reads the reason off the
// current draft.
function failedTap(current: DraftRecord | null, revision: number, action: "approve" | "skip") {
  return { ok: false, reason: failureFor(current, revision, action, "pending_review"), draft: current };
}

function sentTexts(): string[] {
  return mocks.sendWhatsApp.mock.calls.map(([message]) => message.text?.body);
}

beforeEach(() => {
  vi.resetAllMocks();
  mocks.hasRedis = true;
  mocks.getBrandSettings.mockResolvedValue({ timezone: "UTC", name: "b" });
  mocks.redis.set.mockResolvedValue("OK");
  mocks.sendWhatsApp.mockResolvedValue({ ok: true, wamid: "wamid.out" });
  mocks.sendReviewCards.mockResolvedValue({ sent: 1, windowClosed: false, error: null, lastWamid: null });
});

describe("claimTap", () => {
  it("sets the key with nx and a day of ttl", async () => {
    expect(await claimTap("t1")).toBe(true);
    expect(mocks.redis.set).toHaveBeenCalledWith("wa:tap:t1", "1", { nx: true, ex: 86_400 });
  });

  it("returns false for a repeat tap", async () => {
    mocks.redis.set.mockResolvedValue(null);
    expect(await claimTap("t1")).toBe(false);
  });

  it("processes taps when redis is missing", async () => {
    mocks.hasRedis = false;
    expect(await claimTap("t1")).toBe(true);
  });
});

describe("pending edit marker", () => {
  it("stores the marker with a 30 minute ttl", async () => {
    const edit = { draftId: "d1", revision: 2, platform: "linkedin" } as const;
    await setPendingEdit("4915", edit);
    expect(mocks.redis.set).toHaveBeenCalledWith("wa:edit:4915", JSON.stringify(edit), { ex: 1_800 });
  });

  it("returns the stored edit once, then null", async () => {
    const edit = { draftId: "d1", revision: 2, platform: "linkedin" };
    mocks.redis.getdel.mockResolvedValueOnce(JSON.stringify(edit)).mockResolvedValueOnce(null);
    expect(await takePendingEdit("4915")).toEqual(edit);
    expect(await takePendingEdit("4915")).toBeNull();
  });

  it("accepts an already parsed value", async () => {
    const edit = { draftId: "d1", revision: 2, platform: "linkedin" };
    mocks.redis.getdel.mockResolvedValueOnce(edit);
    expect(await takePendingEdit("4915")).toEqual(edit);
  });

  it("gives null for malformed json", async () => {
    mocks.redis.getdel.mockResolvedValueOnce("{nope");
    expect(await takePendingEdit("4915")).toBeNull();
  });

  it("gives null without redis", async () => {
    mocks.hasRedis = false;
    expect(await takePendingEdit("4915")).toBeNull();
  });
});

describe("publishing taps", () => {
  it("retry calls retryDraft and replies with the schedule message", async () => {
    mocks.retryDraft.mockResolvedValue({
      review: { ok: true, draft: draft("d1", "failed", 3) },
      schedule: { kind: "scheduled", at: "2026-12-11T10:00:00.000Z", now: true },
    });
    await handleHarpyAction({ ...base, action: { verb: "retry", draftId: "d1", revision: 3 } });

    expect(mocks.retryDraft).toHaveBeenCalledWith(
      expect.objectContaining({ brandId: "b1", draftId: "d1", expectedRevision: 3 }),
    );
    expect(sentTexts()).toEqual(["Publishing the LinkedIn post now. I'll send the link when it's live."]);
  });

  it("retry on a draft that moved on replies with the review failure", async () => {
    mocks.retryDraft.mockResolvedValue({
      review: { ok: false, reason: "invalid_state", draft: draft("d1", "published", 3) },
      schedule: null,
    });
    await handleHarpyAction({ ...base, action: { verb: "retry", draftId: "d1", revision: 3 } });
    expect(sentTexts()).toHaveLength(1);
  });

  it("open and channels reply with links", async () => {
    await handleHarpyAction({ ...base, tapId: "t1", action: { verb: "open", draftId: "d1" } });
    await handleHarpyAction({ ...base, tapId: "t2", action: { verb: "channels" } });
    expect(sentTexts()).toEqual([
      expect.stringMatching(/^Open it in harpy: .+\/calendar$/),
      expect.stringMatching(/^Open Channels: .+\/channels$/),
    ]);
  });

  it("posted replies with the links stored on the notification", async () => {
    mocks.getNotification.mockResolvedValue({
      brandId: "b1",
      payload: {
        kind: "post_published",
        drafts: [
          { id: "d1", platform: "x", url: "https://x.com/1" },
          { id: "d2", platform: "threads", url: null },
        ],
      },
    });
    await handleHarpyAction({ ...base, action: { verb: "posted", notificationId: "n1" } });
    expect(sentTexts()).toEqual(["Posted:\nX: https://x.com/1\nThreads: live"]);
  });

  it("posted ignores a notification from another brand", async () => {
    mocks.getNotification.mockResolvedValue({
      brandId: "other",
      payload: { kind: "post_published", drafts: [{ id: "d1", platform: "x", url: null }] },
    });
    await handleHarpyAction({ ...base, action: { verb: "posted", notificationId: "n1" } });
    expect(mocks.sendWhatsApp).not.toHaveBeenCalled();
  });

  it("releases the tap claim and rethrows when the work throws", async () => {
    mocks.retryDraft.mockRejectedValue(new Error("db down"));
    await expect(
      handleHarpyAction({ ...base, tapId: "t9", action: { verb: "retry", draftId: "d1", revision: 3 } }),
    ).rejects.toThrow("db down");
    expect(mocks.redis.del).toHaveBeenCalledWith("wa:tap:t9");
  });

  it("logs only the code when a reply fails", async () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    mocks.sendWhatsApp.mockResolvedValue({ ok: false, code: 131000, windowClosed: false, message: "secret body" });
    await handleHarpyAction({ ...base, action: { verb: "channels" } });
    expect(spy).toHaveBeenCalledWith("whatsapp reply failed", 131000);
    spy.mockRestore();
  });
});

describe("handleHarpyAction", () => {
  it("does nothing for a repeated tap", async () => {
    mocks.redis.set.mockResolvedValue(null);
    await handleHarpyAction({ ...base, action: { verb: "approve", draftId: "d1", revision: 2 } });
    expect(mocks.approveAndSchedule).not.toHaveBeenCalled();
    expect(mocks.sendWhatsApp).not.toHaveBeenCalled();
    expect(mocks.touchWindow).not.toHaveBeenCalled();
  });

  it("approves and confirms", async () => {
    mocks.approveAndSchedule.mockResolvedValue({
      review: { ok: true, draft: draft("d1", "approved", 2) },
      schedule: { kind: "scheduled", at: "2026-12-11T10:00:00.000Z", now: true },
    });
    await handleHarpyAction({ ...base, action: { verb: "approve", draftId: "d1", revision: 2 } });
    expect(mocks.touchWindow).toHaveBeenCalledWith("4915");
    expect(mocks.approveAndSchedule).toHaveBeenCalledWith({
      brandId: "b1",
      draftId: "d1",
      expectedRevision: 2,
      via: "whatsapp",
      expectedStatus: "pending_review",
      now: expect.any(Date),
    });
    expect(sentTexts()).toEqual(["Publishing the LinkedIn post now. I'll send the link when it's live."]);
  });

  it("sends the stale message and the latest card when approve is stale", async () => {
    const current = draft("d1", "pending_review", 3);
    mocks.approveAndSchedule.mockResolvedValue({ review: { ok: false, reason: "stale", draft: current }, schedule: null });
    await handleHarpyAction({ ...base, action: { verb: "approve", draftId: "d1", revision: 2 } });
    expect(sentTexts()).toEqual(["That draft changed. Showing the latest."]);
    expect(mocks.sendReviewCards).toHaveBeenCalledWith({
      brandId: "b1",
      waId: "4915",
      drafts: [current],
      notificationId: null,
    });
  });

  it("sends nothing for a second approve of the same card", async () => {
    mocks.approveAndSchedule.mockResolvedValue({ review: failedTap(draft("d1", "approved", 2), 2, "approve"), schedule: null });
    await handleHarpyAction({ ...base, action: { verb: "approve", draftId: "d1", revision: 2 } });
    expect(mocks.sendWhatsApp).not.toHaveBeenCalled();
    expect(mocks.sendReviewCards).not.toHaveBeenCalled();
  });

  it("sends nothing for a second skip of the same card", async () => {
    mocks.skipDraft.mockResolvedValue(failedTap(draft("d1", "skipped", 2), 2, "skip"));
    await handleHarpyAction({ ...base, action: { verb: "skip", draftId: "d1", revision: 2 } });
    expect(mocks.skipDraft).toHaveBeenCalledWith({
      brandId: "b1",
      draftId: "d1",
      expectedRevision: 2,
      expectedStatus: "pending_review",
    });
    expect(mocks.sendWhatsApp).not.toHaveBeenCalled();
    expect(mocks.sendReviewCards).not.toHaveBeenCalled();
  });

  it("says the draft is already approved when skip hits an approved draft", async () => {
    mocks.skipDraft.mockResolvedValue(failedTap(draft("d1", "approved", 2), 2, "skip"));
    await handleHarpyAction({ ...base, action: { verb: "skip", draftId: "d1", revision: 2 } });
    expect(sentTexts()).toEqual([COPY.alreadyApproved]);
    expect(COPY.alreadyApproved).toBe("That draft is already approved.");
    expect(mocks.sendReviewCards).not.toHaveBeenCalled();
  });

  it("says the draft was skipped when approve hits a skipped draft", async () => {
    mocks.approveAndSchedule.mockResolvedValue({ review: failedTap(draft("d1", "skipped", 2), 2, "approve"), schedule: null });
    await handleHarpyAction({ ...base, action: { verb: "approve", draftId: "d1", revision: 2 } });
    expect(sentTexts()).toEqual([COPY.alreadySkipped]);
    expect(COPY.alreadySkipped).toBe("That draft was skipped. You can restore it in Studio.");
    expect(mocks.sendReviewCards).not.toHaveBeenCalled();
  });

  it("says the draft is approved when approve hits a newer approved revision", async () => {
    mocks.approveAndSchedule.mockResolvedValue({ review: failedTap(draft("d1", "approved", 3), 2, "approve"), schedule: null });
    await handleHarpyAction({ ...base, action: { verb: "approve", draftId: "d1", revision: 2 } });
    expect(sentTexts()).toEqual([COPY.alreadyApproved]);
    expect(mocks.sendReviewCards).not.toHaveBeenCalled();
  });

  it("keeps the stale message and the latest card for a new revision of a pending draft", async () => {
    const current = draft("d1", "pending_review", 3);
    mocks.skipDraft.mockResolvedValue(failedTap(current, 2, "skip"));
    await handleHarpyAction({ ...base, action: { verb: "skip", draftId: "d1", revision: 2 } });
    expect(sentTexts()).toEqual(["That draft changed. Showing the latest."]);
    expect(mocks.sendReviewCards).toHaveBeenCalledWith({
      brandId: "b1",
      waId: "4915",
      drafts: [current],
      notificationId: null,
    });
  });

  it("uses the general line for a draft in any other state", async () => {
    mocks.approveAndSchedule.mockResolvedValue({ review: failedTap(draft("d1", "scheduled", 2), 2, "approve"), schedule: null });
    await handleHarpyAction({ ...base, action: { verb: "approve", draftId: "d1", revision: 2 } });
    expect(sentTexts()).toEqual(["That draft can't do that right now."]);
    expect(mocks.sendReviewCards).not.toHaveBeenCalled();
  });

  it("confirms a skip", async () => {
    mocks.skipDraft.mockResolvedValue({ ok: true, draft: draft("d1", "skipped", 2) });
    await handleHarpyAction({ ...base, action: { verb: "skip", draftId: "d1", revision: 2 } });
    expect(sentTexts()).toEqual([COPY.skipped("LinkedIn")]);
    expect(mocks.cancelPublish).toHaveBeenCalledWith("d1");
  });

  it("cancels the publish job when a scheduled draft is skipped", async () => {
    mocks.skipDraft.mockResolvedValue({ ok: true, draft: draft("d1", "skipped", 2) });
    await handleHarpyAction({ ...base, action: { verb: "skip", draftId: "d1", revision: 2 } });
    expect(mocks.cancelPublish).toHaveBeenCalledWith("d1");
  });

  it("does not cancel anything when the skip fails", async () => {
    mocks.skipDraft.mockResolvedValue(failedTap(draft("d1", "approved", 2), 2, "skip"));
    await handleHarpyAction({ ...base, action: { verb: "skip", draftId: "d1", revision: 2 } });
    expect(mocks.cancelPublish).not.toHaveBeenCalled();
  });

  it("tells the owner to connect the account when none is active", async () => {
    mocks.approveAndSchedule.mockResolvedValue({
      review: { ok: true, draft: draft("d1", "approved", 2) },
      schedule: { kind: "waiting_for_account" },
    });
    await handleHarpyAction({ ...base, action: { verb: "approve", draftId: "d1", revision: 2 } });
    expect(sentTexts()).toEqual(["Approved. Connect LinkedIn on the Channels page and I'll schedule it."]);
  });

  it("says the draft is gone when it is missing", async () => {
    mocks.skipDraft.mockResolvedValue({ ok: false, reason: "not_found", draft: null });
    await handleHarpyAction({ ...base, action: { verb: "skip", draftId: "d1", revision: 2 } });
    expect(sentTexts()).toEqual(["That draft is gone."]);
    expect(mocks.sendReviewCards).not.toHaveBeenCalled();
  });

  it("sets the marker and prompts on a current edit tap", async () => {
    mocks.getDraft.mockResolvedValue(draft("d1", "pending_review", 2));
    await handleHarpyAction({ ...base, action: { verb: "edit", draftId: "d1", revision: 2 } });
    expect(mocks.redis.set).toHaveBeenCalledWith(
      "wa:edit:4915",
      JSON.stringify({ draftId: "d1", revision: 2, platform: "linkedin" }),
      { ex: 1_800 },
    );
    expect(sentTexts()).toEqual([COPY.editPrompt("LinkedIn")]);
  });

  it("sets no marker on an old revision and shows the latest card", async () => {
    const current = draft("d1", "pending_review", 3);
    mocks.getDraft.mockResolvedValue(current);
    await handleHarpyAction({ ...base, action: { verb: "edit", draftId: "d1", revision: 2 } });
    expect(mocks.redis.set).not.toHaveBeenCalledWith("wa:edit:4915", expect.anything(), expect.anything());
    expect(sentTexts()).toEqual(["That draft changed. Showing the latest."]);
    expect(mocks.sendReviewCards).toHaveBeenCalledWith(expect.objectContaining({ drafts: [current] }));
  });

  it("says a skipped draft was skipped on an edit tap", async () => {
    mocks.getDraft.mockResolvedValue(draft("d1", "skipped", 2));
    await handleHarpyAction({ ...base, action: { verb: "edit", draftId: "d1", revision: 2 } });
    expect(sentTexts()).toEqual([COPY.alreadySkipped]);
    expect(mocks.redis.set).not.toHaveBeenCalledWith("wa:edit:4915", expect.anything(), expect.anything());
    expect(mocks.sendReviewCards).not.toHaveBeenCalled();
  });

  it("says the draft is gone when an edit target is missing", async () => {
    mocks.getDraft.mockResolvedValue(null);
    await handleHarpyAction({ ...base, action: { verb: "edit", draftId: "d1", revision: 2 } });
    expect(sentTexts()).toEqual(["That draft is gone."]);
  });

  it("sends cards for every pending draft on review", async () => {
    const drafts = [draft("d1", "pending_review", 1), draft("d2", "pending_review", 1)];
    mocks.listDraftsForIdea.mockResolvedValue([...drafts, draft("d3", "approved", 1)]);
    await handleHarpyAction({ ...base, action: { verb: "review", ideaId: "i1" } });
    expect(mocks.listDraftsForIdea).toHaveBeenCalledWith("b1", "i1");
    expect(mocks.sendReviewCards).toHaveBeenCalledWith({
      brandId: "b1",
      waId: "4915",
      drafts,
      notificationId: null,
    });
  });

  it("says nothing is waiting when no draft is pending", async () => {
    mocks.listDraftsForIdea.mockResolvedValue([draft("d3", "approved", 1)]);
    await handleHarpyAction({ ...base, action: { verb: "review", ideaId: "i1" } });
    expect(sentTexts()).toEqual([COPY.nothingToReview]);
    expect(mocks.sendReviewCards).not.toHaveBeenCalled();
  });
});

describe("reviewFailureReply", () => {
  it("is silent only for a repeat of a tap that already worked", () => {
    const approved = draft("d1", "approved", 2);
    expect(reviewFailureReply({ reason: "stale", current: approved, revision: 2, tapTarget: "approved" })).toEqual({
      kind: "silent",
    });
    expect(reviewFailureReply({ reason: "stale", current: approved, revision: 2 })).toEqual({
      kind: "reply",
      text: COPY.alreadyApproved,
      card: null,
    });
  });

  it("says a missing draft is gone", () => {
    expect(reviewFailureReply({ reason: "not_found", current: null, revision: 2, tapTarget: "skipped" })).toEqual({
      kind: "reply",
      text: "That draft is gone.",
      card: null,
    });
  });

  it.each(["failed", "scheduled", "pending_review"] as const)(
    "says part of the thread is live, with no card, for a partly posted %s draft (I1)",
    (status) => {
      expect(reviewFailureReply({ reason: "partly_posted", current: draft("d1", status, 2), revision: 2 })).toEqual({
        kind: "reply",
        text: "Part of this thread is already live. Tap Retry to finish it, or Skip it.",
        card: null,
      });
    },
  );

  it("attaches the card only for a pending draft", () => {
    const pending = draft("d1", "pending_review", 3);
    expect(reviewFailureReply({ reason: "stale", current: pending, revision: 2, tapTarget: "approved" })).toEqual({
      kind: "reply",
      text: "That draft changed. Showing the latest.",
      card: pending,
    });
  });
});

describe("handleIncomingAction", () => {
  it("ignores ids that are not harpy actions", async () => {
    await handleIncomingAction({ actionId: "other:thing", tapId: "t", waId: "4915", phone: null });
    expect(mocks.resolveChannelAuth).not.toHaveBeenCalled();
    expect(mocks.redis.set).not.toHaveBeenCalled();
  });

  it("ignores strangers", async () => {
    mocks.resolveChannelAuth.mockResolvedValue(null);
    await handleIncomingAction({ actionId: "harpy:review:i1", tapId: "t", waId: "4915", phone: "+4915" });
    expect(mocks.resolveChannelAuth).toHaveBeenCalledWith({
      channel: "whatsapp",
      externalId: "4915",
      phone: "+4915",
      extraAttributes: { waId: "4915" },
    });
    expect(mocks.redis.set).not.toHaveBeenCalled();
    expect(mocks.sendWhatsApp).not.toHaveBeenCalled();
  });

  it("handles a linked sender's tap with the principal's brand", async () => {
    mocks.resolveChannelAuth.mockResolvedValue({ attributes: { brandId: "b9" } });
    mocks.listDraftsForIdea.mockResolvedValue([]);
    await handleIncomingAction({ actionId: "harpy:review:i1", tapId: "t", waId: "4915", phone: null });
    expect(mocks.listDraftsForIdea).toHaveBeenCalledWith("b9", "i1");
  });
});
