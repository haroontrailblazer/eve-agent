"use client";

import { useState } from "react";
import { toast } from "sonner";
import { rescheduleDraftAction, retryDraftAction } from "@/app/actions/calendar";
import { skipDraftAction } from "@/app/actions/studio";
import { PlatformChip } from "@/components/harpy/platform-chip";
import { showRequestError } from "@/components/harpy/show-request-error";
import { StatusChip } from "@/components/harpy/status-chip";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { isoToLocalInput, type CalendarItem } from "@/lib/calendar/view-model";
import { toDisplayStatus } from "@/lib/drafts/state";
import { PLATFORMS } from "@/lib/platforms";

const ACTION_FAILED_MESSAGE = "Something went wrong. Try again.";

// One scheduled, posted, failed or waiting post, with the actions its state allows.
export function PostDialog({
  item,
  onChanged,
  onClose,
  timezone,
}: {
  readonly item: CalendarItem | null;
  readonly timezone: string;
  readonly onClose: () => void;
  readonly onChanged: () => Promise<void>;
}) {
  return (
    <Dialog onOpenChange={(open) => (open ? undefined : onClose())} open={item !== null}>
      <DialogContent>
        {item ? (
          <PostDetails item={item} key={item.draftId} onChanged={onChanged} onClose={onClose} timezone={timezone} />
        ) : null}
      </DialogContent>
    </Dialog>
  );
}

function PostDetails({
  item,
  onChanged,
  onClose,
  timezone,
}: {
  readonly item: CalendarItem;
  readonly timezone: string;
  readonly onClose: () => void;
  readonly onChanged: () => Promise<void>;
}) {
  const [local, setLocal] = useState(() => isoToLocalInput(item.time, timezone));
  const [busy, setBusy] = useState(false);
  const label = PLATFORMS[item.platform].label;
  const canReschedule = item.status === "scheduled" || item.status === "failed" || item.status === "approved";
  const canRetry = item.status === "failed";
  // An approved draft can wait here for good (approved long ago), so it can be skipped too.
  const canSkip = item.status === "scheduled" || item.status === "failed" || item.status === "approved";

  async function run(action: () => Promise<{ ok: boolean; message?: string }>) {
    if (busy) return;
    setBusy(true);
    try {
      const result = await action();
      if (result.ok) {
        if (result.message) toast.success(result.message);
        onClose();
      } else {
        showRequestError(result.message ?? ACTION_FAILED_MESSAGE);
      }
    } catch {
      showRequestError(ACTION_FAILED_MESSAGE);
    } finally {
      await onChanged();
      setBusy(false);
    }
  }

  return (
    <>
      <DialogHeader>
        <DialogTitle>{label} post</DialogTitle>
        <DialogDescription asChild>
          <div className="flex flex-wrap items-center gap-2">
            <PlatformChip platform={item.platform} />
            <StatusChip status={toDisplayStatus(item.status)} />
          </div>
        </DialogDescription>
      </DialogHeader>
      <p className="max-h-64 overflow-y-auto whitespace-pre-wrap text-body text-foreground">{item.text}</p>
      {item.url ? (
        <a
          className="text-small text-foreground underline underline-offset-4"
          href={item.url}
          rel="noreferrer"
          target="_blank"
        >
          Open post
        </a>
      ) : null}
      {item.error ? <p className="text-small text-muted-foreground">{item.error}</p> : null}
      {canReschedule ? (
        <div className="flex flex-wrap items-center gap-2">
          <Input
            aria-label="New time"
            className="w-auto"
            onChange={(event) => setLocal(event.target.value)}
            type="datetime-local"
            value={local}
          />
          <Button
            disabled={busy || local === ""}
            onClick={() => run(() => rescheduleDraftAction({ draftId: item.draftId, local }))}
            size="sm"
            type="button"
            variant="outline"
          >
            Reschedule
          </Button>
        </div>
      ) : null}
      {canRetry || canSkip ? (
        <div className="flex flex-wrap items-center gap-2">
          {canRetry ? (
            <Button
              disabled={busy}
              onClick={() => run(() => retryDraftAction({ draftId: item.draftId, expectedRevision: item.revision }))}
              size="sm"
              type="button"
            >
              Retry
            </Button>
          ) : null}
          {canSkip ? (
            <Button
              disabled={busy}
              onClick={() =>
                run(() =>
                  skipDraftAction({
                    draftId: item.draftId,
                    expectedRevision: item.revision,
                    expectedStatus: item.status,
                  }),
                )
              }
              size="sm"
              type="button"
              variant="ghost"
            >
              Skip
            </Button>
          ) : null}
        </div>
      ) : null}
    </>
  );
}
