import { sql } from "drizzle-orm";
import { db } from "@/lib/db/client";
import type { DraftRecord } from "@/lib/drafts/records";
import { getDraft } from "@/lib/drafts/store";
import type { SocialPlatform } from "@/lib/drafts/types";
import { enqueueJob } from "@/lib/jobs/store";
import type { JobOutcome, JobRecord } from "@/lib/jobs/types";
import { PLATFORMS } from "@/lib/platforms";
import { PUBLISH_FAILURE } from "@/lib/publish/copy";
import { checkImages, loadMediaAssets } from "@/lib/publish/media";
import {
  beginAttempt,
  countSentSince,
  finishPublication,
  openPublication,
  type PublicationRecord,
  recordPart,
  setPendingRef,
} from "@/lib/publish/publications";
import { getSocialAccount, markAccountNeedsReauth } from "@/lib/social/accounts";
import { getSocialAppConfig } from "@/lib/social/config";
import { ProviderError } from "@/lib/social/http";
import type { CheckPartResult, SocialProvider } from "@/lib/social/provider";
import { getProvider } from "@/lib/social/providers";
import { getAccessToken } from "@/lib/social/tokens";
import type { PublishedPart, SocialAccountRecord } from "@/lib/social/types";

// The publish_post job: turns a scheduled draft into posts, exactly once.
//
// Delivery is at-least-once (a job can run again after its lease expires), so
// every step here must be safe to repeat. Two things make it so: the conditional
// draft updates (only the run that moves a draft from scheduled to publishing
// posts anything or fails it), and the post_publication row for the draft
// revision, which records each posted part so a later run resumes after it and
// never sends it again. A send whose outcome is unknown is checked with the
// provider before anything is sent again.

export const PUBLISHES_PER_DAY = 25;
export const PUBLISH_RETRY_DELAYS_MS = [60_000, 300_000, 900_000] as const;
// Token and check retries wait as long as the draft is late, within these.
export const LATE_RETRY_MIN_MS = 60_000;
export const LATE_RETRY_MAX_MS = 900_000;
export const AMBIGUOUS_RECHECK_MS = 120_000;
export const PART_TIME_BUDGET_MS = 150_000;

const MAX_PART_ATTEMPTS = 3;
const EARLY_MS = 30_000;
const DAY_MS = 24 * 3_600_000;
const REVISION_FRESH_MS = 30 * 60_000;
const REVISION_WAIT_MS = 120_000;
const RESUME_MS = 5_000;
const PUBLISHED_NOTICE_DELAY_MS = 60_000;
const PUBLISHED_WINDOW_MS = 120_000;
// Platforms whose checkPart can find a post. LinkedIn's always answers unknown.
const CHECKABLE: ReadonlySet<SocialPlatform> = new Set(["x", "threads"]);

export type PublishDeps = {
  readonly provider?: SocialProvider;
  readonly now?: () => Date;
  readonly fetch?: typeof fetch;
  readonly elapsed?: () => number;
};

type Run = {
  readonly brandId: string;
  readonly draft: DraftRecord;
  readonly label: string;
  readonly clock: () => Date;
  readonly scheduledMs: number | null;
  // More than a day past scheduled_at: retryable token and check errors stop
  // retrying and tell the owner.
  readonly overdue: boolean;
  account: SocialAccountRecord | null;
  publication: PublicationRecord | null;
  // True while the part in flight may have been posted: a send began (or an
  // earlier run's did) and neither a recorded part nor a definite rejection
  // followed. Such a part is checked with the provider before it is sent again.
  unresolved: boolean;
};

type Phase = "token" | "check" | "send";

const DONE: JobOutcome = { kind: "done" };

function later(clock: () => Date, ms: number): Date {
  return new Date(clock().getTime() + ms);
}

function timeOf(iso: string | null): number | null {
  if (!iso) return null;
  const ms = Date.parse(iso);
  return Number.isNaN(ms) ? null : ms;
}

// Conditional draft writes. Each guards on id, brand, revision and status.

// Still due by the database clock: a reschedule to later between the load and
// this claim must not publish now.
async function claimDraft(draft: DraftRecord): Promise<boolean> {
  const result = await db.execute(sql`
update "draft" set "status" = 'publishing', "updated_at" = now()
where "id" = ${draft.id} and "brand_id" = ${draft.brandId} and "revision" = ${draft.revision} and "status" = 'scheduled' and ("scheduled_at" is null or "scheduled_at" <= now() + interval '30 seconds')
returning *`);
  return result.rows.length > 0;
}

