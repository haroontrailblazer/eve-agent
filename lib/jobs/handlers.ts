import { isBrandOwnerApproved } from "@/lib/access/status";
import type { JobHandler, JobHandlers, JobKind } from "@/lib/jobs/types";
import { notifyFailedJob, notifyPublishedJob, notifyReconnectJob } from "@/lib/notify/publishing";
import { runPublishJob } from "@/lib/publish/run";
import { runTokenUpkeep } from "@/lib/social/upkeep";

export const HELD_JOB_DELAY_MS = 3_600_000;

// A job of a brand whose owner isn't approved is pushed back an hour without
// running, so a removed person's brand goes quiet and resumes if access returns.
export function holdJobsForInactiveBrands(
  handlers: JobHandlers,
  isBrandActive: (brandId: string) => Promise<boolean>,
): JobHandlers {
  const wrapped: Record<string, unknown> = {};

  for (const kind of Object.keys(handlers) as JobKind[]) {
    const inner = handlers[kind] as JobHandler<JobKind> | undefined;

    if (!inner) continue;

    wrapped[kind] = (async (job, now) => {
      if (!(await isBrandActive(job.brandId))) {
        return { kind: "reschedule", at: new Date(now.getTime() + HELD_JOB_DELAY_MS) };
      }

      return inner(job, now);
    }) satisfies JobHandler<JobKind>;
  }

  return wrapped as JobHandlers;
}

const BASE_JOB_HANDLERS: JobHandlers = {
  publish_post: runPublishJob,
  notify_published: notifyPublishedJob,
  notify_failed: notifyFailedJob,
  notify_reconnect: notifyReconnectJob,
  token_upkeep: runTokenUpkeep,
};

export const JOB_HANDLERS: JobHandlers = holdJobsForInactiveBrands(
  BASE_JOB_HANDLERS,
  isBrandOwnerApproved,
);
