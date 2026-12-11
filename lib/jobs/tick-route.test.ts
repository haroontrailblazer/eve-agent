import { beforeEach, describe, expect, it, vi } from "vitest";

const handleTick = vi.hoisted(() => vi.fn());
vi.mock("@/lib/jobs/tick", () => ({ handleTick }));

import { POST } from "@/app/jobs/tick/route";

describe("POST /jobs/tick", () => {
  beforeEach(() => handleTick.mockReset());

  it("returns what handleTick returns for the same request", async () => {
    const response = new Response("ok", { status: 202 });
    handleTick.mockResolvedValue(response);
    const request = new Request("https://example.com/jobs/tick", { method: "POST", body: "{}" });

    const result = await POST(request);

    expect(handleTick).toHaveBeenCalledTimes(1);
    expect(handleTick).toHaveBeenCalledWith(request);
    expect(result).toBe(response);
  });
});
