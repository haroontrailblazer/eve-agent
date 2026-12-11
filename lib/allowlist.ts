// Who the owner is, and who starts out approved. The owner (HARPY_OWNER_EMAIL)
// is always approved. HARPY_ALLOWED_EMAILS sets only the starting status of a
// new account: it never overrides a stored decision, so the owner can still
// remove a pre-approved person. Everyone else signs in and waits for approval.
// A missing owner means nobody can approve anyone.

export type Env = Readonly<Record<string, string | undefined>>;

function normalizeEmail(value: string | null | undefined): string | null {
  const normalized = value?.trim().toLowerCase();

  return normalized ? normalized : null;
}

export function getOwnerEmail(env: Env = process.env): string | null {
  return normalizeEmail(env.HARPY_OWNER_EMAIL);
}

export function isOwnerEmail(email: string | null | undefined, env: Env = process.env): boolean {
  const normalized = normalizeEmail(email);

  return normalized !== null && normalized === getOwnerEmail(env);
}

export function isPreApprovedEmail(email: string | null | undefined, env: Env = process.env): boolean {
  const normalized = normalizeEmail(email);

  if (normalized === null) return false;

  return (env.HARPY_ALLOWED_EMAILS ?? "")
    .split(",")
    .map(normalizeEmail)
    .includes(normalized);
}
