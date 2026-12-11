import type { JobHandlers } from "@/lib/jobs/types";
import { notifyFailedJob, notifyPublishedJob, notifyReconnectJob } from "@/lib/notify/publishing";
import { runPublishJob } from "@/lib/publish/run";
import { runTokenUpkeep } from "@/lib/social/upkeep";

export const JOB_HANDLERS: JobHandlers = {
  publish_post: runPublishJob,
  notify_published: notifyPublishedJob,
  notify_failed: notifyFailedJob,
  notify_reconnect: notifyReconnectJob,
  token_upkeep: runTokenUpkeep,
};
