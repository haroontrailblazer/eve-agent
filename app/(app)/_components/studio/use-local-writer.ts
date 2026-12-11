import { useRouter } from "next/navigation";
import { useCallback, useEffect, useReducer, useRef, useState } from "react";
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
import {
  localRunsReducer,
  NO_LOCAL_RUNS,
  reviseLocally,
  runIdeaLocally,
  type LocalRevisionRun,
} from "@/lib/studio/local-runs";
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
//   run reports no more progress, and a stopped revision is still abandoned
//   on the server. Leaving Studio only hides it (cacheComponents navigates
//   with <Activity>), so its state survives: every run still ends in that
//   state, and nothing else is refreshed or shown while it is hidden (see
//   lib/studio/local-runs.ts).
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
  const [runs, dispatch] = useReducer(localRunsReducer, NO_LOCAL_RUNS);
  // False while Studio is hidden or gone.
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

  // Runs on mount and each time Studio is shown again; its cleanup runs when
  // Studio is hidden or unmounted.
  useEffect(() => {
    aliveRef.current = true;
    setPrefs(readPrefs(window.localStorage));
    const controllers = runsRef.current;

    return () => {
      aliveRef.current = false;
      for (const controller of controllers.values()) controller.abort();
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

      let prepared: Awaited<ReturnType<typeof prepareLocalDraftAction>>;
      try {
        // Skips the targets that already have a draft or piece.
        prepared = await prepareLocalDraftAction({ ideaId });
      } catch {
        prepared = { ok: false, message: STUDIO_ACTION_FAILED_MESSAGE };
      }

      // Stopped while it was prepared: nothing was queued.
      if (controller.signal.aborted) {
        endRun(key, controller);
        return;
      }

      if (!prepared.ok || prepared.jobs.length === 0) {
        endRun(key, controller);
        dispatch(
          prepared.ok ? { type: "idea_forgotten", ideaId } : { type: "idea_refused", ideaId, message: prepared.message },
        );
        return;
      }

      const { jobs, system } = prepared;
      dispatch({ type: "idea_queued", ideaId, jobs });

      enqueue(async () => {
        try {
          await runIdeaLocally({
            ideaId,
            system,
            jobs,
            model: model(),
            signal: controller.signal,
            ask: chatLocal,
            submit: (job, outputs) => submitLocalDraftAction({ ideaId, targetKey: job.targetKey, outputs }),
            dispatch,
            isShown: () => aliveRef.current,
            refresh,
          });
        } finally {
          endRun(key, controller);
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

      // Queued even when stopped while it was prepared: the run then fails at
      // once and abandons the revision the prepare marked.
      const { job, system } = prepared;
      if (!controller.signal.aborted) dispatch({ type: "revision_queued", draftId, label: job.label });

      enqueue(async () => {
        try {
          await reviseLocally({
            draftId,
            expectedRevision,
            instruction,
            system,
            job,
            model: model(),
            signal: controller.signal,
            ask: chatLocal,
            submit: submitLocalRevisionAction,
            abandon: abandonLocalRevisionAction,
            dispatch,
            isShown: () => aliveRef.current,
            refresh,
            showError: showRequestError,
          });
        } finally {
          endRun(key, controller);
        }
      });

      return { ok: true };
    },
    [endRun, enqueue, model, refresh, startRun],
  );

  // Drops an ended run's lines, when the idea is retried on harpy cloud.
  const forgetIdea = useCallback((ideaId: string) => {
    dispatch({ type: "idea_forgotten", ideaId });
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
    ideaRuns: runs.ideas,
    revisions: runs.revisions,
    chooseWriter,
    draftIdea,
    reviseDraft,
    forgetIdea,
    holdIdeaRun,
    holdRevisionRun,
    showCloudRefusal,
  };
}
