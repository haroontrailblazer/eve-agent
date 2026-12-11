import { PgDialect } from "drizzle-orm/pg-core";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { JobRecord } from "@/lib/jobs/types";
import type { NotificationRecord } from "@/lib/notify/types";

const mocks = vi.hoisted(() => ({
  execute: vi.fn(),
  insertNotification: vi.fn(),
  markNotificationSent: vi.fn(),
  markNotificationFailed: vi.fn(),
  claimFailedNotification: vi.fn(),
  findRetryableNotification: vi.fn(),
  findWhatsAppRecipient: vi.fn(),
  getSocialAccountById: vi.fn(),
  getWhatsAppConfig: vi.fn(),
  isWindowOpen: vi.fn(),
  sendWhatsApp: vi.fn(),
}));

vi.mock("@/lib/db/client", () => ({ db: { execute: mocks.execute } }));
vi.mock("@/lib/notify/store", () => ({
  insertNotification: mocks.insertNotification,
  markNotificationSent: mocks.markNotificationSent,
  markNotificationFailed: mocks.markNotificationFailed,
  claimFailedNotification: mocks.claimFailedNotification,
  findRetryableNotification: mocks.findRetryableNotification,
}));
vi.mock("@/lib/db/channel-identities", () => ({ findWhatsAppRecipient: mocks.findWhatsAppRecipient }));
vi.mock("@/lib/social/accounts", () => ({ getSocialAccountById: mocks.getSocialAccountById }));
vi.mock("@/lib/whatsapp/config", () => ({ getWhatsAppConfig: mocks.getWhatsAppConfig }));
vi.mock("@/lib/whatsapp/window", () => ({ isWindowOpen: mocks.isWindowOpen }));
vi.mock("@/lib/whatsapp/cloud-api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/whatsapp/cloud-api")>()),
  sendWhatsApp: mocks.sendWhatsApp,
}));

const { notifyPublishedJob, notifyFailedJob, notifyReconnectJob } = await import("@/lib/notify/publishing");

const NOW = new Date("2026-12-11T10:00:00.000Z");

function job<K extends "notify_published" | "notify_failed" | "notify_reconnect">(kind: K, payload: unknown) {
  return { id: "j1", brandId: "b1", kind, payload, dedupeKey: "k" } as unknown as JobRecord<K>;
}

function notification(overrides: Partial<NotificationRecord> = {}): NotificationRecord {
  return {
    id: "n1",
    brandId: "b1",
    channel: "whatsapp",
    recipient: "4915",
    kind: "post_published",
    dedupeKey: "k",
    payload: { kind: "post_published", drafts: [{ id: "d1", platform: "x", url: "https://x.com/1" }] },
    status: "pending",
    delivery: null,
    providerMessageId: null,
    attempts: 0,
    lastError: null,
    createdAt: NOW.toISOString(),
    ...overrides,
  };
}

function statements() {
  return mocks.execute.mock.calls.map(([query]) => new PgDialect().sqlToQuery(query).sql);
}

let claimRows: Record<string, unknown>[];
let draftRows: Record<string, unknown>[];

beforeEach(() => {
  vi.resetAllMocks();
  claimRows = [];
  draftRows = [];
  mocks.execute.mockImplementation(async (query: Parameters<PgDialect["sqlToQuery"]>[0]) => {
    const text = new PgDialect().sqlToQuery(query).sql;
    if (text.includes('from "brand"')) return { rows: [{ owner_user_id: "u1", timezone: "Asia/Kolkata" }] };
    if (text.includes('update "draft"')) return { rows: claimRows };
    if (text.includes('from "draft"')) return { rows: draftRows };
    return { rows: [] };
  });
  mocks.getWhatsAppConfig.mockReturnValue({ phoneNumberId: "p" });
  mocks.findWhatsAppRecipient.mockResolvedValue("4915");
  mocks.isWindowOpen.mockResolvedValue(true);
  mocks.sendWhatsApp.mockResolvedValue({ ok: true, wamid: "wamid.1" });
  mocks.insertNotification.mockImplementation(async (input: { payload: NotificationRecord["payload"]; kind: NotificationRecord["kind"] }) => ({
    created: true,
    notification: notification({ kind: input.kind, payload: input.payload }),
  }));
  mocks.findRetryableNotification.mockResolvedValue(null);
  mocks.claimFailedNotification.mockResolvedValue(notification({ status: "pending" }));
});

