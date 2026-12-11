import { describe, expect, it } from "vitest";
import {
  getOwnerEmail,
  isOwnerEmail,
  isPreApprovedEmail,
} from "@/lib/allowlist";

const env = {
  HARPY_OWNER_EMAIL: "o@x.com",
  HARPY_ALLOWED_EMAILS: " A@x.com, ,b@x.com,o@x.com ",
};

describe("getOwnerEmail", () => {
  it("trims and lowercases HARPY_OWNER_EMAIL", () => {
    expect(getOwnerEmail({ HARPY_OWNER_EMAIL: "  Owner@Example.com " })).toBe("owner@example.com");
  });

  it("is null when HARPY_OWNER_EMAIL is unset", () => {
    expect(getOwnerEmail({})).toBeNull();
  });

  it("is null when HARPY_OWNER_EMAIL is blank", () => {
    expect(getOwnerEmail({ HARPY_OWNER_EMAIL: "   " })).toBeNull();
  });

  it("reads process.env by default", () => {
    process.env.HARPY_OWNER_EMAIL = " Env@Example.com";
    try {
      expect(getOwnerEmail()).toBe("env@example.com");
    } finally {
      delete process.env.HARPY_OWNER_EMAIL;
    }
  });
});

describe("isOwnerEmail", () => {
  it("matches after trimming and lowercasing on both sides", () => {
    expect(isOwnerEmail(" Owner@X.com ", { HARPY_OWNER_EMAIL: "owner@x.com" })).toBe(true);
    expect(isOwnerEmail("owner@x.com", { HARPY_OWNER_EMAIL: " OWNER@x.com " })).toBe(true);
  });

  it("is false for a missing email or an unset owner", () => {
    expect(isOwnerEmail(null, { HARPY_OWNER_EMAIL: "owner@x.com" })).toBe(false);
    expect(isOwnerEmail("owner@x.com", {})).toBe(false);
  });
});

describe("isPreApprovedEmail", () => {
  it("checks HARPY_ALLOWED_EMAILS in any case", () => {
    expect(isPreApprovedEmail("A@x.com", { HARPY_ALLOWED_EMAILS: " a@x.com, ,b@x.com" })).toBe(true);
  });

  it("does not count the owner unless listed", () => {
    expect(isPreApprovedEmail("o@x.com", { HARPY_OWNER_EMAIL: "o@x.com" })).toBe(false);
  });
});
