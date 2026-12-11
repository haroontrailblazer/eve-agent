import type {
  AccessDecision,
  AccessRequestRow,
  AccessStatus,
  ViewerAccess,
} from "@/lib/access/types";
import { relativeAge } from "@/lib/studio/view-model";

// Which waiting screen the shell shows, if any. Display only.
export function waitingScreenState(access: ViewerAccess | null): "pending" | "rejected" | null {
  return access?.state === "pending" || access?.state === "rejected" ? access.state : null;
}

export type AccessGroups = {
  readonly waiting: AccessRequestRow[];
  readonly approved: AccessRequestRow[];
  readonly rejected: AccessRequestRow[];
};

function decidedOrRequested(row: AccessRequestRow): number {
  return new Date(row.decidedAt ?? row.requestedAt).getTime();
}

export function groupAccessRequests(rows: readonly AccessRequestRow[]): AccessGroups {
  const waiting = rows
    .filter((row) => row.status === "pending")
    .sort((a, b) => new Date(b.requestedAt).getTime() - new Date(a.requestedAt).getTime());
  const byDecision = (status: AccessStatus) =>
    rows.filter((row) => row.status === status).sort((a, b) => decidedOrRequested(b) - decidedOrRequested(a));

  return { approved: byDecision("approved"), rejected: byDecision("rejected"), waiting };
}

export function accessDecisionsFor(status: AccessStatus): readonly AccessDecision[] {
  if (status === "pending") return ["approve", "reject"];
  if (status === "approved") return ["remove"];
  return ["approve"];
}

export function accessRowTime(row: AccessRequestRow, now: Date): string {
  if (row.status === "pending") return `Asked ${relativeAge(row.requestedAt, now)}`;

  const verb = row.status === "approved" ? "Approved" : "Rejected";

  return `${verb} ${relativeAge(row.decidedAt ?? row.requestedAt, now)}`;
}

export function accessDisplayName(row: AccessRequestRow): string {
  return row.name.trim() || row.email;
}
