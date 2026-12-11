import type { LocalSubmitResult, LocalWriterJob } from "@/lib/local-writer/drafting";
import type { chatLocal } from "@/lib/local-writer/ollama";
import { runLocalJobs, type LocalJobState } from "@/lib/local-writer/run";
import type { LocalIdeaRun } from "@/lib/studio/local-writer-view";

// The local runs Studio shows, and the life of one run. The hook in
// app/(app)/_components/studio/use-local-writer.ts holds this state, queues
// the runs and aborts them when Studio is left.
//
// Studio keeps its state while it is hidden (cacheComponents navigates with
// <Activity>), so every run ends in the state, even one stopped while Studio
// was hidden: an active entry with no run behind it would keep a card working
// for good. Progress stops at the abort.
//
// A stopped idea run, or one whose prepare was stopped, ends with
// LOCAL_RUN_STOPPED and a Retry. The idea is still requested, so the snapshot
// alone would show it drafting until the 10-minute stall. A stopped revision
// leaves no entry: it is abandoned, which clears the draft's revising state.

export const LOCAL_RUN_STOPPED = "Drafting stopped when you left Studio.";

export type LocalRevisionRun = { readonly label: string; readonly state: LocalJobState };

export type LocalRuns = {
  // Local drafting runs, by idea id.
  readonly ideas: Readonly<Record<string, LocalIdeaRun>>;
  // Local revisions queued or running, by draft id.
  readonly revisions: Readonly<Record<string, LocalRevisionRun>>;
};

export const NO_LOCAL_RUNS: LocalRuns = { ideas: {}, revisions: {} };

export type LocalRunsAction =
  | {
      readonly type: "idea_queued";
      readonly ideaId: string;
      readonly jobs: readonly Pick<LocalWriterJob, "targetKey" | "label">[];
    }
  | { readonly type: "idea_refused"; readonly ideaId: string; readonly message: string }
  | { readonly type: "idea_progress"; readonly ideaId: string; readonly targetKey: string; readonly state: LocalJobState }
  | { readonly type: "idea_ended"; readonly ideaId: string; readonly stopped: boolean }
  | { readonly type: "idea_forgotten"; readonly ideaId: string }
  | { readonly type: "revision_queued"; readonly draftId: string; readonly label: string }
  | { readonly type: "revision_progress"; readonly draftId: string; readonly state: LocalJobState }
  | { readonly type: "revision_ended"; readonly draftId: string };

function without<T>(record: Readonly<Record<string, T>>, key: string): Readonly<Record<string, T>> {
  if (!(key in record)) return record;
  const next = { ...record };
  delete next[key];
  return next;
}

function isFinished(target: LocalIdeaRun["targets"][number]): boolean {
  return target.state.phase === "saved" || target.state.phase === "failed";
}

export function localRunsReducer(runs: LocalRuns, action: LocalRunsAction): LocalRuns {
  switch (action.type) {
    case "idea_queued":
      return {
        ...runs,
        ideas: {
          ...runs.ideas,
          [action.ideaId]: {
            active: true,
            failure: null,
            targets: action.jobs.map((job) => ({ key: job.targetKey, label: job.label, state: { phase: "waiting" } })),
          },
        },
      };
    case "idea_refused":
      return {
        ...runs,
        ideas: { ...runs.ideas, [action.ideaId]: { active: false, failure: action.message, targets: [] } },
      };
    case "idea_progress": {
      const run = runs.ideas[action.ideaId];
      if (!run?.active) return runs;
      const targets = run.targets.map((target) =>
        target.key === action.targetKey ? { ...target, state: action.state } : target,
      );
      return { ...runs, ideas: { ...runs.ideas, [action.ideaId]: { ...run, targets } } };
    }
    case "idea_ended": {
      const run = runs.ideas[action.ideaId];
      if (!run) return runs;
      // An ended run keeps its lines, and Retry for what failed. A stopped one
      // keeps only the lines that finished: the rest stopped where they were.
      const ended: LocalIdeaRun = action.stopped
        ? { active: false, failure: LOCAL_RUN_STOPPED, targets: run.targets.filter(isFinished) }
        : { ...run, active: false };
      return { ...runs, ideas: { ...runs.ideas, [action.ideaId]: ended } };
    }
    case "idea_forgotten":
      if (runs.ideas[action.ideaId]?.active) return runs;
      return { ...runs, ideas: without(runs.ideas, action.ideaId) };
    case "revision_queued":
      return {
        ...runs,
        revisions: { ...runs.revisions, [action.draftId]: { label: action.label, state: { phase: "waiting" } } },
      };
    case "revision_progress": {
      const run = runs.revisions[action.draftId];
      // A failure shows as a toast once the revision is abandoned.
      if (!run || action.state.phase === "failed") return runs;
      return { ...runs, revisions: { ...runs.revisions, [action.draftId]: { ...run, state: action.state } } };
    }
    case "revision_ended":
      return { ...runs, revisions: without(runs.revisions, action.draftId) };
  }
}

