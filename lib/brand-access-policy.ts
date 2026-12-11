// Which brand a signed-in user works in. Pure: the caller looks up the inputs
// and carries out the decision (see lib/brand-access.ts).

export type BrandAccessDecision =
  | { readonly kind: "use-member-brand"; readonly brandId: string }
  | { readonly kind: "ensure-own-brand"; readonly userId: string }
  | { readonly kind: "deny"; readonly reason: "not_allowed" };

export function decideBrandAccess(input: {
  readonly userId: string;
  readonly approved: boolean;
  readonly memberBrandId: string | null;
}): BrandAccessDecision {
  if (!input.approved) {
    return { kind: "deny", reason: "not_allowed" };
  }

  if (input.memberBrandId) {
    return { kind: "use-member-brand", brandId: input.memberBrandId };
  }

  return { kind: "ensure-own-brand", userId: input.userId };
}
