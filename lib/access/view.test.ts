import { describe, expect, it } from "vitest";
import { waitingScreenState } from "@/lib/access/view";

describe("waitingScreenState", () => {
  it("is null with no access or signed out", () => {
    expect(waitingScreenState(null)).toBeNull();
    expect(waitingScreenState({ email: null, state: "signed-out" })).toBeNull();
  });

  it("maps pending and rejected to themselves", () => {
    expect(waitingScreenState({ email: "a@x.com", state: "pending" })).toBe("pending");
    expect(waitingScreenState({ email: "a@x.com", state: "rejected" })).toBe("rejected");
  });

  it("is null for approved", () => {
    expect(waitingScreenState({ email: "a@x.com", state: "approved" })).toBeNull();
  });
});
