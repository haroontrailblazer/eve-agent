import { ForbiddenError } from "eve/channels/auth";
import { beforeEach, describe, expect, it, vi } from "vitest";

const getSession = vi.fn();
const getBrandIdForUser = vi.fn();

vi.mock("@/lib/auth", () => ({
  auth: { api: { getSession: (...args: unknown[]) => getSession(...args) } },
}));
vi.mock("@/lib/setup", () => ({ isAppConfigured: async () => true }));
vi.mock("@/lib/brand-access", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/brand-access")>()),
  getBrandIdForUser: (...args: unknown[]) => getBrandIdForUser(...args),
}));

import { BrandAccessError } from "@/lib/brand-access";
import { betterAuthEveAuth } from "@/lib/eve-auth";

const request = new Request("https://harpy.test/api/eve");

beforeEach(() => {
  getSession.mockReset().mockResolvedValue({ user: { email: "a@x.com", id: "u1", name: "A" } });
  getBrandIdForUser.mockReset().mockResolvedValue("b1");
});

describe("betterAuthEveAuth", () => {
  it("rejects with a forbidden error when the user is not approved", async () => {
    getBrandIdForUser.mockRejectedValue(new BrandAccessError("not_allowed"));

    const error = await Promise.resolve(betterAuthEveAuth?.(request)).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(ForbiddenError);
    const response = (error as ForbiddenError).response;
    expect(response.status).toBe(403);
    expect(await response.text()).toContain("not_allowed");
  });

  it("resolves an approved user with their brand", async () => {
    const result = await betterAuthEveAuth?.(request);

    expect(result?.attributes).toMatchObject({ brandId: "b1", channel: "web" });
  });

  it("resolves null without a session", async () => {
    getSession.mockResolvedValue(null);

    expect(await betterAuthEveAuth?.(request)).toBeNull();
  });
});
