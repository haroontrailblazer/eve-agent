import { createHash } from "node:crypto";
import { sql } from "drizzle-orm";
import { appUrl } from "@/lib/app-origin";
import { findWhatsAppRecipient } from "@/lib/db/channel-identities";
import { db } from "@/lib/db/client";
import type { SocialPlatform } from "@/lib/drafts/types";
import type { JobHandler, JobOutcome } from "@/lib/jobs/types";
import {
  claimFailedNotification,
  findRetryableNotification,
  insertNotification,
  markNotificationFailed,
  markNotificationSent,
} from "@/lib/notify/store";
import type { NotificationRecord } from "@/lib/notify/types";
import { PLATFORMS } from "@/lib/platforms";
import { getSocialAccountById } from "@/lib/social/accounts";
import { isValidTimeZone } from "@/lib/time-zone";
import { harpyActionId } from "@/lib/whatsapp/cards";
import { sendWhatsApp, textMessage, recipientFields, type WhatsAppOutbound } from "@/lib/whatsapp/cloud-api";
import { getWhatsAppConfig } from "@/lib/whatsapp/config";
import { COPY, type PostedItem } from "@/lib/whatsapp/copy";
import { templateMessage, templateParam } from "@/lib/whatsapp/templates";
import { isWindowOpen } from "@/lib/whatsapp/window";

// Tells the owner on WhatsApp that posts went out, that one failed, or that an
// account needs signing in again. Each goes through the notification outbox: a
// failed send throws so the job runs again, and the retry finds the same
// notification row and sends it again instead of starting over.

const DONE: JobOutcome = { kind: "done" };
const RETRYABLE_AGE_MS = 3_600_000;
const FAILED_BODY_MAX = 1_000;
const FAILED_ERROR_PARAM_MAX = 80;

type Target = { readonly brandId: string; readonly waId: string; readonly timezone: string };

// One message for each side of the 24-hour window, built once the notification
// id exists (the posted template carries it in its button).
type Messages = {
  readonly service: WhatsAppOutbound;
  readonly template: WhatsAppOutbound;
};

async function findTarget(brandId: string): Promise<Target | null> {
  if (!getWhatsAppConfig()) return null;
  const result = await db.execute(sql`select "owner_user_id", "timezone" from "brand" where "id" = ${brandId} limit 1`);
  const row = result.rows[0];
  if (!row) return null;
  const waId = await findWhatsAppRecipient(brandId, String(row.owner_user_id));
  if (!waId) return null;
  const timezone = String(row.timezone);
  return { brandId, waId, timezone: isValidTimeZone(timezone) ? timezone : "UTC" };
}

function failureText(error: unknown): string {
  return error instanceof Error ? error.message : "WhatsApp send failed.";
}

// Sends a notification that is pending (or failed, which is taken back to
// pending first), through the window when it is open and as a template when it
// is not. A failed send marks it failed and throws.
async function send(notification: NotificationRecord, build: (id: string) => Messages): Promise<void> {
  if (notification.status === "sent") return;
  if (notification.status === "failed") {
    const claimed = await claimFailedNotification(notification.id);
    if (!claimed) return;
  }

  const messages = build(notification.id);
  const waId = notification.recipient;
  try {
    if (await isWindowOpen(waId)) {
      const result = await sendWhatsApp(messages.service);
      if (result.ok) {
        await markNotificationSent({ id: notification.id, delivery: "service", providerMessageId: result.wamid });
        return;
      }
      if (!result.windowClosed) throw new Error(result.message);
    }
    const result = await sendWhatsApp(messages.template);
    if (!result.ok) throw new Error(result.message);
    await markNotificationSent({ id: notification.id, delivery: "template", providerMessageId: result.wamid });
  } catch (error) {
    await markNotificationFailed({ id: notification.id, error: failureText(error) });
    throw new Error("Notification send failed.");
  }
}

function joinLabels(labels: readonly string[]): string {
  return labels.length <= 1 ? (labels[0] ?? "") : `${labels.slice(0, -1).join(", ")} and ${labels.at(-1)}`;
}

function postedItems(notification: NotificationRecord): PostedItem[] {
  if (notification.payload.kind !== "post_published") return [];
  return notification.payload.drafts.map((item) => ({ label: PLATFORMS[item.platform].label, url: item.url }));
}

function postedMessages(waId: string, notification: NotificationRecord): Messages {
  const items = postedItems(notification);
  return {
    service: textMessage(waId, COPY.posted(items)),
    template: templateMessage({
      waId,
      name: "harpy_post_published",
      params: [joinLabels(items.map((item) => item.label))],
      payloads: [harpyActionId({ verb: "posted", notificationId: notification.id })],
    }),
  };
}

