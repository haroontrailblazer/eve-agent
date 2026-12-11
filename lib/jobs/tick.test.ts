import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/jobs/store", () => ({
  listJobsNeedingWake: vi.fn(),
  markWakeRequested: vi.fn(),
  claimDueJobs: vi.fn(),
  completeJob: vi.fn(),
  releaseJob: vi.fn(),
  failJob: vi.fn(),
}));

const { handleTick } = await import("@/lib/jobs/tick");
const { runHeartbeat, HEARTBEAT_STEPS } = await import("@/lib/jobs/heartbeat");

function req(headers: Record<string, string> = {}) {
  return new Request("https://eve-harpy.vercel.app/jobs/tick", { method: "POST", body: "{}", headers });
}

function deps(env: Record<string, string>, verified = false) {
  const calls: string[] = [];
  return {
    calls,
    deps: {
      env,
      verify: vi.fn().mockResolvedValue(verified),
      heartbeat: vi.fn(async () => {
        calls.push("heartbeat");
      }),
      run: vi.fn(async () => {
        calls.push("run");
        return { ran: 2, retried: 0, failed: 0 };
      }),
      now: () => new Date("2026-12-11T10:00:00.000Z"),
    },
  };
}

describe("handleTick", () => {
  it("rejects an unsigned request in production", async () => {
    const { deps: d, calls } = deps({ NODE_ENV: "production" });
    const res = await handleTick(req({ "x-harpy-dev-tick": "1" }), d);
    expect(res.status).toBe(401);
    expect(calls).toEqual([]);
  });

  it("runs heartbeat, jobs, heartbeat for the dev header outside production", async () => {
    const { deps: d, calls } = deps({ NODE_ENV: "test" });
    const res = await handleTick(req({ "x-harpy-dev-tick": "1" }), d);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ran: 2, retried: 0, failed: 0 });
    expect(calls).toEqual(["heartbeat", "run", "heartbeat"]);
  });

  it("runs on a valid signature in production", async () => {
    const { deps: d, calls } = deps({ NODE_ENV: "production" }, true);
    const res = await handleTick(req({ "upstash-signature": "sig" }), d);
    expect(res.status).toBe(200);
    expect(d.verify).toHaveBeenCalledWith(expect.objectContaining({ signature: "sig", body: "{}" }));
    expect(calls).toEqual(["heartbeat", "run", "heartbeat"]);
  });
});

describe("runHeartbeat", () => {
  it("swallows a throwing step and continues", async () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    const ran = vi.fn();
    HEARTBEAT_STEPS.length = 0;
    HEARTBEAT_STEPS.push(
      async () => {
        throw new Error("boom");
      },
      async () => ran(),
    );
    await expect(runHeartbeat(new Date())).resolves.toBeUndefined();
    expect(ran).toHaveBeenCalled();
    spy.mockRestore();
  });

  it("a failing heartbeat still lets jobs run through handleTick", async () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    const run = vi.fn().mockResolvedValue({ ran: 1, retried: 0, failed: 0 });
    HEARTBEAT_STEPS.length = 0;
    HEARTBEAT_STEPS.push(async () => {
      throw new Error("boom");
    });
    const res = await handleTick(req({ "x-harpy-dev-tick": "1" }), {
      env: { NODE_ENV: "test" },
      run,
    });
    expect(res.status).toBe(200);
    expect(run).toHaveBeenCalled();
    spy.mockRestore();
  });
});
