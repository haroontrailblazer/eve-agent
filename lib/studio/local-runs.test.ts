import { describe, expect, it, vi } from "vitest";
import type { LocalSubmitResult, LocalWriterJob } from "@/lib/local-writer/drafting";
import {
  localRunsReducer,
  NO_LOCAL_RUNS,
  reviseLocally,
  runIdeaLocally,
  type LocalRuns,
  type LocalRunsAction,
} from "@/lib/studio/local-runs";

const FAILURE = "Your local writer stopped responding. Check that Ollama is running, then try again.";
const STALE = "That draft changed. Showing the latest.";
const job = (targetKey: string, label: string): LocalWriterJob =>
  ({ targetKey, label, message: `write ${targetKey}`, schema: { type: "object" } }) as LocalWriterJob;

type AskInput = { readonly signal?: AbortSignal };
type AskResult = { ok: true; data: unknown; raw: string } | { ok: false; message: string };

// Like chatLocal: an aborted signal fails at once.
function askWith(answer: (input: AskInput) => AskResult | Promise<AskResult>) {
  return vi.fn(async (input: AskInput): Promise<AskResult> =>
    input.signal?.aborted ? { ok: false, message: FAILURE } : answer(input),
  );
}
const answered: AskResult = { ok: true, data: { posts: ["hi"] }, raw: '{"posts":["hi"]}' };

// The hook's state, driven only through the reducer, with every step logged.
function store(start: LocalRuns) {
  const log: string[] = [];
  const state = { runs: start, log };
  const dispatch = (action: LocalRunsAction) => {
    log.push(action.type);
    state.runs = localRunsReducer(state.runs, action);
  };
  return { state, dispatch };
}

const queued = (ideaId: string, jobs: readonly LocalWriterJob[]) =>
  localRunsReducer(NO_LOCAL_RUNS, { type: "idea_queued", ideaId, jobs });
const revising = (draftId: string) =>
  localRunsReducer(NO_LOCAL_RUNS, { type: "revision_queued", draftId, label: "X post" });

describe("localRunsReducer", () => {
  it("queues an idea's targets as waiting, then follows them", () => {
    let runs = queued("i1", [job("x", "X post"), job("linkedin", "LinkedIn post")]);
    expect(runs.ideas.i1).toEqual({
      active: true,
      failure: null,
      targets: [
        { key: "x", label: "X post", state: { phase: "waiting" } },
        { key: "linkedin", label: "LinkedIn post", state: { phase: "waiting" } },
      ],
    });

    runs = localRunsReducer(runs, { type: "idea_progress", ideaId: "i1", targetKey: "x", state: { phase: "saved" } });
    expect(runs.ideas.i1.targets.map((t) => t.state.phase)).toEqual(["saved", "waiting"]);
  });

  it("keeps an ended run's lines, inactive, and drops a stopped one", () => {
    const runs = queued("i1", [job("x", "X post")]);
    const ended = localRunsReducer(runs, { type: "idea_ended", ideaId: "i1", stopped: false });
    expect(ended.ideas.i1.active).toBe(false);
    expect(ended.ideas.i1.targets).toHaveLength(1);
    expect(localRunsReducer(runs, { type: "idea_ended", ideaId: "i1", stopped: true }).ideas).toEqual({});
  });

  it("records a refused prepare as a failed, inactive run", () => {
    expect(localRunsReducer(NO_LOCAL_RUNS, { type: "idea_refused", ideaId: "i1", message: "That idea is gone." }).ideas.i1)
      .toEqual({ active: false, failure: "That idea is gone.", targets: [] });
  });

  it("forgets an ended run but never an active one", () => {
    const active = queued("i1", [job("x", "X post")]);
    expect(localRunsReducer(active, { type: "idea_forgotten", ideaId: "i1" })).toBe(active);
    const ended = localRunsReducer(active, { type: "idea_ended", ideaId: "i1", stopped: false });
    expect(localRunsReducer(ended, { type: "idea_forgotten", ideaId: "i1" }).ideas).toEqual({});
  });

  it("follows a revision, leaves a failure to the toast, and drops it when it ends", () => {
    let runs = revising("d1");
    expect(runs.revisions.d1).toEqual({ label: "X post", state: { phase: "waiting" } });
    runs = localRunsReducer(runs, { type: "revision_progress", draftId: "d1", state: { phase: "writing" } });
    runs = localRunsReducer(runs, { type: "revision_progress", draftId: "d1", state: { phase: "failed", message: FAILURE } });
    expect(runs.revisions.d1.state).toEqual({ phase: "writing" });
    expect(localRunsReducer(runs, { type: "revision_ended", draftId: "d1" }).revisions).toEqual({});
  });
});

