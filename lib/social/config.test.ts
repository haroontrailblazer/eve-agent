import { describe, expect, it } from "vitest";
import { getSocialAppConfig, socialCallbackUrl } from "@/lib/social/config";

describe("social config", () => {
  it("reads and trims the env pair", () => {
    expect(getSocialAppConfig("x", { X_CLIENT_ID: " a ", X_CLIENT_SECRET: "b" })).toEqual({
      clientId: "a",
      clientSecret: "b",
    });
  });

  it("returns null when the secret is missing", () => {
    expect(getSocialAppConfig("x", { X_CLIENT_ID: "a" })).toBeNull();
    expect(getSocialAppConfig("linkedin", { LINKEDIN_CLIENT_ID: "a", LINKEDIN_CLIENT_SECRET: " " })).toBeNull();
  });

  it("reads threads and linkedin pairs", () => {
    expect(getSocialAppConfig("threads", { THREADS_APP_ID: "i", THREADS_APP_SECRET: "s" })).toEqual({
      clientId: "i",
      clientSecret: "s",
    });
    expect(getSocialAppConfig("linkedin", { LINKEDIN_CLIENT_ID: "i", LINKEDIN_CLIENT_SECRET: "s" })).toEqual({
      clientId: "i",
      clientSecret: "s",
    });
  });

  it("builds the callback url", () => {
    expect(socialCallbackUrl("threads", { BETTER_AUTH_URL: "https://eve-harpy.vercel.app" })).toBe(
      "https://eve-harpy.vercel.app/api/social/threads/callback",
    );
  });
});
