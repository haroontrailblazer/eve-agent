import { beforeEach, describe, expect, it, vi } from "vitest";

const calls: string[] = [];
const mocks = vi.hoisted(() => ({
  recoverStuckPublishing: vi.fn(),
  scheduleWaitingDrafts: vi.fn(),
  ensureUpkeepJobs: vi.fn(),
  listJobsNeedingWake: vi.fn(),
  requestWake: vi.fn(),
}));

vi.mock("@/lib/publish/schedule", () => ({
  recoverStuckPublishing: mocks.recoverStuckPublishing,
  scheduleWaitingDrafts: mocks.scheduleWaitingDrafts,
}));
vi.mock("@/lib/social/upkeep", () => ({ ensureUpkeepJobs: mocks.ensureUpkeepJobs }));
vi.mock("@/lib/jobs/store", () => ({ listJobsNeedingWake: mocks.listJobsNeedingWake }));
vi.mock("@/lib/jobs/qstash", () => ({ requestWake: mocks.requestWake, WAKE_HORIZON_MS: 600_000 }));

const { runHeartbeat } = await import("@/lib/jobs/heartbeat");

const NOW = new Date("2026-12-11T10:00:00.000Z");

beforeEach(() => {
  vi.resetAllMocks();
  calls.length = 0;
  mocks.recoverStuckPublishing.mockImplementation(async () => void calls.push("recover"));
  mocks.scheduleWaitingDrafts.mockImplementation(async () => {
    calls.push("waiting");
    return 0;
  });
  mocks.ensureUpkeepJobs.mockImplementation(async () => void calls.push("upkeep"));
  mocks.listJobsNeedingWake.mockImplementation(async () => {
    calls.push("wakes");
    return [{ id: "j1", nextRunAt: NOW }];
  });
  mocks.requestWake.mockResolvedValue(true);
});

describe("runHeartbeat", () => {
  it("enqueues every job it can before it requests wakes, so new jobs get theirs on the same beat", async () => {
    await runHeartbeat(NOW);
    expect(calls).toEqual(["recover", "waiting", "upkeep", "wakes"]);
    expect(mocks.recoverStuckPublishing).toHaveBeenCalledWith(NOW);
    expect(mocks.scheduleWaitingDrafts).toHaveBeenCalledWith({ now: NOW });
    expect(mocks.ensureUpkeepJobs).toHaveBeenCalledWith(NOW);
    expect(mocks.requestWake).toHaveBeenCalledWith({ id: "j1", nextRunAt: NOW });
  });
});