type PreparedIdea =
  | { readonly ok: true; readonly jobs: readonly Pick<LocalWriterJob, "targetKey" | "label">[] }
  | { readonly ok: false; readonly message: string };

// What an idea's prepare leaves in the state: its run queued, the server's
// refusal, the stopped line when Studio was left while it was prepared, or
// nothing when every target already has a draft.
export function preparedIdeaAction(ideaId: string, prepared: PreparedIdea, stopped: boolean): LocalRunsAction {
  if (!prepared.ok) return { type: "idea_refused", ideaId, message: prepared.message };
  if (prepared.jobs.length === 0) return { type: "idea_forgotten", ideaId };
  if (stopped) return { type: "idea_refused", ideaId, message: LOCAL_RUN_STOPPED };
  return { type: "idea_queued", ideaId, jobs: prepared.jobs };
}

type RunDeps = {
  readonly model: string;
  readonly system: string;
  // Aborted when Studio is left or the card showing the run unmounts.
  readonly signal: AbortSignal;
  readonly ask: typeof chatLocal;
  readonly dispatch: (action: LocalRunsAction) => void;
  // False while Studio is hidden or gone: nothing is refreshed or shown then.
  readonly isShown: () => boolean;
  readonly refresh: () => Promise<void>;
};

// Writes an idea's targets on this computer, one at a time.
export async function runIdeaLocally(
  input: RunDeps & {
    readonly ideaId: string;
    readonly jobs: readonly LocalWriterJob[];
    readonly submit: (job: LocalWriterJob, outputs: readonly unknown[]) => Promise<LocalSubmitResult>;
  },
): Promise<void> {
  const { dispatch, ideaId, signal } = input;

  try {
    await runLocalJobs({
      system: input.system,
      jobs: input.jobs,
      model: input.model,
      ask: (request) => input.ask({ ...request, signal }),
      submit: input.submit,
      onUpdate: (targetKey, state) => {
        if (!signal.aborted) dispatch({ type: "idea_progress", ideaId, targetKey, state });
      },
    });
  } finally {
    // The snapshot catches up first, so the card goes from the local lines
    // straight to the saved drafts.
    if (input.isShown() && !signal.aborted) await input.refresh().catch(() => undefined);
    dispatch({ type: "idea_ended", ideaId, stopped: signal.aborted });
  }
}

// Rewrites a draft on this computer. expectedRevision is the one the revision
// was prepared with, passed to submit unchanged, so a draft that moved on
// since then is refused, not overwritten.
export async function reviseLocally(
  input: RunDeps & {
    readonly draftId: string;
    readonly expectedRevision: number;
    readonly instruction: string;
    readonly job: LocalWriterJob;
    readonly submit: (request: {
      readonly draftId: string;
      readonly expectedRevision: number;
      readonly instruction: string;
      readonly outputs: readonly unknown[];
    }) => Promise<LocalSubmitResult>;
    readonly abandon: (request: { readonly draftId: string }) => Promise<unknown>;
    readonly showError: (message: string) => void;
  },
): Promise<void> {
  const { dispatch, draftId, expectedRevision, instruction, signal } = input;
  const outcome: { last: LocalJobState | null; refused: boolean } = { last: null, refused: false };

  try {
    await runLocalJobs({
      system: input.system,
      jobs: [input.job],
      model: input.model,
      ask: (request) => input.ask({ ...request, signal }),
      submit: async (_job, outputs) => {
        const result = await input.submit({ draftId, expectedRevision, instruction, outputs });
        // A refusal has already ended the revision on the server.
        if (!result.ok) outcome.refused = true;
        return result;
      },
      onUpdate: (_targetKey, state) => {
        outcome.last = state;
        if (!signal.aborted) dispatch({ type: "revision_progress", draftId, state });
      },
    });

    const { last } = outcome;
    if (last?.phase === "failed") {
      // Ollama failed or the run was stopped: end the revision, so the card
      // stops showing the draft as being revised.
      if (!outcome.refused) await input.abandon({ draftId }).catch(() => undefined);
      if (input.isShown() && !signal.aborted) input.showError(last.message);
    }
  } finally {
    if (input.isShown()) await input.refresh().catch(() => undefined);
    dispatch({ type: "revision_ended", draftId });
  }
}