// Another run holds the draft, or it was rescheduled to later after the load.
// This job's key is running, so the reschedule couldn't re-enqueue it: this
// job carries the new time.
async function afterLostClaim(loaded: DraftRecord, now: Date): Promise<JobOutcome> {
  const current = await getDraft(loaded.brandId, loaded.id);
  const scheduledMs = timeOf(current?.scheduledAt ?? null);
  if (
    current?.status === "scheduled" &&
    current.revision === loaded.revision &&
    scheduledMs !== null &&
    scheduledMs > now.getTime() + EARLY_MS
  ) {
    return { kind: "reschedule", at: new Date(scheduledMs) };
  }
  return DONE;
}

async function returnToScheduled(draft: DraftRecord): Promise<void> {
  await db.execute(sql`
update "draft" set "status" = 'scheduled', "updated_at" = now()
where "id" = ${draft.id} and "brand_id" = ${draft.brandId} and "revision" = ${draft.revision} and "status" = 'publishing'`);
}

async function markPublished(draft: DraftRecord, first: PublishedPart | undefined): Promise<void> {
  await db.execute(sql`
update "draft" set "status" = 'published', "published_at" = now(), "external_post_id" = ${first?.postId ?? null}, "external_url" = ${first?.url ?? null}, "error" = null, "publish_notified_at" = null, "updated_at" = now()
where "id" = ${draft.id} and "brand_id" = ${draft.brandId} and "revision" = ${draft.revision} and "status" = 'publishing'`);
}

// notify_published batches posts by a two-minute window of its run time. If
// that window's notice is already running it may have missed this post, so the
// next window's notice is queued instead.
async function enqueuePublishedNotice(brandId: string, clock: () => Date): Promise<void> {
  const runAt = later(clock, PUBLISHED_NOTICE_DELAY_MS);
  const notice = (at: Date) =>
    enqueueJob({
      brandId,
      kind: "notify_published",
      payload: {},
      runAt: at,
      dedupeKey: `published:${brandId}:${Math.floor(at.getTime() / PUBLISHED_WINDOW_MS)}`,
    });
  if (await notice(runAt)) return;
  await notice(new Date(runAt.getTime() + PUBLISHED_WINDOW_MS));
}

async function completePublish(run: Run, parts: readonly PublishedPart[]): Promise<JobOutcome> {
  if (run.publication) await finishPublication(run.publication.id, "sent", null);
  await markPublished(run.draft, parts.find((part) => part.index === 0));
  await enqueuePublishedNotice(run.brandId, run.clock);
  return DONE;
}

// Every failure comes after this run's claim, so it guards on 'publishing': a
// run that lost the claim can never fail the winner's draft. Nothing else is
// written unless the draft row changed.
async function failDraft(run: Run, message: string): Promise<JobOutcome> {
  const { draft } = run;
  const failedAt = run.clock();
  const result = await db.execute(sql`
update "draft" set "status" = 'failed', "error" = ${message}, "updated_at" = now()
where "id" = ${draft.id} and "brand_id" = ${draft.brandId} and "revision" = ${draft.revision} and "status" = 'publishing'
returning *`);
  if (result.rows.length === 0) return DONE;
  // An unresolved part stays ambiguous, so a Retry checks it before sending.
  // The attempt count resets, so a Retry gets a fresh budget.
  if (run.publication) {
    await finishPublication(run.publication.id, run.unresolved ? "ambiguous" : "failed", message, {
      resetAttempts: true,
    });
  }
  await enqueueJob({
    brandId: draft.brandId,
    kind: "notify_failed",
    payload: { draftId: draft.id, revision: draft.revision },
    runAt: failedAt,
    dedupeKey: `failed:${draft.id}:${draft.revision}:${failedAt.getTime()}`,
  });
  return DONE;
}

// markAccountNeedsReauth is true only for the run that flips the account, so
// several drafts failing at once send one reconnect notice.
async function failForReconnect(run: Run): Promise<JobOutcome> {
  const account = run.account;
  if (account && (await markAccountNeedsReauth(account.id, "The sign-in was rejected while publishing."))) {
    await enqueueJob({
      brandId: run.brandId,
      kind: "notify_reconnect",
      payload: { accountId: account.id, reason: "revoked" },
      runAt: run.clock(),
      dedupeKey: `reconnect:${account.id}:revoked:${account.accessExpiresAt?.toISOString() ?? "none"}`,
    });
  }
  return failDraft(run, PUBLISH_FAILURE.reconnect(run.label));
}

function detailOf(error: ProviderError | null): string {
  if (error?.detail) return error.detail;
  return error?.status ? `error ${error.status}` : "the request failed";
}

