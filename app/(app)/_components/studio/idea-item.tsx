import Link from "next/link";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { checkCloudTurnAction, retryIdeaAction, sendIdeaToWhatsAppAction } from "@/app/actions/studio";
import { IdeaBlock } from "@/components/harpy/idea-block";
import { showRequestError } from "@/components/harpy/show-request-error";
import { WorkingIndicator } from "@/components/harpy/working-indicator";
import { Button } from "@/components/ui/button";
import { ideaDisplay, localTargetLine, type LocalIdeaRun, type WriterMode } from "@/lib/studio/local-writer-view";
import { dailyCapRefusal, startHarpyRun } from "@/lib/studio/start-run";
import type { StudioDraft as StudioDraftRecord, StudioIdea } from "@/lib/studio/types";
import { ideaPhase, ideaSourceLabel } from "@/lib/studio/view-model";
import { ContentPieceCard } from "./content-piece-card";
import { StudioDraft, type DraftReview } from "./studio-draft";
import { LOCAL_WRITER_SETUP_HREF, LOCAL_WRITER_SETUP_LABEL, type LocalWriter } from "./use-local-writer";
import { STUDIO_ACTION_FAILED_MESSAGE } from "./use-studio-snapshot";

const START_FAILED_MESSAGE = "harpy couldn't start drafting. Try again in a moment.";

// An idea, whether harpy is still drafting it, and the drafts and pieces it
// produced. A run that went quiet for 10 minutes offers Try again, which drafts
// only the targets that are still missing, with the writer the switch shows.
// While the idea drafts on this computer, its card shows a line per target
// instead, and a target that failed offers Retry once the run has ended.
export function IdeaItem({
  busyIds,
  editingIds,
  idea,
  localWriter,
  now,
  onEditChange,
  onReview,
  onSelect,
  refresh,
  selectedId,
  timezone,
  whatsappLinked,
}: {
  readonly idea: StudioIdea;
  readonly timezone: string;
  readonly now: Date;
  readonly selectedId: string | null;
  readonly busyIds: ReadonlySet<string>;
  readonly editingIds: ReadonlySet<string>;
  readonly localWriter: LocalWriter;
  readonly onSelect: (draftId: string) => void;
  readonly onReview: (draft: StudioDraftRecord, action: DraftReview) => void;
  readonly onEditChange: (draftId: string, editing: boolean) => void;
  readonly refresh: () => Promise<void>;
  readonly whatsappLinked: boolean;
}) {
  const [retrying, setRetrying] = useState(false);
  const [sending, setSending] = useState(false);
  const display = ideaDisplay(ideaPhase(idea, now), localWriter.ideaRuns[idea.id]);
  const { holdIdeaRun } = localWriter;

  // Unmounting the card stops its local run.
  useEffect(() => holdIdeaRun(idea.id), [holdIdeaRun, idea.id]);

  async function retry() {
    const { mode } = localWriter;
    if (retrying || (mode !== "cloud" && mode !== "local")) return;
    setRetrying(true);

    try {
      if (mode === "local") {
        await localWriter.draftIdea(idea.id);
        return;
      }

      const cap = await checkCloudTurnAction();

      if (!cap.allowed) {
        localWriter.showCloudRefusal(cap);
        return;
      }

      const result = await retryIdeaAction({ ideaId: idea.id });

      if (!result.ok) {
        showRequestError(result.message);
      } else {
        localWriter.forgetIdea(idea.id);

        try {
          await startHarpyRun(result.message);
        } catch (error) {
          // Another tab or channel spent the last cloud turn after the check.
          const refusal = dailyCapRefusal(error);
          if (refusal) localWriter.showCloudRefusal(refusal);
          else showRequestError(START_FAILED_MESSAGE);
        }
      }
    } catch {
      showRequestError(STUDIO_ACTION_FAILED_MESSAGE);
    } finally {
      await refresh();
      setRetrying(false);
    }
  }

  async function sendToWhatsApp() {
    if (sending) return;
    setSending(true);

    try {
      const result = await sendIdeaToWhatsAppAction({ ideaId: idea.id });

      if (result.ok) {
        toast(result.message);
      } else {
        showRequestError(result.message);
      }
    } catch {
      showRequestError(STUDIO_ACTION_FAILED_MESSAGE);
    } finally {
      setSending(false);
    }
  }

  const canSendToWhatsApp = whatsappLinked && idea.drafts.some((draft) => draft.status === "pending_review");

  return (
    <IdeaBlock sourceLabel={ideaSourceLabel(idea, now)} text={idea.text}>
      {display.kind === "local" ? (
        <div className="flex flex-col gap-2">
          <LocalRunLines run={display.run} />
          {display.canRetry ? (
            <div>
              <RetryControl label="Retry" mode={localWriter.mode} onRetry={retry} retrying={retrying} />
            </div>
          ) : null}
        </div>
      ) : null}
      {display.kind === "drafting" ? <WorkingIndicator label="harpy is drafting" /> : null}
      {display.kind === "stalled" ? (
        <div className="flex flex-wrap items-center gap-3">
          <p className="text-small text-muted-foreground">Some drafts didn&apos;t come back.</p>
          <RetryControl label="Try again" mode={localWriter.mode} onRetry={retry} retrying={retrying} />
        </div>
      ) : null}
      {canSendToWhatsApp ? (
        <div>
          <Button disabled={sending} onClick={() => void sendToWhatsApp()} size="sm" type="button" variant="outline">
            {sending ? "Sending..." : "Send to WhatsApp"}
          </Button>
        </div>
      ) : null}
      {idea.drafts.map((draft) => (
        <StudioDraft
          draft={draft}
          isBusy={busyIds.has(draft.id)}
          isEditing={editingIds.has(draft.id)}
          isSelected={selectedId === draft.id}
          key={draft.id}
          localWriter={localWriter}
          now={now}
          onEditChange={(editing) => onEditChange(draft.id, editing)}
          onReview={(action) => onReview(draft, action)}
          onSelect={() => onSelect(draft.id)}
          refresh={refresh}
          timezone={timezone}
        />
      ))}
      {idea.pieces.map((piece) => (
        <ContentPieceCard key={piece.id} piece={piece} />
      ))}
    </IdeaBlock>
  );
}

