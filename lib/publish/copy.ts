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

// Why a draft wasn't published: stored in draft.error and shown to the owner.
export const PUBLISH_FAILURE = {
  notConnected: (label: string) => `${label} isn't connected. Connect it on the Channels page, then tap Retry.`,
  reconnect: (label: string) => `harpy lost access to ${label}. Sign in again on the Channels page, then tap Retry.`,
  dailyLimit: "harpy posts at most 25 times a day. Tap Retry tomorrow.",
  image: (reason: string) => `The image can't be posted: ${reason}.`,
  unknownOutcome: (label: string) => `${label} didn't confirm the post. Check your profile before you tap Retry.`,
  generic: (label: string, detail: string) => `${label} said: ${detail}`,
} as const;
