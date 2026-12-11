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

export const HEARTBEAT_STEPS: HeartbeatStep[] = [
  (now) => scheduleWaitingDrafts({ now }).then(() => undefined),
  requestDueWakes,
  recoverStuckPublishing,
  ensureUpkeepJobs,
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
