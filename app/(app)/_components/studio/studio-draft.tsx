import type { ReactNode } from "react";
import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { retryDraftAction } from "@/app/actions/calendar";
import { approveDraftAction, generateDraftImageAction, restoreDraftAction, skipDraftAction } from "@/app/actions/studio";
import { DraftCard } from "@/components/harpy/draft-card";
import { showRequestError } from "@/components/harpy/show-request-error";
import { canApply, toDisplayStatus } from "@/lib/drafts/state";
import type { StudioDraft as StudioDraftRecord } from "@/lib/studio/types";
import { Button } from "@/components/ui/button";
import { canReview, draftMeta, draftWarnings, formatLocalTime, isRevising } from "@/lib/studio/view-model";
import { localTargetLine } from "@/lib/studio/local-writer-view";
import { PLATFORMS } from "@/lib/platforms";
import { DraftEditor } from "./draft-editor";
import type { LocalWriter } from "./use-local-writer";
import { STUDIO_ACTION_FAILED_MESSAGE } from "./use-studio-snapshot";

export type DraftReview = "approve" | "skip" | "restore";

// The element id of a draft's card, so the keyboard can scroll it into view.
export function draftElementId(draftId: string): string {
  return `studio-draft-${draftId}`;
}

// Runs Approve, Skip and Restore. A draft runs one review at a time: while one
// is out (until the snapshot after it has loaded) its id is in `busyIds` and
// further reviews of it are dropped, so a double click sends one request.
export function useDraftReview(refresh: () => Promise<void>) {
  const busyRef = useRef(new Set<string>());
  const [busyIds, setBusyIds] = useState<ReadonlySet<string>>(() => new Set());

  const review = useCallback(
    async (draft: StudioDraftRecord, action: DraftReview) => {
      if (busyRef.current.has(draft.id)) return;

      busyRef.current.add(draft.id);
      setBusyIds(new Set(busyRef.current));

      try {
        // The card's revision and status guard the write, so an action taken
        // on a draft that changed elsewhere is refused instead of applied.
        const guard = { draftId: draft.id, expectedRevision: draft.revision, expectedStatus: draft.status };
        const result =
          action === "approve"
            ? await approveDraftAction(guard)
            : action === "skip"
              ? await skipDraftAction(guard)
              : await restoreDraftAction({ draftId: draft.id });

        if (!result.ok) {
          showRequestError(result.message);
        } else if (action === "approve" && result.message) {
          toast.success(result.message);
        }
      } catch {
        showRequestError(STUDIO_ACTION_FAILED_MESSAGE);
      } finally {
        await refresh();
        busyRef.current.delete(draft.id);
        setBusyIds(new Set(busyRef.current));
      }
    },
    [refresh],
  );

  return { busyIds, review };
}

// A draft card with the actions its state allows. Edit swaps the text for the
// editor; the card's own actions hide while it is open. A change being written
// on this computer shows its progress on the card.
export function StudioDraft({
  draft,
  isBusy,
  isEditing,
  isSelected,
  localWriter,
  now,
  onEditChange,
  onReview,
  onSelect,
  refresh,
  timezone,
}: {
  readonly draft: StudioDraftRecord;
  readonly timezone: string;
  readonly now: Date;
  readonly isSelected: boolean;
  readonly isBusy: boolean;
  readonly isEditing: boolean;
  readonly localWriter: LocalWriter;
  readonly onSelect: () => void;
  readonly onReview: (action: DraftReview) => void;
  readonly onEditChange: (editing: boolean) => void;
  readonly refresh: () => Promise<void>;
}) {
  const editing = isEditing && canApply("edit", draft.status);
  const localRevision = localWriter.revisions[draft.id];
  // Approve hides while harpy revises the draft (see canReview), here or on
  // this computer.
  const allows = (action: Parameters<typeof canApply>[0]) =>
    !editing && canReview(draft, action, now) && !(action === "approve" && localRevision);
  const { holdRevisionRun } = localWriter;

  // Unmounting the card stops its local revision.
  useEffect(() => holdRevisionRun(draft.id), [holdRevisionRun, draft.id]);

  return (
    <div className="scroll-m-4" id={draftElementId(draft.id)} onClickCapture={onSelect}>
      <DraftCard
        imageUrl={draft.imageUrl ?? undefined}
        isBusy={isBusy}
        isSelected={isSelected}
        isWorking={localRevision !== undefined || isRevising(draft, now)}
        meta={draftMeta(draft, timezone)}
        onApprove={allows("approve") ? () => onReview("approve") : undefined}
        onEdit={allows("edit") ? () => onEditChange(true) : undefined}
        onRestore={allows("restore") ? () => onReview("restore") : undefined}
        onSkip={allows("skip") ? () => onReview("skip") : undefined}
        platform={draft.platform}
        status={toDisplayStatus(draft.status)}
        text={draft.text}
        warnings={draftWarnings(draft)}
        workingLabel={localRevision ? localTargetLine(localRevision.label, localRevision.state) : undefined}
      >
        {editing ? (
          <DraftEditor
            draft={draft}
            localWriter={localWriter}
            onClose={() => onEditChange(false)}
            refresh={refresh}
          />
        ) : undefined}
      </DraftCard>
      <GenerateImage draft={draft} refresh={refresh} />
      <PublishStatus draft={draft} refresh={refresh} timezone={timezone} />
    </div>
  );
}

