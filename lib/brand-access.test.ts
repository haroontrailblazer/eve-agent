import { afterEach, describe, expect, it, vi } from "vitest";
import { isApproved } from "@/lib/access/status";
import { BrandAccessError, getBrandIdForUser } from "@/lib/brand-access";
import { addBrandMember, ensureOwnerBrand, findBrandIdForMember, findUserIdByEmail } from "@/lib/db/brands";

vi.mock("@/lib/access/status", () => ({ isApproved: vi.fn(async () => true) }));
vi.mock("@/lib/db/brands", () => ({
  addBrandMember: vi.fn(async () => undefined),
  ensureOwnerBrand: vi.fn(async (ownerUserId: string) => ({ id: `brand-of-${ownerUserId}` })),
  findBrandIdForMember: vi.fn(async () => null),
  findUserIdByEmail: vi.fn(async () => null),
  isBrandMember: vi.fn(async () => false),
}));

// The cache is per user id and lives for the whole module, so each test uses
// its own ids.
let counter = 0;
function nextUser(email = "member@x.com") {
  counter += 1;
  return { id: `u-${counter}`, email };
}

afterEach(() => {
  // Back to the factory implementations above, with no recorded calls.
  vi.resetAllMocks();
  vi.useRealTimers();
});

describe("getBrandIdForUser", () => {
  it("uses the brand the user is already a member of", async () => {
    vi.mocked(findBrandIdForMember).mockResolvedValueOnce("b1");

    await expect(getBrandIdForUser(nextUser())).resolves.toBe("b1");
    expect(ensureOwnerBrand).not.toHaveBeenCalled();
  });

  it("gives an approved person with no membership their own brand, never the owner's", async () => {
    const person = nextUser("new@x.com");

    await expect(getBrandIdForUser(person)).resolves.toBe(`brand-of-${person.id}`);
    expect(ensureOwnerBrand).toHaveBeenCalledWith(person.id);
    expect(addBrandMember).not.toHaveBeenCalled();
    expect(findUserIdByEmail).not.toHaveBeenCalled();
  });

  it("rejects a pending user without creating anything", async () => {
    vi.mocked(isApproved).mockResolvedValue(false);

    const error = await getBrandIdForUser(nextUser()).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(BrandAccessError);
    expect((error as BrandAccessError).code).toBe("not_allowed");
    expect((error as BrandAccessError).message).toBe("This account doesn't have access to harpy.");
    expect(ensureOwnerBrand).not.toHaveBeenCalled();
  });

  it("refuses a removed user whose brand id is cached", async () => {
    const person = nextUser();
    vi.mocked(findBrandIdForMember).mockResolvedValue("b1");

    await expect(getBrandIdForUser(person)).resolves.toBe("b1");
    vi.mocked(isApproved).mockResolvedValue(false);
    await expect(getBrandIdForUser(person)).rejects.toBeInstanceOf(BrandAccessError);
  });

  it("caches the brand per user for five minutes", async () => {
    vi.useFakeTimers({ now: new Date("2026-10-22T00:00:00Z") });
    const member = nextUser();
    vi.mocked(findBrandIdForMember).mockResolvedValue("b1");

    await getBrandIdForUser(member);
    vi.setSystemTime(new Date("2026-10-22T00:04:59Z"));
    await expect(getBrandIdForUser(member)).resolves.toBe("b1");
    expect(findBrandIdForMember).toHaveBeenCalledTimes(1);

    vi.setSystemTime(new Date("2026-10-22T00:05:01Z"));
    await getBrandIdForUser(member);
    expect(findBrandIdForMember).toHaveBeenCalledTimes(2);
  });

  it("does not cache a denial", async () => {
    const member = nextUser();
    vi.mocked(isApproved).mockResolvedValueOnce(false);

    await expect(getBrandIdForUser(member)).rejects.toBeInstanceOf(BrandAccessError);
    await expect(getBrandIdForUser(member)).resolves.toBe(`brand-of-${member.id}`);
  });
});
