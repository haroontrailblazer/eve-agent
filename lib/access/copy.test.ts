import { describe, expect, it } from "vitest";
import {
  ACCESS_COPY,
  decisionToast,
  SIGN_IN_DESCRIPTION,
  SIGN_IN_TITLE,
  SWITCH_ACCOUNT_LABEL,
  switchAccountHint,
  waitingScreenCopy,
} from "@/lib/access/copy";

const email = "a@x.com";

describe("access copy", () => {
  it("words the waiting screen", () => {
    expect(waitingScreenCopy("pending", email)).toEqual({
      body: "You asked as a@x.com. Check back later.",
      title: "Your request is with the owner",
    });
    expect(waitingScreenCopy("rejected", email)).toEqual({
      body: "You asked as a@x.com.",
      title: "Your request wasn't approved",
    });
    expect(SWITCH_ACCOUNT_LABEL).toBe("Use a different Vercel account");
    expect(switchAccountHint(email)).toBe(
      "Sign out at vercel.com first. Otherwise Vercel signs you straight back in as a@x.com.",
    );
  });

  it("words the sign-in modal", () => {
    expect(SIGN_IN_TITLE).toBe("Sign in to harpy");
    expect(SIGN_IN_DESCRIPTION).toBe("New here? Signing in asks harpy's owner for access.");
  });

  it("uses no dashes or curly quotes", () => {
    const all = [
      ...Object.values(waitingScreenCopy("pending", email)),
      ...Object.values(waitingScreenCopy("rejected", email)),
      SWITCH_ACCOUNT_LABEL,
      switchAccountHint(email),
      SIGN_IN_TITLE,
      SIGN_IN_DESCRIPTION,
    ];

    for (const text of all) expect(text).not.toMatch(/[–—‘’“”]/);
  });
});

describe("access page copy", () => {
  it("has the page description and empty lines", () => {
    expect(ACCESS_COPY.pageDescription).toBe(
      "Everyone who signed in to ask for access. Each person you approve gets their own private brand.",
    );
    expect(ACCESS_COPY.empty).toEqual({
      approved: "No one else has access yet.",
      rejected: "No rejected requests.",
      waiting: "No one is waiting.",
    });
  });

  it("words each decision toast", () => {
    expect(decisionToast("approve", "Ada")).toBe("Ada can use harpy now.");
    expect(decisionToast("reject", "Ada")).toBe("Ada's request was rejected.");
    expect(decisionToast("remove", "Ada")).toBe("Ada no longer has access.");
  });
});
