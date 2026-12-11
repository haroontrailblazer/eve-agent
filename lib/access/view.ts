import type { ViewerAccess } from "@/lib/access/types";

// Which waiting screen the shell shows, if any. Display only.
export function waitingScreenState(access: ViewerAccess | null): "pending" | "rejected" | null {
  return access?.state === "pending" || access?.state === "rejected" ? access.state : null;
}
