import type { AccessDecision } from "@/lib/access/types";

export function waitingScreenCopy(
  state: "pending" | "rejected",
  email: string,
): { title: string; body: string } {
  if (state === "pending") {
    return {
      body: `You asked as ${email}. Check back later.`,
      title: "Your request is with the owner",
    };
  }

  return { body: `You asked as ${email}.`, title: "Your request wasn't approved" };
}

export const SWITCH_ACCOUNT_LABEL = "Use a different Vercel account";

export function switchAccountHint(email: string): string {
  return `Sign out at vercel.com first. Otherwise Vercel signs you straight back in as ${email}.`;
}

export const SIGN_IN_TITLE = "Sign in to harpy";
export const SIGN_IN_DESCRIPTION = "New here? Signing in asks harpy's owner for access.";

export const ACCESS_COPY = {
  empty: {
    approved: "No one else has access yet.",
    rejected: "No rejected requests.",
    waiting: "No one is waiting.",
  },
  failed: "Couldn't update access. Try again.",
  notOwner: "Only harpy's owner can manage access.",
  pageDescription:
    "Everyone who signed in to ask for access. Each person you approve gets their own private brand.",
  self: "You can't change your own access.",
  stale: "That request changed. Refresh and try again.",
} as const;

export function decisionToast(decision: AccessDecision, name: string): string {
  if (decision === "approve") return `${name} can use harpy now.`;
  if (decision === "reject") return `${name}'s request was rejected.`;
  return `${name} no longer has access.`;
}

export function removeConfirmCopy(name: string) {
  return {
    body: "They lose access to harpy right away. Their brand and everything in it are kept, and you can approve them again later.",
    confirmLabel: "Remove",
    pendingLabel: "Removing...",
    title: `Remove ${name}?`,
  };
}