// A local run's line per target, with the one being worked on animated.
function LocalRunLines({ run }: { readonly run: LocalIdeaRun }) {
  return (
    <ul aria-label="Drafting on this computer" className="flex flex-col gap-1">
      {run.failure ? <li className="text-small text-muted-foreground">{run.failure}</li> : null}
      {run.targets.map((target) => {
        const line = localTargetLine(target.label, target.state);
        const working = target.state.phase === "writing" || target.state.phase === "checking" || target.state.phase === "repairing";

        return (
          <li key={target.key}>
            {working ? <WorkingIndicator label={line} /> : <span className="text-small text-muted-foreground">{line}</span>}
          </li>
        );
      })}
    </ul>
  );
}

// Retry with the writer the switch shows, or the local writer's setup when it
// is chosen and not ready.
function RetryControl({
  label,
  mode,
  onRetry,
  retrying,
}: {
  readonly label: string;
  readonly mode: WriterMode;
  readonly onRetry: () => Promise<void>;
  readonly retrying: boolean;
}) {
  if (mode === "setup") {
    return (
      <Button asChild size="sm" variant="outline">
        <Link href={LOCAL_WRITER_SETUP_HREF}>{LOCAL_WRITER_SETUP_LABEL}</Link>
      </Button>
    );
  }

  return (
    <Button
      disabled={retrying || mode === "loading"}
      onClick={() => void onRetry()}
      size="sm"
      type="button"
      variant="outline"
    >
      {label}
    </Button>
  );
}