describe("runIdeaLocally", () => {
  const jobs = [job("x", "X post"), job("linkedin", "LinkedIn post")];

  function setup(overrides: { ask?: ReturnType<typeof askWith>; shown?: boolean; controller?: AbortController } = {}) {
    const { state, dispatch } = store(queued("i1", jobs));
    const controller = overrides.controller ?? new AbortController();
    const refresh = vi.fn(async () => {
      state.log.push("refresh");
    });
    const submit = vi.fn(async (): Promise<LocalSubmitResult> => ({ ok: true, kind: "saved" }));
    const run = runIdeaLocally({
      ideaId: "i1",
      system: "SYS",
      jobs,
      model: "gemma4:e4b",
      signal: controller.signal,
      ask: (overrides.ask ?? askWith(() => answered)) as never,
      submit,
      dispatch,
      isShown: () => overrides.shown ?? true,
      refresh,
    });
    return { state, run, refresh, submit, controller };
  }

  it("leaves no active entry when the run is stopped while Studio is hidden", async () => {
    // Leaving Studio hides it: its state stays, its effects are cleaned up and
    // every run is aborted.
    const controller = new AbortController();
    const ask = askWith(() => {
      controller.abort();
      return { ok: false, message: FAILURE };
    });
    const { state, run, refresh, submit } = setup({ ask, shown: false, controller });
    await run;

    expect(state.runs.ideas.i1).toBeUndefined();
    expect(Object.values(state.runs.ideas).some((r) => r.active)).toBe(false);
    expect(submit).not.toHaveBeenCalled();
    expect(refresh).not.toHaveBeenCalled();
  });

  it("passes the run's signal to every Ollama call", async () => {
    const ask = askWith(() => answered);
    const { run, controller } = setup({ ask });
    await run;
    expect(ask).toHaveBeenCalledTimes(2);
    for (const [input] of ask.mock.calls) expect(input.signal).toBe(controller.signal);
  });

  it("ends inactive with its failures, after the snapshot has caught up", async () => {
    let calls = 0;
    const ask = askWith(() => (++calls === 1 ? answered : { ok: false, message: FAILURE }));
    const { state, run } = setup({ ask });
    await run;

    expect(state.runs.ideas.i1.active).toBe(false);
    expect(state.runs.ideas.i1.targets.map((t) => t.state)).toEqual([
      { phase: "saved" },
      { phase: "failed", message: FAILURE },
    ]);
    expect(state.log.slice(-2)).toEqual(["refresh", "idea_ended"]);
  });
});

describe("reviseLocally", () => {
  function setup(
    overrides: {
      ask?: ReturnType<typeof askWith>;
      submit?: () => Promise<LocalSubmitResult>;
      shown?: boolean;
      controller?: AbortController;
    } = {},
  ) {
    const { state, dispatch } = store(revising("d1"));
    const controller = overrides.controller ?? new AbortController();
    const refresh = vi.fn(async () => {
      state.log.push("refresh");
    });
    const submit = vi.fn(overrides.submit ?? (async (): Promise<LocalSubmitResult> => ({ ok: true, kind: "saved" })));
    const abandon = vi.fn(async () => {
      state.log.push("abandon");
    });
    const showError = vi.fn((message: string) => {
      state.log.push(`error: ${message}`);
    });
    const run = reviseLocally({
      draftId: "d1",
      expectedRevision: 4,
      instruction: "Shorter",
      system: "SYS",
      job: job("x", "X post"),
      model: "gemma4:e4b",
      signal: controller.signal,
      ask: (overrides.ask ?? askWith(() => answered)) as never,
      submit,
      abandon,
      dispatch,
      isShown: () => overrides.shown ?? true,
      refresh,
      showError,
    });
    return { state, run, refresh, submit, abandon, showError };
  }

  it("submits with the revision it was prepared with, and ends with no entry", async () => {
    const { state, run, submit, abandon, showError } = setup();
    await run;
    expect(submit).toHaveBeenCalledWith({
      draftId: "d1",
      expectedRevision: 4,
      instruction: "Shorter",
      outputs: [answered.data],
    });
    expect(abandon).not.toHaveBeenCalled();
    expect(showError).not.toHaveBeenCalled();
    expect(state.runs.revisions).toEqual({});
  });

  it("abandons an Ollama failure, then shows it", async () => {
    const { state, run } = setup({ ask: askWith(() => ({ ok: false, message: FAILURE })) });
    await run;
    expect(state.log.filter((step) => step !== "revision_progress")).toEqual([
      "abandon",
      `error: ${FAILURE}`,
      "refresh",
      "revision_ended",
    ]);
    expect(state.runs.revisions).toEqual({});
  });

  it("doesn't abandon a revision the server already refused", async () => {
    const { state, run, abandon } = setup({ submit: async () => ({ ok: false, message: STALE }) });
    await run;
    expect(abandon).not.toHaveBeenCalled();
    expect(state.log).toContain(`error: ${STALE}`);
    expect(state.runs.revisions).toEqual({});
  });

  it("abandons a run stopped while Studio is hidden, says nothing, and leaves no entry", async () => {
    const controller = new AbortController();
    controller.abort();
    const { state, run, abandon, showError, refresh } = setup({ shown: false, controller });
    await run;
    expect(abandon).toHaveBeenCalledWith({ draftId: "d1" });
    expect(showError).not.toHaveBeenCalled();
    expect(refresh).not.toHaveBeenCalled();
    expect(state.runs.revisions).toEqual({});
  });
});
