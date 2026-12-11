"use client";

import { useRouter } from "next/navigation";
import { useCallback, useEffect, useState, type ReactNode } from "react";
import { toast } from "sonner";
import { decideAccessAction, listAccessRequestsAction } from "@/app/actions/access";
import { PageHeader } from "@/components/harpy/page-header";
import { ConfirmActionButton } from "@/components/harpy/confirm-action-button";
import { showRequestError } from "@/components/harpy/show-request-error";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { ACCESS_COPY, decisionToast, removeConfirmCopy } from "@/lib/access/copy";
import type { AccessDecision, AccessRequestRow } from "@/lib/access/types";
import {
  accessDecisionsFor,
  accessDisplayName,
  accessRowTime,
  groupAccessRequests,
} from "@/lib/access/view";

type Loaded =
  | { readonly ok: true; readonly requests: AccessRequestRow[] }
  | { readonly ok: false; readonly message: string };

export function AccessView() {
  const router = useRouter();
  const [state, setState] = useState<Loaded | null>(null);
  const [busyUserId, setBusyUserId] = useState<string | null>(null);

  const load = useCallback(async () => {
    setState(await listAccessRequestsAction());
  }, []);

  useEffect(() => {
    let cancelled = false;

    void listAccessRequestsAction().then((next) => {
      if (!cancelled) setState(next);
    });

    return () => {
      cancelled = true;
    };
  }, []);

  // Returns the failure message, or null when the decision landed. Either way
  // the list reloads and the shell refreshes so the sidebar count follows.
  async function decide(row: AccessRequestRow, decision: AccessDecision): Promise<string | null> {
    setBusyUserId(row.userId);

    try {
      const result = await decideAccessAction({ decision, userId: row.userId });

      if (result.ok) {
        toast.success(decisionToast(decision, accessDisplayName(row)));
      }

      return result.ok ? null : result.message;
    } catch {
      return ACCESS_COPY.failed;
    } finally {
      await load().catch(() => {});
      router.refresh();
      setBusyUserId(null);
    }
  }

  if (state === null) {
    return <Skeleton className="h-40 w-full" />;
  }

  if (!state.ok) {
    return (
      <Card className="p-4">
        <p className="text-small text-muted-foreground">{state.message}</p>
      </Card>
    );
  }

  const groups = groupAccessRequests(state.requests);
  const now = new Date();
  const sections = [
    { key: "waiting", rows: groups.waiting, title: "Waiting" },
    { key: "approved", rows: groups.approved, title: "Approved" },
    { key: "rejected", rows: groups.rejected, title: "Rejected" },
  ] as const;

  return (
    <>
      <PageHeader description={ACCESS_COPY.pageDescription} title="Access" />
      {sections.map((section) => (
        <Section key={section.key} title={section.title}>
          <Card className="gap-0 p-0">
            {section.rows.length === 0 ? (
              <p className="p-4 text-small text-muted-foreground">{ACCESS_COPY.empty[section.key]}</p>
            ) : (
              <ul className="divide-y">
                {section.rows.map((row) => (
                  <AccessRow
                    busy={busyUserId === row.userId}
                    decide={decide}
                    key={row.userId}
                    now={now}
                    row={row}
                  />
                ))}
              </ul>
            )}
          </Card>
        </Section>
      ))}
    </>
  );
}

function Section({ children, title }: { readonly title: string; readonly children: ReactNode }) {
  return (
    <section className="flex flex-col gap-3">
      <h2 className="text-heading text-foreground">{title}</h2>
      {children}
    </section>
  );
}

function AccessRow({
  busy,
  decide,
  now,
  row,
}: {
  readonly busy: boolean;
  readonly decide: (row: AccessRequestRow, decision: AccessDecision) => Promise<string | null>;
  readonly now: Date;
  readonly row: AccessRequestRow;
}) {
  const name = accessDisplayName(row);

  return (
    <li className="flex flex-col gap-3 p-4 sm:flex-row sm:items-center sm:justify-between">
      <div className="flex min-w-0 items-center gap-3">
        <Avatar className="size-9">
          {row.image ? <AvatarImage alt="" src={row.image} /> : null}
          <AvatarFallback>{name.charAt(0).toUpperCase()}</AvatarFallback>
        </Avatar>
        <div className="min-w-0">
          <p className="truncate text-body font-medium text-foreground">{name}</p>
          <p className="truncate text-small text-muted-foreground">{row.email}</p>
          <p className="text-meta text-muted-foreground">{accessRowTime(row, now)}</p>
        </div>
      </div>
      <div className="flex shrink-0 gap-2">
        {accessDecisionsFor(row.status).map((decision) => {
          if (decision === "remove") {
            const copy = removeConfirmCopy(name);

            return (
              <ConfirmActionButton
                confirmBody={copy.body}
                confirmLabel={copy.confirmLabel}
                confirmTitle={copy.title}
                key={decision}
                label="Remove"
                onConfirm={async () => {
                  const failure = await decide(row, "remove");

                  if (failure) throw new Error(failure);
                }}
                pendingLabel={copy.pendingLabel}
              />
            );
          }

          return (
            <Button
              disabled={busy}
              key={decision}
              onClick={() =>
                void decide(row, decision).then((failure) => {
                  if (failure) showRequestError(failure);
                })
              }
              size="sm"
              type="button"
              variant={decision === "approve" ? "default" : "outline"}
            >
              {decision === "approve" ? "Approve" : "Reject"}
            </Button>
          );
        })}
      </div>
    </li>
  );
}