describe("notifyPublishedJob", () => {
  beforeEach(() => {
    claimRows = [
      { id: "d1", platform: "x", external_url: "https://x.com/1" },
      { id: "d2", platform: "linkedin", external_url: null },
    ];
  });

  it("sends one text listing every claimed post while the window is open", async () => {
    expect(await notifyPublishedJob(job("notify_published", {}), NOW)).toEqual({ kind: "done" });

    expect(mocks.sendWhatsApp).toHaveBeenCalledTimes(1);
    const message = mocks.sendWhatsApp.mock.calls[0]![0];
    expect(message.type).toBe("text");
    expect(message.text.body).toBe("Posted:\nX: https://x.com/1\nLinkedIn: live");
    expect(mocks.markNotificationSent).toHaveBeenCalledWith({ id: "n1", delivery: "service", providerMessageId: "wamid.1" });
    const claim = statements().find((s) => s.includes('update "draft"'))!;
    expect(claim).toContain('"publish_notified_at" is null');
    expect(claim).toContain('"brand_id" =');
  });

  it("sends the template with the joined labels when the window is closed", async () => {
    mocks.isWindowOpen.mockResolvedValue(false);
    await notifyPublishedJob(job("notify_published", {}), NOW);

    const message = mocks.sendWhatsApp.mock.calls[0]![0];
    expect(message.template.name).toBe("harpy_post_published");
    expect(message.template.components[0].parameters).toEqual([{ type: "text", text: "X and LinkedIn" }]);
    expect(message.template.components[1].parameters).toEqual([{ type: "payload", payload: "harpy:posted:n1" }]);
    expect(mocks.markNotificationSent).toHaveBeenCalledWith({ id: "n1", delivery: "template", providerMessageId: "wamid.1" });
  });

  it("keys the notification on the sorted draft ids", async () => {
    await notifyPublishedJob(job("notify_published", {}), NOW);
    const first = mocks.insertNotification.mock.calls[0]![0];
    expect(first.dedupeKey).toMatch(/^post_published:[0-9a-f]{64}$/);

    claimRows = [...claimRows].reverse();
    await notifyPublishedJob(job("notify_published", {}), NOW);
    expect(mocks.insertNotification.mock.calls[1]![0].dedupeKey).toBe(first.dedupeKey);
  });

  it("sends nothing when no drafts are claimed and no notification is waiting", async () => {
    claimRows = [];
    expect(await notifyPublishedJob(job("notify_published", {}), NOW)).toEqual({ kind: "done" });
    expect(mocks.sendWhatsApp).not.toHaveBeenCalled();
    expect(mocks.insertNotification).not.toHaveBeenCalled();
  });

  it("resends a pending notification from an earlier run when nothing is claimable", async () => {
    claimRows = [];
    mocks.findRetryableNotification.mockResolvedValue(notification({ status: "pending" }));
    expect(await notifyPublishedJob(job("notify_published", {}), NOW)).toEqual({ kind: "done" });

    expect(mocks.findRetryableNotification).toHaveBeenCalledWith("b1", "post_published", 3_600_000);
    expect(mocks.sendWhatsApp).toHaveBeenCalledTimes(1);
    expect(mocks.markNotificationSent).toHaveBeenCalledWith({ id: "n1", delivery: "service", providerMessageId: "wamid.1" });
  });

  it("takes a failed notification back to pending before it resends", async () => {
    claimRows = [];
    mocks.findRetryableNotification.mockResolvedValue(notification({ status: "failed" }));
    await notifyPublishedJob(job("notify_published", {}), NOW);

    expect(mocks.claimFailedNotification).toHaveBeenCalledWith("n1");
    expect(mocks.sendWhatsApp).toHaveBeenCalledTimes(1);
  });

  it("throws and marks the notification failed when the send fails", async () => {
    mocks.sendWhatsApp.mockResolvedValue({ ok: false, code: 1, windowClosed: false, message: "boom" });
    await expect(notifyPublishedJob(job("notify_published", {}), NOW)).rejects.toThrow();
    expect(mocks.markNotificationFailed).toHaveBeenCalledWith({ id: "n1", error: "boom" });
  });

  it("does nothing when whatsapp is not configured or nobody is linked", async () => {
    mocks.getWhatsAppConfig.mockReturnValue(null);
    expect(await notifyPublishedJob(job("notify_published", {}), NOW)).toEqual({ kind: "done" });
    mocks.getWhatsAppConfig.mockReturnValue({});
    mocks.findWhatsAppRecipient.mockResolvedValue(null);
    expect(await notifyPublishedJob(job("notify_published", {}), NOW)).toEqual({ kind: "done" });
    expect(mocks.sendWhatsApp).not.toHaveBeenCalled();
  });
});