// Settles an error from getAccessToken, checkPart or publishPart. `attempts`
// is the try count of the part in flight.
async function settleError(run: Run, error: unknown, attempts: number, phase: Phase): Promise<JobOutcome> {
  const known = error instanceof ProviderError ? error : null;
  const kind = known?.kind ?? "retryable";
  const message = known ? known.message : "Unexpected error while publishing.";
  if (!known) console.error(`publish ${phase} threw draft=${run.draft.id} ${error instanceof Error ? error.name : "unknown"}`);

  // The provider answered the send, so it wasn't posted. Anything else thrown
  // by a send leaves the part unresolved.
  if (phase === "send" && known && kind !== "ambiguous") run.unresolved = false;

  if (kind === "auth") return failForReconnect(run);
  if (kind === "permanent") {
    const credits = run.draft.platform === "x" && known?.status === 402;
    return failDraft(run, credits ? detailOf(known) : PUBLISH_FAILURE.generic(run.label, detailOf(known)));
  }
  if (kind === "ambiguous" && phase === "send") {
    if (attempts >= MAX_PART_ATTEMPTS) {
      // Three sends never confirmed. X and Threads can check, so the part stays
      // unresolved and a Retry checks first. LinkedIn can't: the owner checks
      // the profile, so a Retry sends again.
      if (!CHECKABLE.has(run.draft.platform)) run.unresolved = false;
      return failDraft(run, PUBLISH_FAILURE.unknownOutcome(run.label));
    }
    if (run.publication) await finishPublication(run.publication.id, "ambiguous", message);
    await returnToScheduled(run.draft);
    return { kind: "retry", at: later(run.clock, AMBIGUOUS_RECHECK_MS), error: message };
  }

  // retryable, or anything else
  if (phase !== "send" && run.overdue) {
    // Still failing a day late: tell the owner instead of retrying forever.
    // A token error leaves the account as it is and sends no reconnect notice.
    return failDraft(
      run,
      phase === "token" ? PUBLISH_FAILURE.reconnect(run.label) : PUBLISH_FAILURE.unknownOutcome(run.label),
    );
  }
  if (attempts >= MAX_PART_ATTEMPTS) return failDraft(run, PUBLISH_FAILURE.generic(run.label, detailOf(known)));
  if (phase === "send" && !run.unresolved && run.publication) {
    // Marks the try finished, so the next run sends without a check.
    await finishPublication(run.publication.id, "failed", message);
  }
  await returnToScheduled(run.draft);
  // A send backs off by its attempt count. Token and check errors don't count
  // attempts, so they wait as long as the draft is late (60 s to 15 min).
  const backoff =
    phase === "send"
      ? (PUBLISH_RETRY_DELAYS_MS[Math.max(attempts, 1) - 1] ?? PUBLISH_RETRY_DELAYS_MS[0])
      : lateRetryDelay(run);
  return { kind: "retry", at: later(run.clock, Math.max(backoff, known?.retryAfterMs ?? 0)), error: message };
}

function lateRetryDelay(run: Run): number {
  if (run.scheduledMs === null) return LATE_RETRY_MIN_MS;
  const late = run.clock().getTime() - run.scheduledMs;
  return Math.min(LATE_RETRY_MAX_MS, Math.max(LATE_RETRY_MIN_MS, late));
}

