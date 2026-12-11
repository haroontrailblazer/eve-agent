"use client";

import { useState } from "react";
import { HarpyLogo } from "@/app/_components/harpy-logo";
import { showRequestError } from "@/components/harpy/show-request-error";
import { VercelIcon } from "@/components/icons";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { SWITCH_ACCOUNT_LABEL, switchAccountHint, waitingScreenCopy } from "@/lib/access/copy";
import { authClient } from "@/lib/auth-client";

// Shown in place of the app to someone whose request isn't approved yet.
export function AccessWaitingScreen({
  email,
  state,
}: {
  readonly email: string;
  readonly state: "pending" | "rejected";
}) {
  const [busy, setBusy] = useState(false);
  const { body, title } = waitingScreenCopy(state, email);

  async function switchAccount() {
    if (busy) return;

    setBusy(true);

    try {
      const result = await authClient.signOut();

      if (result.error) {
        throw new Error(result.error.message ?? "Could not sign out.");
      }

      window.location.assign("/");
    } catch {
      showRequestError("Could not sign out.");
      setBusy(false);
    }
  }

  return (
    <main className="flex min-h-dvh items-center justify-center bg-background px-4 py-10 text-foreground">
      <Card className="w-full max-w-md gap-4 p-6">
        <HarpyLogo className="size-8" />
        <h1 className="text-title font-semibold">{title}</h1>
        <p className="text-body text-muted-foreground">{body}</p>
        <Button disabled={busy} onClick={switchAccount} type="button" variant="outline">
          <VercelIcon className="size-4" />
          {SWITCH_ACCOUNT_LABEL}
        </Button>
        <p className="text-small text-muted-foreground">{switchAccountHint(email)}</p>
      </Card>
    </main>
  );
}