describe("notifyFailedJob", () => {
  const failedRow = {
    status: "failed",
    revision: 3,
    platform: "linkedin",
    error: "LinkedIn said: no",
    updated_at: "2026-12-11T09:00:00.000Z",
  };

  it("sends nothing for a draft that has moved on", async () => {
    draftRows = [{ ...failedRow, status: "scheduled" }];
    expect(await notifyFailedJob(job("notify_failed", { draftId: "d1", revision: 3 }), NOW)).toEqual({ kind: "done" });
    expect(mocks.sendWhatsApp).not.toHaveBeenCalled();

    draftRows = [{ ...failedRow, revision: 4 }];
    await notifyFailedJob(job("notify_failed", { draftId: "d1", revision: 3 }), NOW);
    expect(mocks.sendWhatsApp).not.toHaveBeenCalled();
  });

  it("sends retry and open buttons while the window is open", async () => {
    draftRows = [failedRow];
    await notifyFailedJob(job("notify_failed", { draftId: "d1", revision: 3 }), NOW);

    const message = mocks.sendWhatsApp.mock.calls[0]![0];
    expect(message.interactive.body.text).toBe("Your LinkedIn post couldn't be published. LinkedIn said: no");
    expect(message.interactive.action.buttons).toEqual([
      { type: "reply", reply: { id: "harpy:retry:d1:3", title: "Retry" } },
      { type: "reply", reply: { id: "harpy:open:d1", title: "Open" } },
    ]);
  });

  it("sends the failed template when the window is closed", async () => {
    draftRows = [failedRow];
    mocks.isWindowOpen.mockResolvedValue(false);
    await notifyFailedJob(job("notify_failed", { draftId: "d1", revision: 3 }), NOW);

    const message = mocks.sendWhatsApp.mock.calls[0]![0];
    expect(message.template.name).toBe("harpy_post_failed");
    expect(message.template.components[0].parameters).toEqual([
      { type: "text", text: "LinkedIn" },
      { type: "text", text: "LinkedIn said: no" },
    ]);
    expect(message.template.components.slice(1).map((c: { parameters: { payload: string }[] }) => c.parameters[0]!.payload)).toEqual([
      "harpy:retry:d1:3",
      "harpy:open:d1",
    ]);
  });

  it("returns done for a notification already sent", async () => {
    draftRows = [failedRow];
    mocks.insertNotification.mockResolvedValue({ created: false, notification: notification({ kind: "post_failed", status: "sent" }) });
    expect(await notifyFailedJob(job("notify_failed", { draftId: "d1", revision: 3 }), NOW)).toEqual({ kind: "done" });
    expect(mocks.sendWhatsApp).not.toHaveBeenCalled();
  });

  it("sends a retried notification again when it failed", async () => {
    draftRows = [failedRow];
    mocks.insertNotification.mockResolvedValue({
      created: false,
      notification: notification({
        kind: "post_failed",
        status: "failed",
        payload: { kind: "post_failed", draftId: "d1", revision: 3 },
      }),
    });
    expect(await notifyFailedJob(job("notify_failed", { draftId: "d1", revision: 3 }), NOW)).toEqual({ kind: "done" });

    expect(mocks.claimFailedNotification).toHaveBeenCalledWith("n1");
    expect(mocks.sendWhatsApp).toHaveBeenCalledTimes(1);
    expect(mocks.markNotificationSent).toHaveBeenCalled();
  });

  it("falls back to the template when meta reports the window closed", async () => {
    draftRows = [failedRow];
    mocks.sendWhatsApp
      .mockResolvedValueOnce({ ok: false, code: 131047, windowClosed: true, message: "closed" })
      .mockResolvedValueOnce({ ok: true, wamid: "wamid.t" });
    await notifyFailedJob(job("notify_failed", { draftId: "d1", revision: 3 }), NOW);

    expect(mocks.sendWhatsApp.mock.calls[1]![0].template.name).toBe("harpy_post_failed");
    expect(mocks.markNotificationSent).toHaveBeenCalledWith({ id: "n1", delivery: "template", providerMessageId: "wamid.t" });
  });
});

