import { createAccessRow, findAccessStatus } from "@/lib/access/store";
import type { AccessDecision, AccessStatus, AccessUser } from "@/lib/access/types";
import { findBrandOwner } from "@/lib/db/brands";
import { type Env, isOwnerEmail, isPreApprovedEmail } from "@/lib/allowlist";

export const ACCESS_TRANSITIONS: Readonly<
  Record<AccessDecision, { readonly from: readonly AccessStatus[]; readonly to: AccessStatus }>
> = {
  approve: { from: ["pending", "rejected"], to: "approved" },
  reject: { from: ["pending"], to: "rejected" },
  remove: { from: ["approved"], to: "rejected" },
};

// Only used when a person has no row yet. A stored row always wins after that.
export function startingAccessStatus(email: string, env: Env = process.env): "approved" | "pending" {
  return isPreApprovedEmail(email, env) ? "approved" : "pending";
}

export async function getAccessStatus(user: AccessUser): Promise<AccessStatus> {
  if (isOwnerEmail(user.email)) return "approved";

  const stored = await findAccessStatus(user.id);

  if (stored) return stored;

  return createAccessRow(user.id, startingAccessStatus(user.email));
}

export async function isApproved(user: AccessUser): Promise<boolean> {
  return (await getAccessStatus(user)) === "approved";
}

// False when the brand has no owner. Used to hold jobs of removed people.
export async function isBrandOwnerApproved(brandId: string): Promise<boolean> {
  const owner = await findBrandOwner(brandId);

  return owner ? isApproved(owner) : false;
}
