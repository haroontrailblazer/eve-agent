"use server";

import { decideAccessForOwner, listAccessForOwner } from "@/lib/access/admin";
import { ACCESS_COPY } from "@/lib/access/copy";
import type { AccessDecision, AccessRequestRow, AccessStatus } from "@/lib/access/types";
import { getServerViewer } from "@/lib/session";

const DECISIONS: readonly string[] = ["approve", "reject", "remove"];

export async function listAccessRequestsAction(): Promise<
  { readonly ok: true; readonly requests: AccessRequestRow[] } | { readonly ok: false; readonly message: string }
> {
  try {
    return await listAccessForOwner(await getServerViewer());
  } catch (error) {
    console.error("Could not list access requests", error);
    return { message: ACCESS_COPY.failed, ok: false };
  }
}

export async function decideAccessAction(input: {
  userId: string;
  decision: AccessDecision;
}): Promise<
  { readonly ok: true; readonly status: AccessStatus } | { readonly ok: false; readonly message: string }
> {
  if (
    !input ||
    typeof input.userId !== "string" ||
    input.userId.length === 0 ||
    !DECISIONS.includes(input.decision)
  ) {
    return { message: ACCESS_COPY.failed, ok: false };
  }

  try {
    return await decideAccessForOwner(await getServerViewer(), {
      decision: input.decision,
      userId: input.userId,
    });
  } catch (error) {
    console.error("Could not decide access", error);
    return { message: ACCESS_COPY.failed, ok: false };
  }
}
