import type { ScheduleOutcome } from "@/lib/publish/schedule";
import { formatLocalTime } from "@/lib/studio/view-model";

// What the owner hears after approving, retrying or rescheduling a draft.
export function scheduleMessage(outcome: ScheduleOutcome, label: string, timezone: string): string {
  switch (outcome.kind) {
    case "scheduled":
      return outcome.now
        ? `Publishing the ${label} post now. I'll send the link when it's live.`
        : `Scheduled the ${label} post for ${formatLocalTime(outcome.at, timezone)}.`;
    case "waiting_for_account":
      return `Approved. Connect ${label} on the Channels page and I'll schedule it.`;
    case "not_schedulable":
      return "That draft changed. Showing the latest.";
  }
}
