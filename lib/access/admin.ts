import { ACCESS_COPY } from "@/lib/access/copy";
import { ACCESS_TRANSITIONS } from "@/lib/access/status";
import { listAccessRequests, setAccessStatus } from "@/lib/access/store";
import type { AccessDecision, AccessRequestRow, AccessStatus } from "@/lib/access/types";
import { isOwnerEmail } from "@/lib/allowlist";

export type AccessCaller = { readonly id: string; readonly email: string } | null;

function isOwner(caller: AccessCaller): caller is NonNullable<AccessCaller> {
  return caller !== null && isOwnerEmail(caller.email);
}

export async function listAccessForOwner(
  caller: AccessCaller,
): Promise<{ ok: true; requests: AccessRequestRow[] } | { ok: false; message: string }> {
  if (!isOwner(caller)) return { message: ACCESS_COPY.notOwner, ok: false };

  const requests = await listAccessRequests();

  return { ok: true, requests: requests.filter((request) => request.userId !== caller.id) };
}

export async function decideAccessForOwner(
  caller: AccessCaller,
  input: { userId: string; decision: AccessDecision },
): Promise<{ ok: true; status: AccessStatus } | { ok: false; message: string }> {
  if (!isOwner(caller)) return { message: ACCESS_COPY.notOwner, ok: false };
  if (input.userId === caller.id) return { message: ACCESS_COPY.self, ok: false };

  const { from, to } = ACCESS_TRANSITIONS[input.decision];
  const changed = await setAccessStatus({ decidedByUserId: caller.id, from, to, userId: input.userId });

  // The guarded update matched nothing: another decision landed first.
  if (!changed) return { message: ACCESS_COPY.stale, ok: false };

  return { ok: true, status: to };
}
