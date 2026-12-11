import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import {
  abandonLocalRevisionAction,
  prepareLocalDraftAction,
  prepareLocalRevisionAction,
  submitLocalDraftAction,
  submitLocalRevisionAction,
} from "@/app/actions/local-writer";
import { showRequestError } from "@/components/harpy/show-request-error";
import { chatLocal, checkLocalWriter, type LocalWriterStatus } from "@/lib/local-writer/ollama";
import { readPrefs, writePrefs, type LocalWriterPrefs } from "@/lib/local-writer/prefs";
import { runLocalJobs, type LocalJobState } from "@/lib/local-writer/run";
import {
  resolveWriter,
  writerMode,
  type LocalIdeaRun,
  type Writer,
  type WriterMode,
} from "@/lib/studio/local-writer-view";
import { STUDIO_ACTION_FAILED_MESSAGE } from "./use-studio-snapshot";

export const LOCAL_WRITER_SETUP_HREF = "/settings#local-writer";
export const LOCAL_WRITER_SETUP_LABEL = "Set up the local writer";
const REVISION_BUSY_MESSAGE = "This draft is already being changed. Try again when it's done.";

export type LocalRevisionRun = { readonly label: string; readonly state: LocalJobState };

// A refused checkCloudTurnAction.
export type CloudRefusal = { readonly message: string; readonly code?: "daily_cap" };

export type LocalWriter = {
  // null until the stored prefs (and, when they need it, the owner flag) are known.
  readonly writer: Writer | null;
  readonly mode: WriterMode;
  // Local drafting runs started in this tab, by idea id.
  readonly ideaRuns: Readonly<Record<string, LocalIdeaRun>>;
  // Local revisions queued or running in this tab, by draft id.
  readonly revisions: Readonly<Record<string, LocalRevisionRun>>;
  chooseWriter(next: Writer): void;
  draftIdea(ideaId: string): Promise<void>;
  reviseDraft(input: {
    readonly draftId: string;
    readonly expectedRevision: number;
    readonly instruction: string;
  }): Promise<{ readonly ok: true } | { readonly ok: false; readonly message: string }>;
  forgetIdea(ideaId: string): void;
  holdIdeaRun(ideaId: string): () => void;
  holdRevisionRun(draftId: string): () => void;
  showCloudRefusal(refusal: CloudRefusal): void;
};

const ideaKey = (ideaId: string) => `idea:${ideaId}`;
const draftKey = (draftId: string) => `draft:${draftId}`;

function without<T>(record: Readonly<Record<string, T>>, key: string): Readonly<Record<string, T>> {
  if (!(key in record)) return record;
  const next = { ...record };
  delete next[key];
  return next;
}

