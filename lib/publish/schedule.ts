import { sql } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { rawDraftRow, toDraftRecord } from "@/lib/drafts/records";
import { normalizeProposedTime } from "@/lib/drafts/schedule";
import { canApply } from "@/lib/drafts/state";
import { getDraft } from "@/lib/drafts/store";
import type { SocialPlatform } from "@/lib/drafts/types";
import { requestWake } from "@/lib/jobs/qstash";
import { cancelJob, enqueueJob } from "@/lib/jobs/store";
import { approveDraft, type ReviewResult } from "@/lib/review";
import { getSocialAccount } from "@/lib/social/accounts";

// Approval hands a draft to the job queue. neon-http has no transactions, so
// each state change is one conditional update; the publish job re-checks the
// draft itself (Task 11), so a missed cancel cannot publish stale text.

export const STUCK_PUBLISHING_MS = 600_000;
const NOW_WINDOW_MS = 60_000;
const WAITING_BATCH = 200;
const DAY_MS = 86_400_000;
// Older approvals (the stage 2 and 3 backlog among them) are never posted on
// their own when an account connects: they wait for a Reschedule or Skip.
export const WAITING_MAX_APPROVAL_AGE_MS = 7 * DAY_MS;
export const WAITING_MAX_LATENESS_MS = DAY_MS;

export type ScheduleOutcome =
  | { readonly kind: "scheduled"; readonly at: string; readonly now: boolean }
  | { readonly kind: "waiting_for_account" }
  | { readonly kind: "not_schedulable" };

const publishKey = (draftId: string) => `publish:${draftId}`;

export async function schedulePublish(input: {
  brandId: string;
  draftId: string;
  revision: number;
  now: Date;
}): Promise<ScheduleOutcome> {
  const { brandId, draftId, revision, now } = input;
  const draft = await getDraft(brandId, draftId);
  if (
    !draft ||
    draft.revision !== revision ||
    (draft.status !== "approved" && draft.status !== "failed" && draft.status !== "scheduled")
  ) {
    return { kind: "not_schedulable" };
  }

  const account = await getSocialAccount(brandId, draft.platform);
  if (!account || account.status !== "active") return { kind: "waiting_for_account" };

  const proposed = draft.scheduledAt ? Date.parse(draft.scheduledAt) : Number.NaN;
  const later = !Number.isNaN(proposed) && proposed > now.getTime() + NOW_WINDOW_MS;
  const at = later ? new Date(proposed) : now;

  const result = await db.execute(sql`
update "draft" set "status" = 'scheduled', "scheduled_at" = ${at.toISOString()}::timestamptz, "error" = null, "updated_at" = now()
where "id" = ${draftId} and "brand_id" = ${brandId} and "revision" = ${revision} and "status" in ('approved', 'failed', 'scheduled')
returning *`);
  if (result.rows.length === 0) return { kind: "not_schedulable" };

  const job = await enqueueJob({
    brandId,
    kind: "publish_post",
    payload: { draftId, revision },
    runAt: at,
    dedupeKey: publishKey(draftId),
  });
  if (job) {
    try {
      await requestWake({ id: job.id, nextRunAt: job.nextRunAt });
    } catch {
      // The heartbeat requests the wake within 5 minutes.
      console.error("wake request failed after scheduling");
    }
  }
  return { kind: "scheduled", at: at.toISOString(), now: !later };
}

export async function approveAndSchedule(
  input: Parameters<typeof approveDraft>[0] & { now: Date },
): Promise<{ review: ReviewResult; schedule: ScheduleOutcome | null }> {
  const { now, ...approval } = input;
  const review = await approveDraft(approval);
  if (!review.ok) return { review, schedule: null };
  const schedule = await schedulePublish({
    brandId: input.brandId,
    draftId: input.draftId,
    revision: review.draft.revision,
    now,
  });
  return { review, schedule };
}

export async function retryDraft(input: {
  brandId: string;
  draftId: string;
  expectedRevision: number;
  now: Date;
}): Promise<{ review: ReviewResult; schedule: ScheduleOutcome | null }> {
  const current = await getDraft(input.brandId, input.draftId);
  if (!current) return { review: { ok: false, reason: "not_found", draft: null }, schedule: null };
  if (current.revision !== input.expectedRevision) {
    return { review: { ok: false, reason: "stale", draft: current }, schedule: null };
  }
  if (!canApply("retry", current.status)) {
    return { review: { ok: false, reason: "invalid_state", draft: current }, schedule: null };
  }
  const schedule = await schedulePublish({
    brandId: input.brandId,
    draftId: input.draftId,
    revision: current.revision,
    now: input.now,
  });
  return { review: { ok: true, draft: current }, schedule };
}