describe("notifyReconnectJob", () => {
  const account = (accessExpiresAt: Date | null) => ({
    id: "a1",
    brandId: "b1",
    platform: "linkedin",
    accessExpiresAt,
  });

  it("sends the template with the expiry day in the brand time zone", async () => {
    mocks.isWindowOpen.mockResolvedValue(false);
    mocks.getSocialAccountById.mockResolvedValue(account(new Date("2026-12-14T06:00:00.000Z")));
    await notifyReconnectJob(job("notify_reconnect", { accountId: "a1", reason: "expiring" }), NOW);

    const message = mocks.sendWhatsApp.mock.calls[0]![0];
    expect(message.template.name).toBe("harpy_reconnect_needed");
    expect(message.template.components[0].parameters).toEqual([
      { type: "text", text: "LinkedIn" },
      { type: "text", text: "Mon 14 Dec" },
    ]);
    expect(message.template.components[1].parameters).toEqual([{ type: "payload", payload: "harpy:channels" }]);
    expect(mocks.insertNotification.mock.calls[0]![0].dedupeKey).toBe(
      "reconnect:a1:expiring:2026-12-14T06:00:00.000Z",
    );
  });

  it("sends the text with today when access has already lapsed", async () => {
    mocks.getSocialAccountById.mockResolvedValue(account(null));
    await notifyReconnectJob(job("notify_reconnect", { accountId: "a1", reason: "revoked" }), NOW);

    expect(mocks.sendWhatsApp.mock.calls[0]![0].text.body).toMatch(
      /^harpy needs you to sign in to LinkedIn again by today\. Open Channels: .+\/channels$/,
    );
  });

  it.each(["revoked", "expired"])("says today for a %s sign-in even when the stored expiry is still ahead", async (reason) => {
    mocks.getSocialAccountById.mockResolvedValue(account(new Date("2026-12-14T06:00:00.000Z")));
    await notifyReconnectJob(job("notify_reconnect", { accountId: "a1", reason }), NOW);

    expect(mocks.sendWhatsApp.mock.calls[0]![0].text.body).toMatch(
      /^harpy needs you to sign in to LinkedIn again by today\. Open Channels: .+\/channels$/,
    );
    expect(mocks.insertNotification.mock.calls[0]![0].dedupeKey).toBe(
      `reconnect:a1:${reason}:2026-12-14T06:00:00.000Z`,
    );
  });

  it("ignores an account that belongs to another brand", async () => {
    mocks.getSocialAccountById.mockResolvedValue({ ...account(null), brandId: "other" });
    expect(await notifyReconnectJob(job("notify_reconnect", { accountId: "a1", reason: "expired" }), NOW)).toEqual({ kind: "done" });
    expect(mocks.sendWhatsApp).not.toHaveBeenCalled();
  });
});