// The Studio writer switch and the local runs. The browser runs the model on
// this computer through Ollama; the server prepares every prompt and checks
// and saves every answer.
//
// - The writer comes from the prefs in this browser (see defaultWriter), and
//   the switch saves the person's choice. The local writer's status is checked
//   while it is chosen, and again when the window gets focus.
// - Local runs go one after another, so Ollama answers one call at a time.
// - Each run can be stopped: leaving Studio stops every run, and a card that
//   unmounts stops the run it shows (holdIdeaRun, holdRevisionRun). A stopped
//   run sets no state. A stopped revision is still abandoned on the server.
// - The cloud writer is never used in place of a failed local run.
export function useLocalWriter({
  isOwner,
  refresh,
}: {
  readonly isOwner: boolean | null;
  readonly refresh: () => Promise<void>;
}): LocalWriter {
  const router = useRouter();
  const [prefs, setPrefs] = useState<LocalWriterPrefs | null>(null);
  const [status, setStatus] = useState<LocalWriterStatus | null>(null);
  const [ideaRuns, setIdeaRuns] = useState<Readonly<Record<string, LocalIdeaRun>>>({});
  const [revisions, setRevisions] = useState<Readonly<Record<string, LocalRevisionRun>>>({});
  const aliveRef = useRef(false);
  const modelRef = useRef<string | null>(null);
  const checkSeq = useRef(0);
  // The queued or running runs, by run key.
  const runsRef = useRef(new Map<string, AbortController>());
  // How many mounted cards show each run key.
  const holdsRef = useRef(new Map<string, number>());
  const queueRef = useRef<Promise<void>>(Promise.resolve());

  const writer = resolveWriter(prefs, isOwner);
  const mode = writerMode(writer, status);
  const localReady = status ? status.state === "ready" : prefs?.ready === true;

  useEffect(() => {
    aliveRef.current = true;
    setPrefs(readPrefs(window.localStorage));
    const runs = runsRef.current;

    return () => {
      aliveRef.current = false;
      for (const controller of runs.values()) controller.abort();
    };
  }, []);

  const checkStatus = useCallback(async () => {
    const seq = ++checkSeq.current;
    const { model } = readPrefs(window.localStorage);
    const next = await checkLocalWriter(model);
    if (!aliveRef.current || seq !== checkSeq.current) return;
    modelRef.current = model;
    setStatus(next);
  }, []);

  useEffect(() => {
    if (writer !== "local") return;
    void checkStatus();
    const onFocus = () => void checkStatus();
    window.addEventListener("focus", onFocus);

    return () => {
      window.removeEventListener("focus", onFocus);
    };
  }, [writer, checkStatus]);

  const chooseWriter = useCallback((next: Writer) => {
    const saved = { ...readPrefs(window.localStorage), useLocal: next === "local" };
    writePrefs(window.localStorage, saved);
    setPrefs(saved);
  }, []);

  const startRun = useCallback((key: string) => {
    const controller = new AbortController();
    runsRef.current.set(key, controller);
    return controller;
  }, []);

  const endRun = useCallback((key: string, controller: AbortController) => {
    if (runsRef.current.get(key) === controller) runsRef.current.delete(key);
  }, []);

  const enqueue = useCallback((task: () => Promise<void>) => {
    const next = queueRef.current.then(task);
    queueRef.current = next.catch(() => undefined);
  }, []);

  const model = useCallback(() => modelRef.current ?? readPrefs(window.localStorage).model, []);

  const hold = useCallback((key: string) => {
    const holds = holdsRef.current;
    holds.set(key, (holds.get(key) ?? 0) + 1);

    return () => {
      holds.set(key, (holds.get(key) ?? 1) - 1);
      // Checked a moment later: React's development double mount unmounts a
      // card and mounts it again at once, which must not stop its run.
      setTimeout(() => {
        if ((holds.get(key) ?? 0) > 0) return;
        holds.delete(key);
        runsRef.current.get(key)?.abort();
      }, 0);
    };
  }, []);

  const holdIdeaRun = useCallback((ideaId: string) => hold(ideaKey(ideaId)), [hold]);
  const holdRevisionRun = useCallback((draftId: string) => hold(draftKey(draftId)), [hold]);

  // Writes the idea's missing targets on this computer. It returns once the
  // run is queued; the run goes on in the background.
  const draftIdea = useCallback(
    async (ideaId: string) => {
      const key = ideaKey(ideaId);
      if (runsRef.current.has(key)) return;
      const controller = startRun(key);
      const settle = (run: LocalIdeaRun | null) => {
        endRun(key, controller);
        if (!aliveRef.current || controller.signal.aborted) return;
        setIdeaRuns((current) => (run ? { ...current, [ideaId]: run } : without(current, ideaId)));
      };

      let prepared: Awaited<ReturnType<typeof prepareLocalDraftAction>>;
      try {
        // Skips the targets that already have a draft or piece.
        prepared = await prepareLocalDraftAction({ ideaId });
      } catch {
        settle({ active: false, targets: [], failure: STUDIO_ACTION_FAILED_MESSAGE });
        return;
      }

      if (!prepared.ok) {
        settle({ active: false, targets: [], failure: prepared.message });
        return;
      }

      if (prepared.jobs.length === 0 || controller.signal.aborted) {
        settle(null);
        return;
      }

      const { jobs, system } = prepared;
      setIdeaRuns((current) => ({
        ...current,
        [ideaId]: {
          active: true,
          failure: null,
          targets: jobs.map((job) => ({ key: job.targetKey, label: job.label, state: { phase: "waiting" } })),
        },
      }));

      enqueue(async () => {
        try {
          await runLocalJobs({
            system,
            jobs,
            model: model(),
            ask: (request) => chatLocal({ ...request, signal: controller.signal }),
            submit: (job, outputs) => submitLocalDraftAction({ ideaId, targetKey: job.targetKey, outputs }),
            onUpdate: (targetKey, state) => {
              if (controller.signal.aborted) return;
              setIdeaRuns((current) => {
                const run = current[ideaId];
                if (!run) return current;
                const targets = run.targets.map((target) => (target.key === targetKey ? { ...target, state } : target));
                return { ...current, [ideaId]: { ...run, targets } };
              });
            },
          });
        } finally {
          // The snapshot catches up before the run ends, so the card goes
          // from the local lines straight to the saved drafts.
          if (aliveRef.current && !controller.signal.aborted) await refresh().catch(() => undefined);
          endRun(key, controller);

          if (aliveRef.current) {
            const stopped = controller.signal.aborted;
            setIdeaRuns((current) => {
              const run = current[ideaId];
              if (!run) return current;
              return stopped ? without(current, ideaId) : { ...current, [ideaId]: { ...run, active: false } };
            });
          }
        }
      });
    },
    [endRun, enqueue, model, refresh, startRun],
  );

  // Rewrites a draft on this computer. It resolves once the revision is
  // prepared (the draft shows as being revised) and queued, or with the
  // server's refusal.
  const reviseDraft = useCallback<LocalWriter["reviseDraft"]>(
    async ({ draftId, expectedRevision, instruction }) => {
      const key = draftKey(draftId);
      if (runsRef.current.has(key)) return { ok: false, message: REVISION_BUSY_MESSAGE };
      const controller = startRun(key);

      let prepared: Awaited<ReturnType<typeof prepareLocalRevisionAction>>;
      try {
        prepared = await prepareLocalRevisionAction({ draftId, expectedRevision, instruction });
      } catch (error) {
        endRun(key, controller);
        // The request may have marked the draft before it failed.
        await abandonLocalRevisionAction({ draftId }).catch(() => undefined);
        throw error;
      }

      if (!prepared.ok) {
        endRun(key, controller);
        return prepared;
      }

      const { job, system } = prepared;
      if (aliveRef.current && !controller.signal.aborted) {
        setRevisions((current) => ({ ...current, [draftId]: { label: job.label, state: { phase: "waiting" } } }));
      }

      enqueue(async () => {
        const outcome: { last: LocalJobState | null; refused: boolean } = { last: null, refused: false };

        try {
          await runLocalJobs({
            system,
            jobs: [job],
            model: model(),
            ask: (request) => chatLocal({ ...request, signal: controller.signal }),
            submit: async (_job, outputs) => {
              // The revision prepared above, unchanged: a draft that moved on
              // since then is refused, not overwritten.
              const result = await submitLocalRevisionAction({ draftId, expectedRevision, instruction, outputs });
              // A refusal has already ended the revision on the server.
              if (!result.ok) outcome.refused = true;
              return result;
            },
            onUpdate: (_targetKey, state) => {
              outcome.last = state;
              // A failure shows as a toast once the revision is abandoned.
              if (controller.signal.aborted || state.phase === "failed") return;
              setRevisions((current) => {
                const run = current[draftId];
                return run ? { ...current, [draftId]: { ...run, state } } : current;
              });
            },
          });

          const { last } = outcome;
          if (last?.phase === "failed") {
            // Ollama failed or the run was stopped: end the revision, so the
            // card stops showing the draft as being revised.
            if (!outcome.refused) await abandonLocalRevisionAction({ draftId }).catch(() => undefined);
            if (aliveRef.current && !controller.signal.aborted) showRequestError(last.message);
          }
        } finally {
          if (aliveRef.current) await refresh().catch(() => undefined);
          endRun(key, controller);
          if (aliveRef.current) setRevisions((current) => without(current, draftId));
        }
      });

      return { ok: true };
    },
    [endRun, enqueue, model, refresh, startRun],
  );

  // Drops an ended run's lines, when the idea is retried on harpy cloud.
  const forgetIdea = useCallback((ideaId: string) => {
    if (runsRef.current.has(ideaKey(ideaId))) return;
    setIdeaRuns((current) => without(current, ideaId));
  }, []);

  // The cap copy says Studio can keep drafting on this computer, so the
  // toast offers the switch, or the setup when the local writer isn't ready.
  const showCloudRefusal = useCallback(
    (refusal: CloudRefusal) => {
      if (refusal.code !== "daily_cap") {
        showRequestError(refusal.message);
        return;
      }

      toast.error("Request failed", {
        description: refusal.message,
        id: refusal.message,
        action: localReady
          ? { label: "Use this computer", onClick: () => chooseWriter("local") }
          : { label: LOCAL_WRITER_SETUP_LABEL, onClick: () => router.push(LOCAL_WRITER_SETUP_HREF) },
      });
    },
    [chooseWriter, localReady, router],
  );

  return {
    writer,
    mode,
    ideaRuns,
    revisions,
    chooseWriter,
    draftIdea,
    reviseDraft,
    forgetIdea,
    holdIdeaRun,
    holdRevisionRun,
    showCloudRefusal,
  };
}
