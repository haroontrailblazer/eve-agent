export type AccessStatus = "pending" | "approved" | "rejected";
export type AccessDecision = "approve" | "reject" | "remove";
export type AccessUser = { readonly id: string; readonly email: string };
export type AccessRequestRow = {
  readonly userId: string;
  readonly name: string;
  readonly email: string;
  readonly image: string | null;
  readonly status: AccessStatus;
  readonly requestedAt: string;
  readonly decidedAt: string | null; // ISO
};
export type ViewerAccess =
  | { readonly state: "signed-out"; readonly email: null }
  | { readonly state: AccessStatus; readonly email: string };
