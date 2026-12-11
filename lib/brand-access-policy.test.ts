import { describe, expect, it } from "vitest";
import { decideBrandAccess } from "@/lib/brand-access-policy";

describe("decideBrandAccess", () => {
  it("denies a person who is not approved, even with a membership", () => {
    expect(decideBrandAccess({ userId: "u1", approved: false, memberBrandId: "b1" })).toEqual({
      kind: "deny",
      reason: "not_allowed",
    });
  });

  it("uses the brand an approved person is a member of", () => {
    expect(decideBrandAccess({ userId: "u1", approved: true, memberBrandId: "b1" })).toEqual({
      kind: "use-member-brand",
      brandId: "b1",
    });
  });

  it.each(["u-owner", "u-new"])("gives approved %s with no membership their own brand", (userId) => {
    expect(decideBrandAccess({ userId, approved: true, memberBrandId: null })).toEqual({
      kind: "ensure-own-brand",
      userId,
    });
  });
});
