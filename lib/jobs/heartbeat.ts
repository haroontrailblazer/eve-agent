import { requestWake, WAKE_HORIZON_MS } from "@/lib/jobs/qstash";
import { listJobsNeedingWake } from "@/lib/jobs/store";
import { ensureUpkeepJobs } from "@/lib/social/upkeep";
import { recoverStuckPublishing, scheduleWaitingDrafts } from "@/lib/publish/schedule";

export type HeartbeatStep = (now: Date) => Promise<void>;

async function requestDueWakes(): Promise<void> {
  const jobs = await listJobsNeedingWake(WAKE_HORIZON_MS);
  for (const job of jobs) {
    try {
      await requestWake(job);
    } catch {
      console.error(`wake request failed id=${job.id}`);
    }
  }
}

// The steps that enqueue jobs run first, so requestDueWakes asks for their
// wakes on the same beat instead of the next one.
export const HEARTBEAT_STEPS: HeartbeatStep[] = [
  recoverStuckPublishing,
  (now) => scheduleWaitingDrafts({ now }).then(() => undefined),
  ensureUpkeepJobs,
  requestDueWakes,
];

export async function runHeartbeat(now: Date): Promise<void> {
  for (const step of HEARTBEAT_STEPS) {
    try {
      await step(now);
    } catch (error) {
      console.error(`heartbeat step failed: ${error instanceof Error ? error.message.slice(0, 200) : "unknown"}`);
    }
  }
}
