import type { LocalWriterStatus } from "@/lib/local-writer/ollama";
import { defaultWriter, type LocalWriterPrefs } from "@/lib/local-writer/prefs";
import type { LocalJobState } from "@/lib/local-writer/run";
import type { IdeaPhase } from "@/lib/studio/view-model";

// What Studio shows for the local writer: which writer drafts, and how an
// idea's local run reads next to the snapshot.

export type Writer = "cloud" | "local";

// The writer from the prefs stored in this browser, or null while that
// depends on something not known yet.
export function resolveWriter(prefs: LocalWriterPrefs | null, isOwner: boolean | null): Writer | null {
  if (prefs === null) return null;
  // Only a ready local writer with no saved choice depends on who the viewer is.
  if (prefs.useLocal === null && prefs.ready && isOwner === null) return null;
  return defaultWriter({ isOwner: isOwner ?? false, prefs });
}

// What a Studio writer action does now: wait, run on harpy cloud, run on this
// computer, or send the person to set the local writer up.
export type WriterMode = "loading" | "cloud" | "local" | "setup";

export function writerMode(writer: Writer | null, status: LocalWriterStatus | null): WriterMode {
  if (writer === null) return "loading";
  if (writer === "cloud") return "cloud";
  if (status === null) return "loading";
  return status.state === "ready" ? "local" : "setup";
}

export type LocalTargetProgress = {
  readonly key: string;
  readonly label: string;
  readonly state: LocalJobState;
};

export type LocalIdeaRun = {
  // Queued or running in this tab.
  readonly active: boolean;
  readonly targets: readonly LocalTargetProgress[];
  // Why the run couldn't start, when the server refused to prepare it.
  readonly failure: string | null;
};

export type IdeaDisplay =
  | { readonly kind: "local"; readonly run: LocalIdeaRun; readonly canRetry: boolean }
  | { readonly kind: IdeaPhase };

function hasFailure(run: LocalIdeaRun): boolean {
  return run.failure !== null || run.targets.some((target) => target.state.phase === "failed");
}

// An active local run always shows its own progress: a run of several targets
// can outlast the 10 minutes after which the snapshot calls the idea stalled.
// A run that ended with a failure keeps its lines and a Retry while the idea
// still misses drafts. Otherwise the snapshot decides.
export function ideaDisplay(phase: IdeaPhase, run: LocalIdeaRun | undefined): IdeaDisplay {
  if (run?.active) return { kind: "local", run, canRetry: false };
  if (run && phase !== "ready" && hasFailure(run)) return { kind: "local", run, canRetry: true };
  return { kind: phase };
}

function capitalize(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

// One target's line, from the label the server gave it ("X post", "reel script").
export function localTargetLine(label: string, state: LocalJobState): string {
  switch (state.phase) {
    case "waiting":
      return `Waiting to write ${label}`;
    case "writing":
      return `Writing ${label} on this computer`;
    case "checking":
      return `Checking ${label}`;
    case "repairing":
      return `Fixing ${label} on this computer`;
    case "saved":
      return `${capitalize(label)} saved`;
    case "failed":
      return `${capitalize(label)}: ${state.message}`;
  }
}
