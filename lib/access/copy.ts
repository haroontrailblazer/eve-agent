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