// A post draft keeps its image prompt until someone asks for the image, so a
// draft with a prompt and no image offers a Generate image button.
function GenerateImage({ draft, refresh }: { readonly draft: StudioDraftRecord; readonly refresh: () => Promise<void> }) {
  const [generating, setGenerating] = useState(false);

  if (!draft.imagePrompt?.trim() || draft.mediaIds.length > 0 || draft.status !== "pending_review") return null;

  async function generate() {
    if (generating) return;
    setGenerating(true);
    try {
      const result = await generateDraftImageAction({ draftId: draft.id, expectedRevision: draft.revision });
      if (result.ok) toast.success("Image added to the draft.");
      else showRequestError(result.message);
    } catch {
      showRequestError(STUDIO_ACTION_FAILED_MESSAGE);
    } finally {
      await refresh();
      setGenerating(false);
    }
  }

  return (
    <div className="mt-1 px-1">
      <Button disabled={generating} onClick={generate} size="sm" type="button" variant="outline">
        {generating ? "Generating image..." : "Generate image"}
      </Button>
    </div>
  );
}

// Where a draft stands in publishing, under its card.
function PublishStatus({
  draft,
  refresh,
  timezone,
}: {
  readonly draft: StudioDraftRecord;
  readonly timezone: string;
  readonly refresh: () => Promise<void>;
}) {
  const [retrying, setRetrying] = useState(false);
  const label = PLATFORMS[draft.platform].label;

  async function retry() {
    if (retrying) return;
    setRetrying(true);
    try {
      const result = await retryDraftAction({ draftId: draft.id, expectedRevision: draft.revision });
      if (result.ok) toast.success(result.message);
      else showRequestError(result.message);
    } catch {
      showRequestError(STUDIO_ACTION_FAILED_MESSAGE);
    } finally {
      await refresh();
      setRetrying(false);
    }
  }

  let line: ReactNode = null;
  if (draft.status === "scheduled" || draft.status === "publishing") {
    if (draft.scheduledAt) line = `Scheduled · ${formatLocalTime(draft.scheduledAt, timezone)}`;
  } else if (draft.status === "published") {
    line = (
      <>
        Posted ·{" "}
        {draft.externalUrl ? (
          <a className="text-foreground underline underline-offset-4" href={draft.externalUrl} rel="noreferrer" target="_blank">
            View post
          </a>
        ) : (
          "View post"
        )}
      </>
    );
  } else if (draft.status === "failed") {
    line = `Couldn't post · ${draft.error ?? "Something went wrong."}`;
  } else if (draft.status === "approved") {
    line = `Waiting for ${label} to be connected`;
  }

  if (!line) return null;

  return (
    <div className="mt-1 flex flex-wrap items-center gap-2 px-1 text-small text-muted-foreground">
      <span>{line}</span>
      {draft.status === "failed" ? (
        <Button disabled={retrying} onClick={retry} size="sm" type="button" variant="outline">
          Retry
        </Button>
      ) : null}
    </div>
  );
}
