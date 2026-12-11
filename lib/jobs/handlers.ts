import type { JobHandlers } from "@/lib/jobs/types";
import { runPublishJob } from "@/lib/publish/run";

// Tasks 12 and 13 add their handlers here.
export const JOB_HANDLERS: JobHandlers = {
  publish_post: runPublishJob,
};