export const notifyPublishedJob: JobHandler<"notify_published"> = async (job) => {
  const target = await findTarget(job.brandId);
  if (!target) return DONE;

  const claimed = await db.execute(sql`
update "draft" set "publish_notified_at" = now()
where "brand_id" = ${job.brandId} and "status" = 'published' and "publish_notified_at" is null
returning "id", "platform", "external_url"`);

  if (claimed.rows.length === 0) {
    // The claim is spent when an earlier run claimed these posts and then
    // failed to send, so its notification is sent again if it is still waiting.
    const waiting = await findRetryableNotification(job.brandId, "post_published", RETRYABLE_AGE_MS);
    if (waiting) await send(waiting, () => postedMessages(waiting.recipient, waiting));
    return DONE;
  }

  const drafts = claimed.rows
    .map((row) => ({
      id: String(row.id),
      platform: row.platform as SocialPlatform,
      url: row.external_url === null || row.external_url === undefined ? null : String(row.external_url),
    }))
    .sort((a, b) => a.id.localeCompare(b.id));
  const digest = createHash("sha256")
    .update(drafts.map((item) => item.id).join(","))
    .digest("hex");

  const { notification } = await insertNotification({
    brandId: job.brandId,
    recipient: target.waId,
    kind: "post_published",
    dedupeKey: `post_published:${digest}`,
    payload: { kind: "post_published", drafts },
  });
  await send(notification, () => postedMessages(target.waId, notification));
  return DONE;
};

export const notifyFailedJob: JobHandler<"notify_failed"> = async (job) => {
  const { draftId, revision } = job.payload;
  const target = await findTarget(job.brandId);
  if (!target) return DONE;

  const found = await db.execute(sql`
select "status", "revision", "platform", "error", "updated_at" from "draft"
where "id" = ${draftId} and "brand_id" = ${job.brandId} limit 1`);
  const draft = found.rows[0];
  if (!draft || draft.status !== "failed" || Number(draft.revision) !== revision) return DONE;

  const label = PLATFORMS[draft.platform as SocialPlatform].label;
  const error = draft.error === null || draft.error === undefined ? "" : String(draft.error);
  const failedAt = new Date(String(draft.updated_at)).getTime();

  const { notification } = await insertNotification({
    brandId: job.brandId,
    recipient: target.waId,
    kind: "post_failed",
    dedupeKey: `post_failed:${draftId}:${revision}:${failedAt}`,
    payload: { kind: "post_failed", draftId, revision },
  });

  const retry = harpyActionId({ verb: "retry", draftId, revision });
  const open = harpyActionId({ verb: "open", draftId });
  const body = `Your ${label} post couldn't be published. ${error}`.trim().slice(0, FAILED_BODY_MAX);
  const button = (id: string, title: string) => ({ type: "reply", reply: { id, title } });
  await send(notification, () => ({
    service: {
      ...recipientFields(target.waId),
      type: "interactive",
      interactive: {
        type: "button",
        body: { text: body },
        action: { buttons: [button(retry, "Retry"), button(open, "Open")] },
      },
    },
    template: templateMessage({
      waId: target.waId,
      name: "harpy_post_failed",
      params: [label, templateParam(error, FAILED_ERROR_PARAM_MAX)],
      payloads: [retry, open],
    }),
  }));
  return DONE;
};

// "Mon 14 Dec" in the given zone.
function formatDay(date: Date, timezone: string): string {
  const parts = new Intl.DateTimeFormat("en-GB", {
    weekday: "short",
    day: "numeric",
    month: "short",
    timeZone: timezone,
  }).formatToParts(date);
  const part = (type: string) => parts.find((item) => item.type === type)?.value ?? "";
  return `${part("weekday")} ${part("day")} ${part("month")}`;
}

export const notifyReconnectJob: JobHandler<"notify_reconnect"> = async (job, now) => {
  const { accountId, reason } = job.payload;
  const target = await findTarget(job.brandId);
  if (!target) return DONE;

  const account = await getSocialAccountById(accountId);
  if (!account || account.brandId !== job.brandId) return DONE;

  const label = PLATFORMS[account.platform].label;
  const expiry = account.accessExpiresAt;
  // Only an expiring sign-in still works until its expiry; a revoked or
  // expired one needs the owner today.
  const by =
    reason === "expiring" && expiry && expiry.getTime() > now.getTime() ? formatDay(expiry, target.timezone) : "today";

  const { notification } = await insertNotification({
    brandId: job.brandId,
    recipient: target.waId,
    kind: "reconnect_needed",
    dedupeKey: `reconnect:${accountId}:${reason}:${expiry ? expiry.toISOString() : "none"}`,
    payload: { kind: "reconnect_needed", accountId, reason: reason as "expiring" | "expired" | "revoked" },
  });
  await send(notification, () => ({
    service: textMessage(target.waId, COPY.reconnect(label, by, appUrl("/channels"))),
    template: templateMessage({
      waId: target.waId,
      name: "harpy_reconnect_needed",
      params: [label, by],
      payloads: [harpyActionId({ verb: "channels" })],
    }),
  }));
  return DONE;
};