export async function rescheduleDraft(input: {
  brandId: string;
  draftId: string;
  scheduledAt: string;
  now: Date;
}): Promise<{ ok: true; schedule: ScheduleOutcome } | { ok: false; message: string }> {
  const time = normalizeProposedTime(input.scheduledAt, input.now);
  if (!time.ok) return { ok: false, message: time.message };

  // An explicit Reschedule re-approves an approved draft now, so the waiting
  // cutoffs in scheduleWaitingDrafts can't strand it. Scheduled and failed
  // drafts keep their approved_at.
  const result = await db.execute(sql`
update "draft" set "scheduled_at" = ${time.iso}::timestamptz, "approved_at" = case when "status" = 'approved' then now() else "approved_at" end, "updated_at" = now()
where "id" = ${input.draftId} and "brand_id" = ${input.brandId} and "status" in ('approved', 'scheduled', 'failed')
returning *`);
  const row = result.rows[0];
  if (!row) return { ok: false, message: "That draft changed. Showing the latest." };

  const schedule = await schedulePublish({
    brandId: input.brandId,
    draftId: input.draftId,
    revision: toDraftRecord(rawDraftRow(row)).revision,
    now: input.now,
  });
  return { ok: true, schedule };
}

export async function cancelPublish(draftId: string): Promise<void> {
  await cancelJob(publishKey(draftId));
}

// Schedules approved drafts whose account is now active (after a connect, and
// on every heartbeat). A draft approved more than 7 days ago, or approved more
// than a day ago and more than a day past its time (scheduled_at, else
// approved_at), is left approved: it shows under "Waiting for an account"
// until the owner reschedules or skips it. One approved in the last day is
// taken whatever its time, so approving while disconnected is never lost.
export async function scheduleWaitingDrafts(input: {
  brandId?: string;
  platform?: SocialPlatform;
  now: Date;
}): Promise<number> {
  const brandFilter = input.brandId ? sql` and d."brand_id" = ${input.brandId}` : sql``;
  const platformFilter = input.platform ? sql` and d."platform" = ${input.platform}` : sql``;
  const approvedAfter = new Date(input.now.getTime() - WAITING_MAX_APPROVAL_AGE_MS).toISOString();
  const dueAfter = new Date(input.now.getTime() - WAITING_MAX_LATENESS_MS).toISOString();
  const result = await db.execute(sql`
select d."id", d."brand_id", d."revision" from "draft" d
join "social_account" a on a."brand_id" = d."brand_id" and a."platform" = d."platform" and a."status" = 'active'
where d."status" = 'approved'${brandFilter}${platformFilter}
  and d."approved_at" >= ${approvedAfter}::timestamptz and (d."approved_at" >= ${dueAfter}::timestamptz or coalesce(d."scheduled_at", d."approved_at") >= ${dueAfter}::timestamptz)
order by d."approved_at"
limit ${WAITING_BATCH}`);

  let scheduled = 0;
  for (const row of result.rows) {
    const outcome = await schedulePublish({
      brandId: String(row.brand_id),
      draftId: String(row.id),
      revision: Number(row.revision),
      now: input.now,
    });
    if (outcome.kind === "scheduled") scheduled += 1;
  }
  return scheduled;
}

// A disconnect sends scheduled posts back to approved. It re-approves them now,
// so the 7 day cutoff in scheduleWaitingDrafts can't strand them on reconnect.
export async function unscheduleForPlatform(input: { brandId: string; platform: SocialPlatform }): Promise<number> {
  const result = await db.execute(sql`
update "draft" set "status" = 'approved', "approved_at" = now(), "updated_at" = now()
where "brand_id" = ${input.brandId} and "platform" = ${input.platform} and "status" = 'scheduled'
returning "id"`);
  for (const row of result.rows) await cancelPublish(String(row.id));
  return result.rows.length;
}

// A heartbeat step. A run that died mid-publish leaves its draft publishing:
// after STUCK_PUBLISHING_MS it goes back to scheduled with its job re-enqueued,
// and its post_publication row routes the next run through the provider check.
// Then any past-due scheduled draft with no pending or running publish job
// (a Retry tapped while the old job was still running) is scheduled again.
export async function recoverStuckPublishing(now: Date): Promise<void> {
  const cutoff = new Date(now.getTime() - STUCK_PUBLISHING_MS);
  const stuck = await db.execute(sql`
update "draft" set "status" = 'scheduled', "updated_at" = now()
where "status" = 'publishing' and "updated_at" < ${cutoff.toISOString()}::timestamptz
returning "id", "brand_id", "revision"`);
  for (const row of stuck.rows) {
    const draftId = String(row.id);
    try {
      await enqueueJob({
        brandId: String(row.brand_id),
        kind: "publish_post",
        payload: { draftId, revision: Number(row.revision) },
        runAt: now,
        dedupeKey: publishKey(draftId),
      });
    } catch {
      console.error(`stuck publish re-enqueue failed draft=${draftId}`);
    }
  }

  const orphaned = await db.execute(sql`
select d."id", d."brand_id", d."revision" from "draft" d
where d."status" = 'scheduled' and d."scheduled_at" <= ${now.toISOString()}::timestamptz
  and not exists (
    select 1 from "scheduled_job" j
    where j."dedupe_key" = 'publish:' || d."id" and j."status" in ('pending', 'running'))
order by d."scheduled_at"
limit ${WAITING_BATCH}`);
  for (const row of orphaned.rows) {
    try {
      await schedulePublish({
        brandId: String(row.brand_id),
        draftId: String(row.id),
        revision: Number(row.revision),
        now,
      });
    } catch {
      console.error(`orphaned publish reschedule failed draft=${String(row.id)}`);
    }
  }
}
