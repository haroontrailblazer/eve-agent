import type { DraftStatus } from "@/lib/draft-status";
import type { DraftState } from "@/lib/drafts/types";

export type ReviewAction = "approve" | "skip" | "restore" | "edit" | "retry";

// Why an edit or revision of a partly posted thread is refused, on the web and
// on WhatsApp. A new revision would post the live parts again.
export const PARTLY_POSTED_MESSAGE = "Part of this thread is already live. Tap Retry to finish it, or Skip it.";

export const ACTION_FROM_STATES: Readonly<Record<ReviewAction, readonly DraftState[]>> = {
  approve: ["pending_review"],
  skip: ["pending_review", "approved", "scheduled", "failed"],
  restore: ["skipped"],
  edit: ["pending_review", "approved", "scheduled", "failed"],
  retry: ["failed"],
};

const STATE_AFTER: Readonly<Record<ReviewAction, DraftState>> = {
  approve: "approved",
  skip: "skipped",
  restore: "pending_review",
  edit: "pending_review",
  retry: "scheduled",
};

export function canApply(action: ReviewAction, state: DraftState): boolean {
  return ACTION_FROM_STATES[action].includes(state);
}

export function stateAfter(action: ReviewAction): DraftState {
  return STATE_AFTER[action];
}

export function toDisplayStatus(state: DraftState): DraftStatus {
  switch (state) {
    case "pending_review":
      return "needs_review";
    case "approved":
      return "approved";
    case "scheduled":
    case "publishing":
      return "scheduled";
    case "published":
      return "posted";
    case "failed":
      return "failed";
    case "skipped":
      return "skipped";
  }
}
