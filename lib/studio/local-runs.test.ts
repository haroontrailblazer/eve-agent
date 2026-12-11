import { describe, expect, it, vi } from "vitest";
import type { LocalSubmitResult, LocalWriterJob } from "@/lib/local-writer/drafting";
import {
  LOCAL_RUN_STOPPED,
  localRunsReducer,
  NO_LOCAL_RUNS,
  preparedIdeaAction,
  reviseLocally,
  runIdeaLocally,
  type LocalRuns,
  type LocalRunsAction,
} from "@/lib/studio/local-runs";
import { ideaDisplay } from "@/lib/studio/local-writer-view";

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

  it("keeps an ended run's lines, inactive", () => {
    const runs = queued("i1", [job("x", "X post")]);
    const ended = localRunsReducer(runs, { type: "idea_ended", ideaId: "i1", stopped: false });
    expect(ended.ideas.i1.active).toBe(false);
    expect(ended.ideas.i1.failure).toBeNull();
    expect(ended.ideas.i1.targets).toHaveLength(1);
  });

  it("ends a stopped run with the stopped line, keeping only the lines that finished", () => {
    let runs = queued("i1", [job("x", "X post"), job("linkedin", "LinkedIn post"), job("threads", "Threads post")]);
    runs = localRunsReducer(runs, { type: "idea_progress", ideaId: "i1", targetKey: "x", state: { phase: "saved" } });
    runs = localRunsReducer(runs, { type: "idea_progress", ideaId: "i1", targetKey: "linkedin", state: { phase: "writing" } });

    const stopped = localRunsReducer(runs, { type: "idea_ended", ideaId: "i1", stopped: true });

    expect(LOCAL_RUN_STOPPED).toBe("Drafting stopped when you left Studio.");
    expect(stopped.ideas.i1).toEqual({
      active: false,
      failure: LOCAL_RUN_STOPPED,
      targets: [{ key: "x", label: "X post", state: { phase: "saved" } }],
    });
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

  it("ends a run stopped while Studio is hidden with the stopped line and a Retry", async () => {
    // Leaving Studio hides it: its state stays, its effects are cleaned up and
    // every run is aborted. The idea is still requested, so the snapshot says
    // drafting until the 10-minute stall; the card must offer Retry instead.
    const controller = new AbortController();
    const ask = askWith(() => {
      controller.abort();
      return { ok: false, message: FAILURE };
    });
    const { state, run, refresh, submit } = setup({ ask, shown: false, controller });
    await run;

    expect(state.runs.ideas.i1).toEqual({ active: false, failure: LOCAL_RUN_STOPPED, targets: [] });
    expect(ideaDisplay("drafting", state.runs.ideas.i1)).toEqual({ kind: "local", run: state.runs.ideas.i1, canRetry: true });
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

describe("preparedIdeaAction", () => {
  const jobs = [job("x", "X post")];

  it("queues the prepared jobs", () => {
    expect(preparedIdeaAction("i1", { ok: true, jobs }, false)).toEqual({ type: "idea_queued", ideaId: "i1", jobs });
  });

  it("records a prepare stopped in flight as stopped, with a Retry", () => {
    const action = preparedIdeaAction("i1", { ok: true, jobs }, true);
    expect(action).toEqual({ type: "idea_refused", ideaId: "i1", message: LOCAL_RUN_STOPPED });

    const run = localRunsReducer(NO_LOCAL_RUNS, action).ideas.i1;
    expect(run).toEqual({ active: false, failure: LOCAL_RUN_STOPPED, targets: [] });
    expect(ideaDisplay("drafting", run)).toEqual({ kind: "local", run, canRetry: true });
  });

  it("records the server's refusal, stopped or not", () => {
    for (const stopped of [false, true]) {
      expect(preparedIdeaAction("i1", { ok: false, message: "That idea is gone." }, stopped)).toEqual({
        type: "idea_refused",
        ideaId: "i1",
        message: "That idea is gone.",
      });
    }
  });

  it("hands an idea with nothing left to draft back to the snapshot", () => {
    for (const stopped of [false, true]) {
      expect(preparedIdeaAction("i1", { ok: true, jobs: [] }, stopped)).toEqual({ type: "idea_forgotten", ideaId: "i1" });
    }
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
