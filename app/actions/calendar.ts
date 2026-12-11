"use server";

import { z } from "zod";
import { BrandAccessError, getBrandIdForUser } from "@/lib/brand-access";
import { listCalendarDrafts, listWaitingDrafts } from "@/lib/calendar/query";
import {
  buildWeek,
  localInputToIso,
  toWaitingItem,
  weekRange,
  weekStartFor,
  type CalendarDay,
  type CalendarItem,
} from "@/lib/calendar/view-model";
import { getBrandSettings } from "@/lib/db/brands";
import { getDraft } from "@/lib/drafts/store";
import { isJobsConfigured } from "@/lib/jobs/qstash";
import { PLATFORMS } from "@/lib/platforms";
import { scheduleMessage } from "@/lib/publish/copy";
import { rescheduleDraft, retryDraft } from "@/lib/publish/schedule";
import { reviewFailureMessage } from "@/lib/review";
import { getServerViewer } from "@/lib/session";
import { isValidTimeZone } from "@/lib/time-zone";

type Failure = { readonly ok: false; readonly message: string };

const SIGN_IN_MESSAGE = "Sign in with Vercel to continue.";
const CHANGED_MESSAGE = "That draft changed. Showing the latest.";

const weekInput = z.object({ weekStart: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional() });
const rescheduleInput = z.object({ draftId: z.string().min(1).max(100), local: z.string().min(1).max(40) });
const retryInput = z.object({ draftId: z.string().min(1).max(100), expectedRevision: z.number().int().min(1) });

async function context() {
  const viewer = await getServerViewer();
  if (!viewer) return { ok: false, message: SIGN_IN_MESSAGE } as const;

  try {
    const brandId = await getBrandIdForUser(viewer);
    const settings = await getBrandSettings(brandId);
    const timezone = settings && isValidTimeZone(settings.timezone) ? settings.timezone : "UTC";
    return { ok: true, brandId, timezone } as const;
  } catch (error) {
    if (error instanceof BrandAccessError) return { ok: false, message: error.message } as const;
    throw error;
  }
}

export async function getCalendarWeekAction(input: { weekStart?: string }): Promise<
  | {
      readonly ok: true;
      readonly timezone: string;
      readonly weekStart: string;
      readonly days: CalendarDay[];
      readonly waiting: CalendarItem[];
      readonly jobsConfigured: boolean;
    }
  | Failure
> {
  const ctx = await context();
  if (!ctx.ok) return ctx;

  const parsed = weekInput.safeParse(input);
  if (!parsed.success) return { ok: false, message: "That week is not valid." };

  const weekStart = parsed.data.weekStart ?? weekStartFor(new Date(), ctx.timezone);
  let range: { from: Date; to: Date };
  try {
    range = weekRange(weekStart, ctx.timezone);
  } catch {
    return { ok: false, message: "That week is not valid." };
  }

  const [drafts, waiting] = await Promise.all([
    listCalendarDrafts(ctx.brandId, range),
    listWaitingDrafts(ctx.brandId),
  ]);

  return {
    ok: true,
    timezone: ctx.timezone,
    weekStart,
    days: buildWeek({ weekStart, timezone: ctx.timezone, drafts }).days,
    waiting: waiting.map(toWaitingItem),
    jobsConfigured: isJobsConfigured(),
  };
}

export async function rescheduleDraftAction(input: {
  draftId: string;
  local: string;
}): Promise<{ ok: true; message: string } | Failure> {
  const ctx = await context();
  if (!ctx.ok) return ctx;

  const parsed = rescheduleInput.safeParse(input);
  if (!parsed.success) return { ok: false, message: "That request is not valid." };

  const iso = localInputToIso(parsed.data.local, ctx.timezone);
  if (!iso) return { ok: false, message: "Pick a valid date and time." };

  const result = await rescheduleDraft({
    brandId: ctx.brandId,
    draftId: parsed.data.draftId,
    scheduledAt: iso,
    now: new Date(),
  });
  if (!result.ok) return { ok: false, message: result.message };
  if (result.schedule.kind === "not_schedulable") return { ok: false, message: CHANGED_MESSAGE };

  const current = await getDraft(ctx.brandId, parsed.data.draftId);
  const label = current ? PLATFORMS[current.platform].label : "social";
  return { ok: true, message: scheduleMessage(result.schedule, label, ctx.timezone) };
}

export async function retryDraftAction(input: {
  draftId: string;
  expectedRevision: number;
}): Promise<{ ok: true; message: string } | Failure> {
  const ctx = await context();
  if (!ctx.ok) return ctx;

  const parsed = retryInput.safeParse(input);
  if (!parsed.success) return { ok: false, message: "That request is not valid." };

  const { review, schedule } = await retryDraft({
    brandId: ctx.brandId,
    draftId: parsed.data.draftId,
    expectedRevision: parsed.data.expectedRevision,
    now: new Date(),
  });
  if (!review.ok) return { ok: false, message: reviewFailureMessage(review.reason) };
  if (!schedule) return { ok: false, message: CHANGED_MESSAGE };
  if (schedule.kind === "not_schedulable") return { ok: false, message: CHANGED_MESSAGE };

  return { ok: true, message: scheduleMessage(schedule, PLATFORMS[review.draft.platform].label, ctx.timezone) };
}
