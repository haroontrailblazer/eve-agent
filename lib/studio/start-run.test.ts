import { ClientError } from "eve/client";
import { describe, expect, it } from "vitest";
import { CAP_COPY } from "@/lib/caps/limits";
import { dailyCapRefusal } from "@/lib/studio/start-run";

const body = (code: string, error: string) => JSON.stringify({ code, error, ok: false });

describe("dailyCapRefusal", () => {
  it("turns eve auth's daily cap refusal into the cloud-turn cap copy", () => {
    const error = new ClientError(403, body("daily_cap", CAP_COPY.cloudTurns), { "content-type": "application/json" });

    expect(dailyCapRefusal(error)).toEqual({ code: "daily_cap", message: CAP_COPY.cloudTurns });
  });

  it("is null for any other failure", () => {
    expect(dailyCapRefusal(new ClientError(403, body("rate_limited", "Too many requests.")))).toBeNull();
    expect(dailyCapRefusal(new ClientError(500, "boom"))).toBeNull();
    expect(dailyCapRefusal(new Error("daily_cap"))).toBeNull();
    expect(dailyCapRefusal({ code: "daily_cap" })).toBeNull();
  });
});
