import { isApproved } from "@/lib/access/status";
import { decideBrandAccess } from "@/lib/brand-access-policy";
import { ensureOwnerBrand, findBrandIdForMember } from "@/lib/db/brands";

type BrandAccessErrorCode = "not_allowed";

const BRAND_ACCESS_MESSAGES: Record<BrandAccessErrorCode, string> = {
  not_allowed: "This account doesn't have access to harpy.",
};

export class BrandAccessError extends Error {
  readonly code: BrandAccessErrorCode;

  constructor(code: BrandAccessErrorCode) {
    super(BRAND_ACCESS_MESSAGES[code]);
    this.name = "BrandAccessError";
    this.code = code;
  }
}

const CACHE_TTL_MS = 5 * 60 * 1000;
const brandIdCache = new Map<string, { readonly brandId: string; readonly expiresAt: number }>();

// The brand a signed-in user works in, creating their own brand on first use.
// Access status is checked on every call, before the cache, so a removed person
// is refused at once. Throws BrandAccessError when the user may not have a
// brand. Successful lookups are cached in-process for five minutes.
export async function getBrandIdForUser(user: {
  readonly id: string;
  readonly email: string;
}): Promise<string> {
  const approved = await isApproved(user);

  if (!approved) {
    throw new BrandAccessError("not_allowed");
  }

  const cached = brandIdCache.get(user.id);

  if (cached && cached.expiresAt > Date.now()) {
    return cached.brandId;
  }

  const memberBrandId = await findBrandIdForMember(user.id);
  const decision = decideBrandAccess({ userId: user.id, approved, memberBrandId });

  let brandId: string;

  switch (decision.kind) {
    case "deny":
      throw new BrandAccessError(decision.reason);
    case "use-member-brand":
      brandId = decision.brandId;
      break;
    case "ensure-own-brand":
      brandId = (await ensureOwnerBrand(decision.userId)).id;
      break;
  }

  brandIdCache.set(user.id, { brandId, expiresAt: Date.now() + CACHE_TTL_MS });

  return brandId;
}
