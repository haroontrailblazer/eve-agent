import { describe, expect, it } from "vitest";
import type { LocalWriterPrefs } from "@/lib/local-writer/prefs";
import {
  ideaDisplay,
  localTargetLine,
  resolveWriter,
  writerMode,
  type LocalIdeaRun,
} from "@/lib/studio/local-writer-view";

const FAILURE = "Your local writer stopped responding. Check that Ollama is running, then try again.";
const prefs = (overrides: Partial<LocalWriterPrefs> = {}): LocalWriterPrefs => ({
  model: "gemma4:e4b",
  useLocal: null,
  ready: false,
  ...overrides,
});

describe("resolveWriter", () => {
  it("waits for the stored prefs", () => {
    expect(resolveWriter(null, false)).toBeNull();
  });

  it("follows a saved choice, for the owner too", () => {
    expect(resolveWriter(prefs({ useLocal: true }), true)).toBe("local");
    expect(resolveWriter(prefs({ useLocal: false, ready: true }), false)).toBe("cloud");
    expect(resolveWriter(prefs({ useLocal: true }), null)).toBe("local");
  });

  it("uses the cloud when the local writer isn't ready and nothing was chosen", () => {
    expect(resolveWriter(prefs(), null)).toBe("cloud");
    expect(resolveWriter(prefs(), false)).toBe("cloud");
  });

  it("needs to know the owner when the local writer is ready and nothing was chosen", () => {
    expect(resolveWriter(prefs({ ready: true }), null)).toBeNull();
    expect(resolveWriter(prefs({ ready: true }), true)).toBe("cloud");
    expect(resolveWriter(prefs({ ready: true }), false)).toBe("local");
  });
});

describe("writerMode", () => {
  it("is loading until the writer is known", () => {
    expect(writerMode(null, null)).toBe("loading");
  });

  it("is cloud whatever the local status", () => {
    expect(writerMode("cloud", null)).toBe("cloud");
    expect(writerMode("cloud", { state: "unreachable" })).toBe("cloud");
  });

  it("waits for the first status check on this computer", () => {
    expect(writerMode("local", null)).toBe("loading");
  });

  it("runs locally only when the model is ready, and asks for setup otherwise", () => {
    expect(writerMode("local", { state: "ready", version: "0.12", model: "gemma4:e4b" })).toBe("local");
    expect(writerMode("local", { state: "no_model", version: "0.12" })).toBe("setup");
    expect(writerMode("local", { state: "unreachable" })).toBe("setup");
  });
});

const run = (overrides: Partial<LocalIdeaRun> = {}): LocalIdeaRun => ({
  active: false,
  failure: null,
  targets: [
    { key: "x", label: "X post", state: { phase: "saved" } },
    { key: "linkedin", label: "LinkedIn post", state: { phase: "saved" } },
  ],
  ...overrides,
});

describe("ideaDisplay", () => {
  it("shows the snapshot phase when there is no local run", () => {
    expect(ideaDisplay("drafting", undefined)).toEqual({ kind: "drafting" });
    expect(ideaDisplay("stalled", undefined)).toEqual({ kind: "stalled" });
    expect(ideaDisplay("ready", undefined)).toEqual({ kind: "ready" });
  });

  it("shows an active local run over the snapshot's stalled phase", () => {
    // A run of several targets can outlast the 10 minutes after which the
    // snapshot calls the idea stalled.
    const active = run({
      active: true,
      targets: [
        { key: "x", label: "X post", state: { phase: "saved" } },
        { key: "linkedin", label: "LinkedIn post", state: { phase: "writing" } },
      ],
    });
    expect(ideaDisplay("stalled", active)).toEqual({ kind: "local", run: active, canRetry: false });
    expect(ideaDisplay("drafting", active)).toEqual({ kind: "local", run: active, canRetry: false });
    expect(ideaDisplay("ready", active)).toEqual({ kind: "local", run: active, canRetry: false });
  });

  it("keeps an active run's own failures without a Retry until the run ends", () => {
    const active = run({
      active: true,
      targets: [
        { key: "x", label: "X post", state: { phase: "failed", message: FAILURE } },
        { key: "linkedin", label: "LinkedIn post", state: { phase: "waiting" } },
      ],
    });
    expect(ideaDisplay("stalled", active)).toEqual({ kind: "local", run: active, canRetry: false });
  });

  it("offers Retry once a run ends with a failed target and the idea still misses drafts", () => {
    const failed = run({
      targets: [
        { key: "x", label: "X post", state: { phase: "saved" } },
        { key: "linkedin", label: "LinkedIn post", state: { phase: "failed", message: FAILURE } },
      ],
    });
    expect(ideaDisplay("drafting", failed)).toEqual({ kind: "local", run: failed, canRetry: true });
    expect(ideaDisplay("stalled", failed)).toEqual({ kind: "local", run: failed, canRetry: true });
  });

  it("offers Retry when the run couldn't start", () => {
    const refused = run({ targets: [], failure: "That idea is gone." });
    expect(ideaDisplay("drafting", refused)).toEqual({ kind: "local", run: refused, canRetry: true });
  });

  it("hands back to the snapshot once a run has ended", () => {
    expect(ideaDisplay("ready", run())).toEqual({ kind: "ready" });
    expect(ideaDisplay("drafting", run())).toEqual({ kind: "drafting" });
    expect(ideaDisplay("stalled", run())).toEqual({ kind: "stalled" });
    // The drafts arrived some other way.
    const failed = run({ targets: [{ key: "x", label: "X post", state: { phase: "failed", message: FAILURE } }] });
    expect(ideaDisplay("ready", failed)).toEqual({ kind: "ready" });
  });
});

describe("localTargetLine", () => {
  it("says where each target is", () => {
    expect(localTargetLine("X post", { phase: "waiting" })).toBe("Waiting to write X post");
    expect(localTargetLine("X post", { phase: "writing" })).toBe("Writing X post on this computer");
    expect(localTargetLine("X post", { phase: "checking" })).toBe("Checking X post");
    expect(localTargetLine("X post", { phase: "repairing" })).toBe("Fixing X post on this computer");
    expect(localTargetLine("reel script", { phase: "saved" })).toBe("Reel script saved");
    expect(localTargetLine("LinkedIn post", { phase: "failed", message: FAILURE })).toBe(`LinkedIn post: ${FAILURE}`);
  });
});