export async function runPublishJob(
  job: JobRecord<"publish_post">,
  now: Date,
  deps: PublishDeps = {},
): Promise<JobOutcome> {
  const clock = deps.now ?? (() => new Date());
  const startedMs = Date.now();
  const elapsed = deps.elapsed ?? (() => Date.now() - startedMs);
  const { draftId, revision } = job.payload;
  const brandId = job.brandId;

  // 1. The draft must still be this revision, scheduled, and due.
  const draft = await getDraft(brandId, draftId);
  if (!draft || draft.revision !== revision || draft.status !== "scheduled") return DONE;
  const scheduledMs = timeOf(draft.scheduledAt);
  if (scheduledMs !== null && scheduledMs > now.getTime() + EARLY_MS) {
    return { kind: "reschedule", at: new Date(scheduledMs) };
  }
  // A revision in progress either bumps the revision (this job then no-ops) or
  // clears the marker (the original publishes).
  const revisionMs = timeOf(draft.revisionRequestedAt);
  if (revisionMs !== null && now.getTime() - revisionMs < REVISION_FRESH_MS) {
    return { kind: "reschedule", at: new Date(now.getTime() + REVISION_WAIT_MS) };
  }

  const run: Run = {
    brandId,
    draft,
    label: PLATFORMS[draft.platform].label,
    clock,
    scheduledMs,
    overdue: scheduledMs !== null && now.getTime() - scheduledMs > DAY_MS,
    account: null,
    publication: null,
    unresolved: false,
  };

  // 2. Claim. Every check that can fail the draft comes after this, so a run
  // that loses the claim changes nothing.
  if (!(await claimDraft(draft))) return afterLostClaim(draft, now);

  // 3. The publication row for this revision. One already sent only needs the
  // draft marked published, whatever the limit or the account says now.
  const publication = await openPublication({ brandId, draftId, revision, platform: draft.platform });
  run.publication = publication;
  if (publication.status === "sent") return completePublish(run, publication.parts);
  // Ambiguous, or a send began and the run died: check before sending again. A
  // fresh row, or one whose last part was recorded, is sending with 0 attempts.
  run.unresolved =
    publication.status === "ambiguous" || (publication.status === "sending" && publication.attempts > 0);

  // 4. The daily limit, unless this post already has parts out: it passed the
  // limit when it started, and stopping now would leave half a thread.
  if (
    publication.parts.length === 0 &&
    (await countSentSince(brandId, new Date(now.getTime() - DAY_MS))) >= PUBLISHES_PER_DAY
  ) {
    return failDraft(run, PUBLISH_FAILURE.dailyLimit);
  }

  // 5. The account. A resume needs one too.
  const account = await getSocialAccount(brandId, draft.platform);
  const config = getSocialAppConfig(draft.platform);
  if (!account || account.status === "revoked" || !config) {
    return failDraft(run, PUBLISH_FAILURE.notConnected(run.label));
  }
  if (account.status !== "active") return failDraft(run, PUBLISH_FAILURE.reconnect(run.label));
  run.account = account;

  // 6. The access token.
  const provider = deps.provider ?? getProvider(draft.platform);
  let accessToken: string;
  try {
    accessToken = await getAccessToken(account, { now: clock(), provider, config, fetch: deps.fetch });
  } catch (error) {
    return settleError(run, error, publication.attempts, "token");
  }

  // 7. Images.
  const images = checkImages(draft.platform, await loadMediaAssets(brandId, draft.mediaIds));
  if (!images.ok) return failDraft(run, PUBLISH_FAILURE.image(images.reason));

  // 8. Parts. X and Threads post the thread; LinkedIn posts the whole text.
  const texts = draft.platform === "linkedin" ? [draft.text] : draft.posts;
  const parts = [...publication.parts];

  if (run.unresolved && parts.length < texts.length) {
    const index = parts.length;
    let check: CheckPartResult;
    try {
      check = await provider.checkPart({
        accessToken,
        account,
        text: texts[index] ?? "",
        partIndex: index,
        pendingRef: publication.pendingRef,
        since: publication.startedAt,
        fetch: deps.fetch,
      });
    } catch (error) {
      return settleError(run, error, publication.attempts, "check");
    }
    if (check.kind === "unknown") {
      // The owner checks the profile, so a Retry sends again.
      run.unresolved = false;
      return failDraft(run, PUBLISH_FAILURE.unknownOutcome(run.label));
    }
    if (check.kind === "published") {
      const part = { index, postId: check.postId, url: check.url };
      await recordPart(publication.id, part);
      parts.push(part);
    }
    run.unresolved = false;
  }

  let sentThisRun = 0;
  for (let index = parts.length; index < texts.length; index += 1) {
    if (sentThisRun > 0 && elapsed() > PART_TIME_BUDGET_MS) {
      await returnToScheduled(draft);
      return { kind: "retry", at: later(clock, RESUME_MS), error: "Paused a long thread to stay within the time budget." };
    }
    const attempts = await beginAttempt(publication.id);
    run.unresolved = true;
    let sent: { postId: string; url: string | null };
    try {
      sent = await provider.publishPart({
        accessToken,
        account,
        text: texts[index] ?? "",
        images: index === 0 ? images.images : [],
        replyToPostId: index === 0 ? null : (parts[index - 1]?.postId ?? null),
        onPendingRef: (ref) => setPendingRef(publication.id, ref),
        fetch: deps.fetch,
      });
    } catch (error) {
      return settleError(run, error, attempts, "send");
    }
    const part = { index, postId: sent.postId, url: sent.url };
    await recordPart(publication.id, part);
    run.unresolved = false;
    parts.push(part);
    sentThisRun += 1;
  }

  // 9. All parts are posted.
  return completePublish(run, parts);
}
