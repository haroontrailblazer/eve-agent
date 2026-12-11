# harpy access requests Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Anyone can sign in to harpy with Vercel to ask for access. The owner approves, rejects or removes people on an owner-only Access page, with no env edits or redeploys. Each approved person works in their own private brand.

**Architecture:**
- **One status per user.** A new `user_access` table holds `pending`, `approved` or `rejected`. `getAccessStatus` (`lib/access/status.ts`) applies the design's three rules in order: the owner is always approved, then the row decides, then a missing row is created from `HARPY_ALLOWED_EMAILS`. Reads are never cached across requests.
- **Everyone signs in, nothing else opens.** The Better Auth allowlist hooks go. The existing gates now check status: `getServerViewer` (every server action and API route), `getBrandIdForUser` (every brand lookup, eve web auth included) and `resolveChannelAuth` (WhatsApp and Slack) return nothing for anyone who isn't approved.
- **Own brand.** An approved person without a membership gets `ensureOwnerBrand(theirOwnId)`. Existing memberships still win.
- **Shell.** A separate `getViewerAccess()` returns `{ state, email }`. The app bootstrap carries it, and `AppShell` swaps the whole app for a waiting screen when the state is `pending` or `rejected`.
- **Access page.** Owner-only list and decide functions live in `lib/access/admin.ts` and run behind thin server actions. Every state change is one conditional `update ... returning`.
- **Slack.** A small `slack_thread` table remembers which brand started each thread. A turn from another brand is refused.

**Tech Stack:** Next.js 16.2.6 (server actions, cacheComponents app shell), React 19.2.6, eve 0.82.0 (`eve/channels/auth` `ForbiddenError`, `eve/channels/slack` hooks), Better Auth 1.5.5, Drizzle 0.45.1 and drizzle-kit 0.31.9 on Neon (neon-http, no transactions), vitest 5.0.5, lucide-react 1.16.0.

**Spec:** `docs/superpowers/specs/2026-12-11-harpy-access-requests-design.md`. Read all of it. This plan builds on the unmerged stage 4 branch: `harpy-access-requests` at `8290931`, with migrations up to `0012`. It settles the spec's "Left to the builder" items, plus four other calls, with reasons:
- **Status rows are written lazily only. There is no Better Auth `user.create.after` hook.** The spec already needs the lazy path for old accounts and failed hook writes, so one path covers every case. The first status read happens on the page load right after the OAuth callback, so `requested_at` is still the sign-in time.
- **Vercel's account chooser can't be forced.** In Better Auth 1.5.5 the vercel provider (`@better-auth/core/src/social-providers/vercel.ts`) passes only `state`, `scopes`, `codeVerifier` and `redirectURI` to `createAuthorizationURL`, so a `prompt` option never reaches Vercel. No local Vercel doc confirms that `https://vercel.com/oauth/authorize` accepts `prompt` either. So the plan builds the spec's fallback: "Use a different Vercel account" signs out of harpy, and the screen tells the person to sign out at vercel.com first.
- **Slack thread brand lives in a `slack_thread` table** (`thread_key` → `brand_id`), added to the same migration 0013. The key is eve's own continuation address, `<channelId>:<threadTs>`. The table has no TTL, survives redeploys, and works without Redis. eve can replace a stranded session after a redeploy, so eve's session state can't be the record.
- **Slack threads that already have an eve session but no stored brand belong to the owner's brand.** Until this change every brand member was in the owner's brand, so every existing thread is the owner's.
- **Slack replies from another brand.** A mention or DM gets the spec's line. A plain message in the thread (no mention) is dropped silently, as an unlinked person's is today, so harpy never answers every remark in a busy thread. HITL answers (`onInputResponse`) follow the same thread rule: eve's Slack docs require the same policy there, or a click could resume the owner's session.
- **Addition: a removed person's brand goes quiet.** Without this, stage 4 jobs keep publishing a removed person's scheduled posts on the owner's X app credits and keep sending WhatsApp messages from the owner's number. The job dispatcher now holds every job of a brand whose owner isn't approved and checks again an hour later, so the jobs resume if access is given back.
- **`getBrandIdForUser` checks status itself on every call, before its 5-minute cache.** eve web auth relies on that check through the existing `BrandAccessError` → `ForbiddenError` mapping, so a forgotten gate on a future path still can't reach a brand.

**eve docs to read before the matching task** (under `node_modules/eve/docs/`):
- Task 4: `guides/auth-and-route-protection.md` ("The ordered auth walk").
- Task 5: `channels/slack.mdx` ("Message hooks", "Restrict who can invoke the agent", "Continue conversations without repeated mentions").

## Global Constraints

- **Owner calls (decided; build as written):**
  - Signing in is the request.
  - Each approved person gets their own brand.
  - Remove always works, even on pre-approved emails.
  - A Slack thread stays with the brand that started it.
  - The owner hears about requests only through a sidebar count. There is no WhatsApp ping.
- **eve docs.** Read the guide named above before you write code that touches eve.
- **Lowercase names.** Write "eve" and "harpy" in lowercase in UI copy, docs, comments and Slack replies.
- **Copy.**
  - User-facing copy uses sentence case and straight quotes (`'` and `"`), with no em dashes, en dashes or curly quotes.
  - Access copy lives in `lib/access/copy.ts`. Slack copy stays in `SLACK_COPY` (`lib/slack-auth.ts`).
  - Every string in the Copy table below is exact.
- **Shared database.** Production, preview and `.env.local` all use one Neon database. No task runs `pnpm db:migrate`, `pnpm db:push`, evals, `pnpm dev`, or any script that reads `.env.local`. Signing in locally would write `user` and `user_access` rows to production.
  - Tests mock `@/lib/db/client` (raw SQL stores, rendered with `PgDialect`) or the store modules.
  - `drizzle-kit generate` is fine because it only diffs snapshots.
  - The owner runs `! pnpm db:migrate:production` themselves before merging.
- **Verification.** `pnpm test && pnpm typecheck && pnpm build && pnpm eve:build`.
- **Versions.** No new dependencies.
- **Atomic writes.** neon-http has no transactions. Every state change is one conditional `update ... returning`, or an `insert ... on conflict`.
- **Tables.**
  - Timestamps use `tstz(...)`.
  - Enums are `text` with `.$type<...>()`.
  - Both new tables go into `REQUIRED_TABLES`, alphabetically.
  - They use natural primary keys (`user_id`, `thread_key`), not `randomUUID()`.
- **One gate.**
  - `getServerViewer`, `getBrandIdForUser` and `resolveChannelAuth` are the only places that authorize a person.
  - `getViewerAccess` feeds the shell only and must never authorize anything.
  - No code caches an access status across requests.
- **Owner identity.** `isOwnerEmail` compares trimmed, lowercased emails. The status rules never write a `user_access` row for the owner.
- **Commits.** Every commit message ends with the trailer line. For example:
  ```bash
  git commit -m "feat(access): status rules" -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
  ```
- **Environment.** The machine runs Windows 11. Commands are written for Git Bash, and `pnpm` scripts run the same in PowerShell.

**Constants:**

| Constant | Value | File |
|---|---|---|
| `HELD_JOB_DELAY_MS` | `3_600_000` | `lib/jobs/handlers.ts` |
| brand-id cache | 5 minutes (unchanged) | `lib/brand-access.ts` |

**Access transitions** (`ACCESS_TRANSITIONS` in `lib/access/status.ts`):

| Decision | From | To |
|---|---|---|
| `approve` | `pending`, `rejected` | `approved` |
| `reject` | `pending` | `rejected` |
| `remove` | `approved` | `rejected` |

**Copy** (exact):

| Where | Name | Text |
|---|---|---|
| Waiting screen | `waitingScreenCopy("pending", email)` | title `Your request is with the owner`, body `` `You asked as ${email}. Check back later.` `` |
| Waiting screen | `waitingScreenCopy("rejected", email)` | title `Your request wasn't approved`, body `` `You asked as ${email}.` `` |
| Waiting screen | `SWITCH_ACCOUNT_LABEL` | `Use a different Vercel account` |
| Waiting screen | `switchAccountHint(email)` | `` `Sign out at vercel.com first. Otherwise Vercel signs you straight back in as ${email}.` `` |
| Sign-in modal | `SIGN_IN_TITLE` | `Sign in to harpy` |
| Sign-in modal | `SIGN_IN_DESCRIPTION` | `New here? Signing in asks harpy's owner for access.` |
| Access actions | `ACCESS_COPY.notOwner` | `Only harpy's owner can manage access.` |
| Access actions | `ACCESS_COPY.self` | `You can't change your own access.` |
| Access actions | `ACCESS_COPY.stale` | `That request changed. Refresh and try again.` |
| Access actions | `ACCESS_COPY.failed` | `Couldn't update access. Try again.` |
| Access page | `ACCESS_COPY.pageDescription` | `Everyone who signed in to ask for access. Each person you approve gets their own private brand.` |
| Access page | `ACCESS_COPY.empty` | waiting `No one is waiting.`, approved `No one else has access yet.`, rejected `No rejected requests.` |
| Access page | `decisionToast(decision, name)` | approve `` `${name} can use harpy now.` ``, reject `` `${name}'s request was rejected.` ``, remove `` `${name} no longer has access.` `` |
| Access page | Remove confirm | title `` `Remove ${name}?` ``, body `They lose access to harpy right away. Their brand and everything in it are kept, and you can approve them again later.`, confirm `Remove`, pending `Removing...` |
| Slack | `SLACK_COPY.otherBrandThread` | `This thread belongs to someone else's harpy. Message me directly.` |
| `/auth/error` | `not_allowed` | title `This account can't use harpy yet`, body `harpy's owner hasn't approved this account. Open harpy to see where your request stands.`, `showSetupLinks: false` |
| Brand access | `BrandAccessError("not_allowed").message` | `This account doesn't have access to harpy.` |

## Review Focus

1. **A removed person who still has harpy open in a tab.** Their next server action, API call or chat turn is refused within seconds, even though their brand id sits in the 5-minute cache. Pinned in Task 3 ("refuses a removed user whose brand id is cached") and Task 4 (`getServerViewer` is null for `rejected`).
2. **The owner's Vercel email differs from `HARPY_OWNER_EMAIL` only by case or spaces** (`" Owner@X.com "`). They are still the owner: approved, no row written, never shown the waiting screen. Pinned in Task 2.
3. **Two decisions on one request at once** (a double click, two tabs, or Approve in one tab while another Removes). Exactly one write lands. The other gets "That request changed. Refresh and try again." and the status never flips back. Pinned in Task 1 (the `status in (...)` guard) and Task 7 (the stale reply).
4. **An old Slack thread from before this change.** It has an eve session but no stored brand. If an approved person from another brand replies or clicks an approval in it first, they are refused, and the thread is recorded as the owner's. Pinned in Task 5.
5. **A pre-approved email (`HARPY_ALLOWED_EMAILS`) that the owner removes, or that is later taken off the list.** Remove sticks, and editing the env list never overrides a row. Pinned in Task 2.

---

### Task 1: Tables and the access store

**Files:**
- Modify: `lib/db/schema.ts` (add `userAccess`, `slackThread`)
- Create: `lib/db/migrations/0013_access_requests.sql`, `lib/db/migrations/meta/0013_snapshot.json` (generated; `_journal.json` updates)
- Modify: `lib/db/client.ts` (`REQUIRED_TABLES`)
- Create: `lib/access/types.ts`, `lib/access/store.ts`
- Test: `lib/access/store.test.ts`. The existing `lib/db/client.test.ts` already fails until `REQUIRED_TABLES` lists the new tables.

**Interfaces:**
- Produces, in `lib/access/types.ts`:
  ```ts
  export type AccessStatus = "pending" | "approved" | "rejected";
  export type AccessDecision = "approve" | "reject" | "remove";
  export type AccessUser = { readonly id: string; readonly email: string };
  export type AccessRequestRow = {
    readonly userId: string; readonly name: string; readonly email: string; readonly image: string | null;
    readonly status: AccessStatus; readonly requestedAt: string; readonly decidedAt: string | null; // ISO
  };
  export type ViewerAccess =
    | { readonly state: "signed-out"; readonly email: null }
    | { readonly state: AccessStatus; readonly email: string };
  ```
- Produces, in `lib/access/store.ts` (raw `db.execute(sql\`...\`)` in the style of `lib/jobs/store.ts`):
  - `findAccessStatus(userId: string): Promise<AccessStatus | null>`.
  - `createAccessRow(userId: string, status: AccessStatus): Promise<AccessStatus>` returns the status that is stored. It runs `insert ... on conflict ("user_id") do nothing returning "status"`. When nothing comes back, it reads the row that won.
  - `setAccessStatus(input: { readonly userId: string; readonly from: readonly AccessStatus[]; readonly to: AccessStatus; readonly decidedByUserId: string }): Promise<boolean>` is one `update` that sets `status`, `decided_at = now()` and `decided_by_user_id`, guarded by `where "user_id" = $ and "status" in (...)`, with `returning "user_id"`. It is true when a row came back. Build the list with `sql.join` as `statusList` in `lib/review.ts` does.
  - `listAccessRequests(): Promise<AccessRequestRow[]>` reads every row joined to `"user"` (name, email, image).
  - `countWaitingRequests(excludeUserId: string): Promise<number>` counts rows with `status = 'pending'` and `user_id <> excludeUserId`.

- [ ] **Step 1: Add the tables to `lib/db/schema.ts`**

  | Table | Columns | Indexes |
  |---|---|---|
  | `user_access` | `user_id` (text PK, FK `user.id` cascade), `status` (`AccessStatus`, not null), `requested_at` (tstz, not null, default now), `decided_at` (tstz, null), `decided_by_user_id` (text, FK `user.id` set null) | `idx_user_access_status_requested` on (`status`, `requested_at`) |
  | `slack_thread` | `thread_key` (text PK), `brand_id` (text, not null, FK `brand.id` cascade), `created_at` (tstz, not null, default now) | none |

  Import `AccessStatus` with `import type`. Export the `UserAccess` and `SlackThread` inferred types.

- [ ] **Step 2: Generate the migration.** Run `pnpm drizzle-kit generate --name access_requests`. Expected: `lib/db/migrations/0013_access_requests.sql` with two `CREATE TABLE`s, one `CREATE INDEX`, and `ALTER TABLE ... ADD CONSTRAINT` foreign keys on the two new tables only. It must have no `DROP` and must not touch any existing table. Read the SQL to confirm.

- [ ] **Step 3: Write the failing tests** in `lib/access/store.test.ts`. Mock `@/lib/db/client` as `{ db: { execute } }` and render SQL with `new PgDialect().sqlToQuery(...)`, as `lib/db/channel-identities.test.ts` does.
  - `findAccessStatus("u1")` with no rows is null. With `{ status: "rejected" }` it is `"rejected"`, and the SQL reads `from "user_access"` filtered on `"user_id" = $`.
  - `createAccessRow("u1", "pending")`:
    - When the insert returns `{ status: "pending" }`, the result is `"pending"` with one `execute` call. The SQL contains `on conflict ("user_id") do nothing` and `returning "status"`.
    - When the insert returns no rows and the read returns `{ status: "rejected" }`, the result is `"rejected"` with two `execute` calls. This covers two tabs loading at once.
  - `setAccessStatus({ userId: "u2", from: ["pending", "rejected"], to: "approved", decidedByUserId: "owner" })` makes one call. The SQL contains `update "user_access"`, `"decided_at" = now()` and `"status" in (`, and the params include `"pending"`, `"rejected"`, `"approved"`, `"owner"`, `"u2"`. It returns true for one returned row and **false for none (Review Focus 3)**.
  - `listAccessRequests()` SQL contains `join "user"`. A row with `requested_at: new Date("2026-12-11T10:00:00Z")` and `decided_at: null` maps to `requestedAt: "2026-12-11T10:00:00.000Z"` and `decidedAt: null`.
  - `countWaitingRequests("owner")` with `{ count: "3" }` returns `3`. The SQL filters `'pending'` and `"user_id" <> $`.

- [ ] **Step 4: Run** `pnpm test lib/access lib/db/client.test.ts`. Expected: FAIL. The store module is missing, and `REQUIRED_TABLES` lacks `slack_thread` and `user_access`.

- [ ] **Step 5: Implement** `lib/access/types.ts` and `lib/access/store.ts`. Add `"slack_thread"` and `"user_access"` to `REQUIRED_TABLES` in alphabetical order.

- [ ] **Step 6: Run** `pnpm test lib/access lib/db && pnpm typecheck`. Expected: PASS.

- [ ] **Step 7: Commit.** `feat(access): user access and slack thread tables`

---

### Task 2: Access status rules

**Files:**
- Modify: `lib/allowlist.ts` (add `isOwnerEmail`, `isPreApprovedEmail`; leave `isEmailAllowed` for Task 4)
- Create: `lib/access/status.ts`
- Test: `lib/allowlist.test.ts` (extend), `lib/access/status.test.ts`

**Interfaces:**
- Consumes: `findAccessStatus` and `createAccessRow` (Task 1).
- Produces, in `lib/allowlist.ts`:
  - `export type Env = Readonly<Record<string, string | undefined>>`. The type exists today but isn't exported. Every `env` parameter defaults to `process.env`.
  - `isOwnerEmail(email: string | null | undefined, env?: Env): boolean` is true only when both the email and `HARPY_OWNER_EMAIL` are non-empty and match after trimming and lowercasing.
  - `isPreApprovedEmail(email: string | null | undefined, env?: Env): boolean` checks `HARPY_ALLOWED_EMAILS` only. The owner isn't in it unless listed there.
- Produces, in `lib/access/status.ts`:
  - `startingAccessStatus(email: string, env?: Env): "approved" | "pending"` (rule 3).
  - `getAccessStatus(user: AccessUser): Promise<AccessStatus>`, which applies these rules in order:
    1. `isOwnerEmail` gives `"approved"` with no store call.
    2. Otherwise `findAccessStatus` decides.
    3. Otherwise it returns `createAccessRow(user.id, startingAccessStatus(user.email))`.
  - `isApproved(user: AccessUser): Promise<boolean>`.
  - `ACCESS_TRANSITIONS: Readonly<Record<AccessDecision, { readonly from: readonly AccessStatus[]; readonly to: AccessStatus }>>`, exactly the table under Global Constraints.

- [ ] **Step 1: Write the failing tests.** Mock `@/lib/access/store`, and use `vi.stubEnv`.
  - `allowlist.test.ts`:
    - **Review Focus 2:** `isOwnerEmail(" Owner@X.com ", { HARPY_OWNER_EMAIL: "owner@x.com" })` is true, and so is `isOwnerEmail("owner@x.com", { HARPY_OWNER_EMAIL: " OWNER@x.com " })`.
    - `isOwnerEmail(null, ...)` is false, and `isOwnerEmail("owner@x.com", {})` is false.
    - `isPreApprovedEmail("A@x.com", { HARPY_ALLOWED_EMAILS: " a@x.com, ,b@x.com" })` is true.
    - `isPreApprovedEmail("o@x.com", { HARPY_OWNER_EMAIL: "o@x.com" })` is false.
  - `status.test.ts`, with `HARPY_OWNER_EMAIL=owner@x.com` and `HARPY_ALLOWED_EMAILS=pre@x.com`:
    - **Review Focus 2:** for the owner `{ id: "u-o", email: " Owner@X.com " }`, the result is `"approved"`, and neither `findAccessStatus` nor `createAccessRow` is called, even when `findAccessStatus` is mocked to `"rejected"`.
    - **Review Focus 5:** for `pre@x.com` with a stored row of `"rejected"`, the result is `"rejected"` and `createAccessRow` is not called.
    - For `gone@x.com`, which isn't on the list, with a stored row of `"approved"`, the result is `"approved"`.
    - For `pre@x.com` with no row, `createAccessRow` is called with `("u-p", "approved")`.
    - For `new@x.com` with no row, it is called with `("u-n", "pending")`.
    - When `createAccessRow` resolves `"rejected"` (another request won), the result is `"rejected"`.
    - With `HARPY_OWNER_EMAIL` unset, `owner@x.com` with no row becomes `"pending"`.
    - `isApproved` is true only for `"approved"`.
    - `ACCESS_TRANSITIONS` equals the table under Global Constraints.

- [ ] **Step 2: Run** `pnpm test lib/allowlist.test.ts lib/access/status.test.ts`. Expected: FAIL.

- [ ] **Step 3: Implement** the helpers and `lib/access/status.ts`. Reuse the existing `normalizeEmail` in `lib/allowlist.ts`.

- [ ] **Step 4: Run** `pnpm test lib/allowlist.test.ts lib/access && pnpm typecheck`. Expected: PASS.

- [ ] **Step 5: Commit.** `feat(access): status rules for owner, pre-approved and requested accounts`

---

### Task 3: Each approved person gets their own brand, and a removed person's brand goes quiet

**Files:**
- Modify: `lib/brand-access-policy.ts`, `lib/brand-access.ts`, `lib/db/brands.ts` (add `findBrandOwner`), `lib/access/status.ts` (add `isBrandOwnerApproved`), `lib/jobs/handlers.ts`
- Test: `lib/brand-access-policy.test.ts`, `lib/brand-access.test.ts`, `lib/access/status.test.ts` (extend), `lib/jobs/handlers.test.ts` (new)

**Interfaces:**
- Consumes: `getAccessStatus` and `isApproved` (Task 2).
- Produces, in `lib/brand-access-policy.ts`:
  ```ts
  export type BrandAccessDecision =
    | { readonly kind: "use-member-brand"; readonly brandId: string }
    | { readonly kind: "ensure-own-brand"; readonly userId: string }
    | { readonly kind: "deny"; readonly reason: "not_allowed" };
  export function decideBrandAccess(input: {
    readonly userId: string; readonly approved: boolean; readonly memberBrandId: string | null;
  }): BrandAccessDecision;
  ```
  The order is: not approved means deny, then the membership wins, then the person gets their own brand. `join-owner-brand`, `ensure-owner-brand`, `owner_not_signed_in` and the `ownerEmail`/`ownerUserId` inputs all go.
- Produces, in `lib/brand-access.ts`:
  - `BrandAccessError` keeps only the code `"not_allowed"`, with the message from the Copy table.
  - `getBrandIdForUser(user)` keeps its signature. It calls `isApproved(user)` on every call, **before** reading the cache. Only `ensure-own-brand` → `ensureOwnerBrand(decision.userId)` creates anything, and it never calls `addBrandMember` or `findUserIdByEmail`.
- Produces, in `lib/db/brands.ts`: `findBrandOwner(brandId: string): Promise<{ readonly id: string; readonly email: string } | null>`, which joins `brand.owner_user_id` to `user`.
- Produces, in `lib/access/status.ts`: `isBrandOwnerApproved(brandId: string): Promise<boolean>`. It is false when the brand has no owner.
- Produces, in `lib/jobs/handlers.ts`:
  - `HELD_JOB_DELAY_MS = 3_600_000`.
  - `holdJobsForInactiveBrands(handlers: JobHandlers, isBrandActive: (brandId: string) => Promise<boolean>): JobHandlers` wraps each handler. For an inactive brand it returns `{ kind: "reschedule", at: new Date(now.getTime() + HELD_JOB_DELAY_MS) }` without calling the handler.
  - `JOB_HANDLERS` becomes the existing five-kind map wrapped with `isBrandOwnerApproved`.

- [ ] **Step 1: Write the failing tests**
  - `brand-access-policy.test.ts` (replace the old cases):
    - Not approved gives `deny`/`not_allowed`, even with a membership.
    - Approved with membership `"b1"` gives `use-member-brand` `"b1"`.
    - Approved with no membership gives `{ kind: "ensure-own-brand", userId: <the input userId> }`. Check this for both `"u-owner"` and `"u-new"`.
  - `brand-access.test.ts` (mock `@/lib/access/status` and keep the `@/lib/db/brands` mock):
    - A member gets `"b1"`.
    - An approved person with no membership gets `` `brand-of-${id}` ``, and `addBrandMember` and `findUserIdByEmail` are never called. This is the anti-goal "a new person lands in the owner's brand".
    - A pending user rejects with `BrandAccessError` code `"not_allowed"`, and `ensureOwnerBrand` is not called.
    - **Review Focus 1:** "refuses a removed user whose brand id is cached". Approve, call once (cached), switch `isApproved` to false, and the next call rejects with `BrandAccessError`.
    - Drop the `owner_not_signed_in` cases.
  - `status.test.ts`:
    - `isBrandOwnerApproved("b1")` with `findBrandOwner` mocked to `{ id: "u1", email: "new@x.com" }` and a stored `"rejected"` is false.
    - With a null owner it is false.
    - With the owner's email it is true.
  - `lib/jobs/handlers.test.ts`:
    - For an inactive brand at `now = 2026-12-11T10:00:00Z`, the wrapped `publish_post` returns `reschedule` at `2026-12-11T11:00:00.000Z`, and the inner handler is not called.
    - For an active brand it returns the inner handler's outcome.
    - `Object.keys(JOB_HANDLERS)` has all five kinds.

- [ ] **Step 2: Run** `pnpm test lib/brand-access-policy.test.ts lib/brand-access.test.ts lib/access lib/jobs/handlers.test.ts`. Expected: FAIL.

- [ ] **Step 3: Implement.** In `lib/brand-access.ts`, drop the `getOwnerEmail` and `findUserIdByEmail` imports. Keep the existing callers that catch `BrandAccessError` compiling. Their `error.code` checks only ever see `"not_allowed"` now.

- [ ] **Step 4: Run** `pnpm test && pnpm typecheck`. Expected: PASS.

- [ ] **Step 5: Commit.** `feat(brands): own brand per approved person and hold jobs of removed brands`

---

### Task 4: The sign-in gate

Read `node_modules/eve/docs/guides/auth-and-route-protection.md` ("The ordered auth walk") first.

**Files:**
- Modify: `lib/auth.ts` (remove `databaseHooks`, `findUserEmail`, `notAllowedError` and the now-unused imports), `lib/session.ts`, `lib/eve-auth.ts`, `lib/channel-auth.ts`, `lib/link-codes.ts`, `lib/allowlist.ts` (remove `getAllowedEmails` and `isEmailAllowed`), `lib/auth-errors.ts`, `lib/setup.ts` (the `HARPY_OWNER_EMAIL` comment now says nobody can approve anyone without it), `app/api/media/upload/route.ts` (the comment now says `getServerViewer` checks access)
- Test: `lib/session.test.ts` (new), `lib/eve-auth.test.ts` (new), `lib/channel-auth.test.ts`, `lib/link-codes.test.ts`, `lib/allowlist.test.ts`, `lib/auth-errors.test.ts`

**Interfaces:**
- Consumes: `isApproved` (Task 2), and `getBrandIdForUser` with its status check (Task 3).
- Produces:
  - `getServerViewer(setupStatus?)` keeps its signature and returns a viewer only when `isApproved({ id, email })` holds.
  - `betterAuthEveAuth` drops its own email check. A user who isn't approved reaches `getBrandIdForUser`, which throws `BrandAccessError("not_allowed")`, and the existing catch turns that into `ForbiddenError({ code: "not_allowed", message })`. Keep the "throw rather than return null" comment.
  - `resolveChannelAuth` and `redeemLinkCode` call `isApproved({ id: <userId>, email })` where they called `isEmailAllowed`.
  - `lib/allowlist.ts` now exports only `getOwnerEmail`, `isOwnerEmail` and `isPreApprovedEmail`. Rewrite the file comment to say that `HARPY_ALLOWED_EMAILS` sets only the starting status.

- [ ] **Step 1: Write the failing tests**
  - `lib/session.test.ts` mocks `next/headers` (`headers` resolves `new Headers()`), `@/lib/auth` (`auth.api.getSession`), `@/lib/setup` (`getSetupStatus`) and `@/lib/access/status`:
    - With an approved user `{ id: "u1", email: "a@x.com", name: "A", image: null }`, the viewer is `{ email: "a@x.com", id: "u1", image: null, name: "A" }`.
    - **Review Focus 1:** `pending` gives null, and `rejected` gives null.
    - No session gives null.
    - When `appReady: false`, the result is null and `getSession` is not called.
    - When `isApproved` throws, the result is null.
  - `lib/eve-auth.test.ts` mocks `@/lib/auth`, `@/lib/setup` (`isAppConfigured` true) and `@/lib/brand-access` (the real `BrandAccessError` class, with `getBrandIdForUser` mocked):
    - A session whose brand lookup throws `new BrandAccessError("not_allowed")` rejects with a `ForbiddenError` (from `eve/channels/auth`) whose code is `"not_allowed"`.
    - An approved user resolves with `attributes.brandId` `"b1"` and `channel` `"web"`.
    - No session resolves null.
  - `channel-auth.test.ts` mocks `@/lib/access/status`:
    - A linked identity with `isApproved` false gives null.
    - With true, it gives the principal as before.
    - The WhatsApp owner auto-link case is unchanged.
  - `link-codes.test.ts`: redeeming a valid code for a user with `isApproved` false gives `{ ok: false, reason: "invalid" }`, and `linkIdentity` is not called.
  - `allowlist.test.ts`: delete the `getAllowedEmails` and `isEmailAllowed` blocks.
  - `auth-errors.test.ts`: `not_allowed` gives the Copy table's title and body with `showSetupLinks: false`.

- [ ] **Step 2: Run** `pnpm test lib/session.test.ts lib/eve-auth.test.ts lib/channel-auth.test.ts lib/link-codes.test.ts lib/auth-errors.test.ts`. Expected: FAIL.

- [ ] **Step 3: Implement.** After this change, Better Auth creates every account and every session.

- [ ] **Step 4: Verify.**
  - `grep -rn "isEmailAllowed\|getAllowedEmails\|databaseHooks" lib app agent` prints nothing.
  - `pnpm test && pnpm typecheck` passes.

- [ ] **Step 5: Commit.** `feat(auth): let everyone sign in and gate every data path on approval`

---

### Task 5: A Slack thread stays with the brand that started it

Read `node_modules/eve/docs/channels/slack.mdx` first ("Message hooks", "Restrict who can invoke the agent", "Continue conversations without repeated mentions").

**Files:**
- Create: `lib/db/slack-threads.ts`
- Modify: `lib/db/brands.ts` (add `findOwnedBrandId`), `lib/slack-auth.ts`, `agent/channels/slack.ts`
- Test: `lib/db/slack-threads.test.ts` (new), `lib/slack-auth.test.ts`

**Interfaces:**
- Consumes: the `slack_thread` table (Task 1), `resolveChannelAuth` (Task 4) and `getOwnerEmail`.
- Produces, in `lib/db/slack-threads.ts`:
  - `findSlackThreadBrand(threadKey: string): Promise<string | null>`.
  - `claimSlackThread(threadKey: string, brandId: string): Promise<string>` returns the brand that owns the thread. It runs `insert ... on conflict ("thread_key") do nothing returning "brand_id"`, then reads the row that won when nothing came back.
- Produces, in `lib/db/brands.ts`: `findOwnedBrandId(userId: string): Promise<string | null>`, the brand whose `owner_user_id` is `userId`.
- Produces, in `lib/slack-auth.ts`:
  - `slackThreadKey(channelId: string, threadTs: string): string` returns `` `${channelId}:${threadTs}` ``, which is eve's continuation address.
  - `SLACK_COPY.otherBrandThread`.
  - `decideSlackInbound(input: { defaultAuth; text; isDirect; isMention; threadKey: string; isSubscribed: () => Promise<boolean> })`. `isSubscribed` used to be a boolean. It is now called lazily, at most once.
  - `resolveSlackInputAuth(input: { defaultAuth: SlackAuth | null; threadKey: string }): Promise<AuthResult | null>`.
- The decision, in order:
  1. A message that isn't a DM or mention, in a thread without a session, is dropped.
  2. A `LINK` code in a DM is redeemed, as today.
  3. An unlinked or unapproved person gets the unlinked hint in a DM or mention, and is dropped otherwise.
  4. The thread's brand is the stored row. If there is no row and `isSubscribed()` is true (a thread from before this change), it is claimed for the owner's brand (`findUserIdByEmail(getOwnerEmail())` → `findOwnedBrandId`), or for the sender's brand when there is no owner brand. With no row and no session, it is claimed for the sender's `attributes.brandId`. DMs are claimed the same way, so their owner always matches.
  5. If the thread's brand is the sender's brand, the turn starts. Otherwise a DM or mention gets the `otherBrandThread` reply, and a plain message is dropped.
- `resolveSlackInputAuth` returns the auth only when the stored brand (or the owner's brand when there is no row) equals the responder's brand. It never claims a thread.

- [ ] **Step 1: Write the failing tests**
  - `slack-threads.test.ts`, written like the store tests:
    - The claim SQL contains `insert into "slack_thread"`, `on conflict ("thread_key") do nothing` and `returning "brand_id"`.
    - When the insert returns `{ brand_id: "b1" }`, the result is `"b1"` from one call.
    - When the insert returns nothing and the read returns `{ brand_id: "b-owner" }`, the result is `"b-owner"`.
    - `findSlackThreadBrand` returns null on no rows.
  - `slack-auth.test.ts`: mock `@/lib/db/slack-threads` and `@/lib/db/brands`, set `HARPY_OWNER_EMAIL`, and change `base` to carry `threadKey: "C1:171.1"` and `isSubscribed: async () => false`. The linked auth has `attributes.brandId` `"b1"`.
    - `slackThreadKey("C1", "171.1")` is `"C1:171.1"`.
    - For a new thread (no row, no session), the mention calls `claimSlackThread("C1:171.1", "b1")`, which resolves `"b1"`, and the result is a turn.
    - In a thread stored as `"b1"`, a turn starts, `claimSlackThread` is not called, and `isSubscribed` is not called.
    - In a thread stored as `"b-owner"`, a `b1` mention gets `{ kind: "reply", text: SLACK_COPY.otherBrandThread }`, and a plain message (`isSubscribed: async () => true`) is dropped.
    - **Review Focus 4:** with no row, `isSubscribed` true, and the owner brand found as `"b-owner"`, the code claims `("C1:171.1", "b-owner")` and replies `otherBrandThread` to the `b1` mention.
    - A sender in `"b-owner"` gets a turn in that same legacy thread.
    - In a DM, a new thread is claimed for the sender and starts a turn.
    - An unlinked user gets the unlinked hint, and `claimSlackThread` is never called.
    - `resolveSlackInputAuth`:
      - With the row `"b1"` and a `b1` responder, it returns the auth.
      - With a `b2` responder, it returns null.
      - **Review Focus 4:** with no row and the owner's brand `"b-owner"`, a `b1` responder gets null.
      - `claimSlackThread` is never called.

- [ ] **Step 2: Run** `pnpm test lib/slack-auth.test.ts lib/db/slack-threads.test.ts`. Expected: FAIL.

- [ ] **Step 3: Implement,** then update `agent/channels/slack.ts`:
  - Every message hook passes `threadKey: slackThreadKey(message.channelId, message.threadTs)` and `isSubscribed: () => ctx.isSubscribed()`.
  - `onInputResponse` returns `resolveSlackInputAuth({ defaultAuth: ctx.defaultAuth, threadKey: slackThreadKey(ctx.slack.channelId, ctx.slack.threadTs) })` as `{ auth }`, or null. It also returns null on a thrown error.
  - Update the file comment to describe the thread rule.

- [ ] **Step 4: Verify.** Run `pnpm test && pnpm typecheck && pnpm eve:build`. Expected: PASS.

- [ ] **Step 5: Commit.** `feat(slack): keep each thread with the brand that started it`

---

### Task 6: The waiting screen

**Files:**
- Modify: `lib/session.ts` (add `getViewerAccess`)
- Create: `lib/access/copy.ts`, `lib/access/view.ts`, `app/_components/access-waiting-screen.tsx`
- Modify: `app/_components/agent-chat-events.ts`, `app/_components/agent-chat-bootstrap-sync.tsx`, `app/(app)/layout.tsx`, `app/_components/app-shell.tsx`, `components/auth/sign-in-modal.tsx`
- Test: `lib/session.test.ts` (extend), `lib/access/copy.test.ts`, `lib/access/view.test.ts`

**Interfaces:**
- Consumes: `getAccessStatus` (Task 2) and `ViewerAccess` (Task 1).
- Produces, in `lib/session.ts`: `getViewerAccess(setupStatus?: SetupStatus): Promise<ViewerAccess>`, which reads the same session as `getServerViewer`. It returns signed-out when the app isn't ready, when there is no session, or on any error. Otherwise it returns `{ state: await getAccessStatus(...), email: session.user.email }`. Its comment says it is for the shell only and authorizes nothing.
- Produces, in `lib/access/copy.ts`: `waitingScreenCopy(state: "pending" | "rejected", email: string): { title: string; body: string }`, `SWITCH_ACCOUNT_LABEL`, `switchAccountHint(email: string): string`, `SIGN_IN_TITLE` and `SIGN_IN_DESCRIPTION`. All values are in the Copy table.
- Produces, in `lib/access/view.ts`: `waitingScreenState(access: ViewerAccess | null): "pending" | "rejected" | null`.
- `ChatBootstrapSyncDetail` gains `readonly access: ViewerAccess`. `ResolvedAppBootstrap` computes `access = await getViewerAccess(setupStatus)`, and computes `viewer` with `getServerViewer` only when `access.state === "approved"`.
- `AppShell` gains a `bootstrap: ReactNode` prop. `AppLayout` passes the existing Suspense'd `<ResolvedAppBootstrap />` there instead of inside `children`. `AppShell` always renders it first, in a hidden `aria-hidden` div, so it stays mounted in both branches.

- [ ] **Step 1: Write the failing tests**
  - In `session.test.ts`, for `getViewerAccess`:
    - No session gives `{ state: "signed-out", email: null }`.
    - A pending user gives `{ state: "pending", email: "a@x.com" }`, and the same holds for `rejected` and `approved`.
    - When `appReady` is false, the result is signed-out.
    - When `getAccessStatus` throws, the result is signed-out.
  - `copy.test.ts`: every Copy-table row for the waiting screen and sign-in modal, with `email = "a@x.com"`. Also, no string matches `/[–—‘’“”]/`.
  - `view.test.ts`:
    - `waitingScreenState(null)` and `waitingScreenState({ state: "signed-out", email: null })` are null.
    - `pending` and `rejected` map to themselves.
    - `approved` gives null.

- [ ] **Step 2: Run** `pnpm test lib/session.test.ts lib/access`. Expected: FAIL.

- [ ] **Step 3: Implement**
  - `AppShell` keeps `access` state from the bootstrap. When `waitingScreenState(access)` isn't null, it renders the hidden bootstrap plus `<AccessWaitingScreen state email />` in place of the whole `SidebarProvider` tree.
  - **`AccessWaitingScreen` layout.** It follows the `/auth/error` layout: a full-height `main` centered on `bg-background`, holding a `Card` with `w-full max-w-md p-6 gap-4`. Inside the card, in order:
    1. `HarpyLogo` (`size-8`).
    2. The title in `text-title`.
    3. The body in `text-body text-muted-foreground`.
    4. An outline `Button` with `VercelIcon` and `SWITCH_ACCOUNT_LABEL`. It calls `authClient.signOut()`, then `window.location.assign("/")`. On failure it shows `showRequestError("Could not sign out.")`.
    5. `switchAccountHint(email)` in `text-small text-muted-foreground`.
  - `SignInModal` uses `SIGN_IN_TITLE` and `SIGN_IN_DESCRIPTION`. Its "Continue with Vercel" button label stays.
  - In `app-shell.tsx`, the comment above `AuthHeaderActions` now says that signing in is how new people ask for access.

- [ ] **Step 4: Verify.** Run `pnpm test && pnpm typecheck && pnpm build`. Expected: PASS.

- [ ] **Step 5: Commit.** `feat(access): waiting screen for people who aren't approved`

---

### Task 7: Owner-only access decisions

**Files:**
- Create: `lib/access/admin.ts`, `app/actions/access.ts`
- Modify: `lib/access/copy.ts` (`ACCESS_COPY`)
- Test: `lib/access/admin.test.ts`

**Interfaces:**
- Consumes: `listAccessRequests` and `setAccessStatus` (Task 1), `ACCESS_TRANSITIONS` (Task 2), `isOwnerEmail` (Task 2) and `getServerViewer` (Task 4).
- Produces, in `lib/access/admin.ts`:
  ```ts
  export type AccessCaller = { readonly id: string; readonly email: string } | null;
  export async function listAccessForOwner(caller: AccessCaller):
    Promise<{ ok: true; requests: AccessRequestRow[] } | { ok: false; message: string }>;
  export async function decideAccessForOwner(caller: AccessCaller, input: { userId: string; decision: AccessDecision }):
    Promise<{ ok: true; status: AccessStatus } | { ok: false; message: string }>;
  ```
  - Each function checks `caller !== null && isOwnerEmail(caller.email)` against the env **at call time, every call**.
  - The list leaves out the caller's own row.
  - Deciding on `caller.id` returns `ACCESS_COPY.self`.
  - A decision runs `setAccessStatus({ userId, from: ACCESS_TRANSITIONS[d].from, to: ACCESS_TRANSITIONS[d].to, decidedByUserId: caller.id })`. When that returns false, the result is `ACCESS_COPY.stale`.
- Produces, in `app/actions/access.ts` (`"use server"`):
  - `listAccessRequestsAction()` returns `listAccessForOwner(await getServerViewer())`.
  - `decideAccessAction(input: { userId: string; decision: AccessDecision })` first checks that `decision` is one of the three values and that `userId` is a non-empty string. Otherwise it returns `{ ok: false, message: ACCESS_COPY.failed }`. A thrown store error also becomes `ACCESS_COPY.failed`.

- [ ] **Step 1: Write the failing tests** in `admin.test.ts`. Mock `@/lib/access/store`, and set `HARPY_OWNER_EMAIL=owner@x.com`. The owner caller is `{ id: "u-o", email: "owner@x.com" }`.
  - `listAccessForOwner(null)` and `listAccessForOwner({ id: "u2", email: "a@x.com" })` return `{ ok: false, message: ACCESS_COPY.notOwner }`, and `listAccessRequests` is not called.
  - For the owner, rows for `u-o` and `u2` come back as only `u2`.
  - `decideAccessForOwner` by a non-owner returns `notOwner`, and `setAccessStatus` is not called.
  - When the owner decides on `"u-o"`, the result is `ACCESS_COPY.self`, and `setAccessStatus` is not called.
  - `approve` for `"u2"` calls `setAccessStatus({ userId: "u2", from: ["pending", "rejected"], to: "approved", decidedByUserId: "u-o" })` and returns `{ ok: true, status: "approved" }`.
  - `remove` uses `from: ["approved"]` with `to: "rejected"`, and `reject` uses `from: ["pending"]`.
  - **Review Focus 3:** when `setAccessStatus` resolves false, the result is `{ ok: false, message: ACCESS_COPY.stale }`.
  - After `vi.stubEnv("HARPY_OWNER_EMAIL", "new@x.com")`, the old owner caller gets `notOwner`.

- [ ] **Step 2: Run** `pnpm test lib/access/admin.test.ts`. Expected: FAIL.

- [ ] **Step 3: Implement** `admin.ts`, `ACCESS_COPY` and the two actions.

- [ ] **Step 4: Run** `pnpm test lib/access && pnpm typecheck`. Expected: PASS.

- [ ] **Step 5: Commit.** `feat(access): owner-only approve, reject and remove`

---

### Task 8: The Access page and the sidebar count

**Files:**
- Create: `app/(app)/access/page.tsx`, `app/(app)/access/_components/access-view.tsx`
- Modify: `lib/access/view.ts`, `lib/access/copy.ts` (`decisionToast`, `ACCESS_COPY.pageDescription`, `ACCESS_COPY.empty`), `lib/studio/view-model.ts` (export `relativeAge`), `lib/nav.ts`, `app/_components/app-sidebar.tsx`, `app/_components/app-shell.tsx`, `app/_components/agent-chat-events.ts`, `app/_components/agent-chat-bootstrap-sync.tsx`, `app/(app)/layout.tsx`
- Test: `lib/access/view.test.ts`, `lib/access/copy.test.ts`, `lib/nav.test.ts`

**Interfaces:**
- Consumes: the actions (Task 7), `countWaitingRequests` (Task 1) and `isOwnerEmail` (Task 2).
- Produces, in `lib/access/view.ts`:
  - `type AccessGroups = { readonly waiting: AccessRequestRow[]; readonly approved: AccessRequestRow[]; readonly rejected: AccessRequestRow[] }`.
  - `groupAccessRequests(rows: readonly AccessRequestRow[]): AccessGroups`. Waiting is sorted by `requestedAt`, newest first. The other two groups are sorted by `decidedAt ?? requestedAt`, newest first.
  - `accessDecisionsFor(status: AccessStatus): readonly AccessDecision[]` gives `pending` → `["approve", "reject"]`, `approved` → `["remove"]` and `rejected` → `["approve"]`.
  - `accessRowTime(row: AccessRequestRow, now: Date): string` gives `Asked <age>`, `Approved <age>` or `Rejected <age>`, where `<age>` is `relativeAge(decidedAt ?? requestedAt, now)` (`requestedAt` for `Asked`).
  - `accessDisplayName(row): string` is the trimmed name, or the email when the name is empty.
- Produces, in `lib/nav.ts`:
  - `ACCESS_NAV_ITEM = { href: "/access", label: "Access" }`.
  - `navItemsFor(isOwner: boolean): readonly NavItem[]` returns `APP_NAV` for others. For the owner it returns `APP_NAV` with Access inserted just before Settings.
- `ChatBootstrapSyncDetail` gains `readonly ownerWaitingCount: number | null`. The bootstrap sets it to `viewer && isOwnerEmail(viewer.email) ? await countWaitingRequests(viewer.id).catch(() => 0) : null`.
- `AppSidebar` gains `ownerWaitingCount: number | null`:
  - It renders `navItemsFor(ownerWaitingCount !== null)`.
  - `/access` uses `UserCheckIcon`.
  - A `SidebarMenuBadge` shows the count when it is above 0.
- `HeaderTitle` looks titles up in `navItemsFor(true)`.

- [ ] **Step 1: Write the failing tests**
  - `view.test.ts`:
    - Mixed rows group into the three lists with the sort orders above. Check two waiting rows (`requestedAt` 10:00 and 11:00 give 11:00 first), and an approved row without `decidedAt` sorted by `requestedAt`.
    - Each `accessDecisionsFor` mapping.
    - `accessRowTime` for a pending row asked 5 minutes before `now` gives `"Asked 5 min ago"`. A rejected row decided on `2026-12-01T10:00:00Z`, with `now` `2026-12-11T10:00:00Z`, gives `"Rejected Dec 1"`.
    - `accessDisplayName` for `{ name: "  ", email: "a@x.com" }` gives `"a@x.com"`.
  - `copy.test.ts`: the `decisionToast` rows for `"Ada"`, `ACCESS_COPY.pageDescription` and the three `ACCESS_COPY.empty` lines.
  - `nav.test.ts`:
    - `navItemsFor(false)` equals `APP_NAV`.
    - In `navItemsFor(true)`, `/access` sits at the index just before `/settings`.
    - `isNavItemActive("/access", "/access")` is true.

- [ ] **Step 2: Run** `pnpm test lib/access lib/nav.test.ts`. Expected: FAIL.

- [ ] **Step 3: Implement the helpers, then the UI**
  - **`page.tsx`.** It uses the Settings layout: `mx-auto flex w-full max-w-3xl flex-col gap-6 px-4 py-6 md:px-6`, then `PageHeader` with `title="Access"` and `description={ACCESS_COPY.pageDescription}`, then `<AccessView />`. Add `metadata = { title: "Access - harpy" }`.
  - **`AccessView`** (client):
    - On mount it calls `listAccessRequestsAction()` and shows a `Skeleton` while loading.
    - `{ ok: false }` shows a `Card` holding the message. Non-owners get this.
    - Otherwise it shows three sections, "Waiting", "Approved" and "Rejected" (`h2.text-heading`, as in the Settings view). Each section is a `Card` of rows, with `ACCESS_COPY.empty[group]` when empty.
    - Each row shows an `Avatar` (`size-9`, with the image or the first-letter fallback), the display name (`text-body font-medium`), the email (`text-small text-muted-foreground`) and `accessRowTime` (`text-meta text-muted-foreground`).
    - The buttons come from `accessDecisionsFor`: Approve (default, `size="sm"`), Reject (outline, `sm`), and Remove (a `ConfirmActionButton` with the Copy-table texts).
    - While a decision runs, that row's buttons are disabled.
    - On `ok` it shows `toast.success(decisionToast(decision, name))`. Otherwise it calls `showRequestError(message)`.
    - Either way it reloads the list and calls `router.refresh()`, so the sidebar count updates.

- [ ] **Step 4: Verify.** Run `pnpm test && pnpm typecheck && pnpm build`. Expected: PASS, and the build lists the `/access` route.

- [ ] **Step 5: Commit.** `feat(access): access page and waiting count in the sidebar`

---

### Task 9: Docs, owner checklist and the final check

**Files:**
- Modify: `docs/setup-and-deploy.md`, `docs/how-the-chatbot-works.md`, `README.md`, `.env.example`

- [ ] **Step 1: `docs/setup-and-deploy.md`**
  - **Intro line:** "the sign-in allowlist" becomes "access requests".
  - **Env table:**
    - `HARPY_OWNER_EMAIL` (yes): "The owner's email. Always has access, and is the only account that can approve people."
    - `HARPY_ALLOWED_EMAILS` (no): "Optional pre-approved list, comma-separated. These emails start approved the first time they sign in. After that, the Access page decides."
  - **Replace `## Allowlist` with `## Access requests`:**
    - Anyone can sign in with Vercel, and signing in asks the owner for access.
    - The owner approves, rejects or removes people on Access, in the sidebar, which shows the waiting count.
    - An approved person gets their own empty brand. Remove takes effect on their next request.
    - Keep the two `printf ... | vercel env add` commands.
  - **Troubleshooting:** replace "If sign-in says harpy is private..." with this: if you sign in as the owner and see "Your request is with the owner", the email on that screen is the one Vercel returned. Set `HARPY_OWNER_EMAIL` to exactly that email (`vercel env rm HARPY_OWNER_EMAIL production preview`, then `printf '%s' "<email>" | vercel env add HARPY_OWNER_EMAIL production preview`) and redeploy.
  - **Owner Verification Checklist:** replace the `### Allowlist` items with a one-line pointer to the new section's checklist.
  - **New section `## Access requests` after `## Stage 4: Publishing`:**
    - **Deploy notes:**
      - Migration `0013_access_requests` only adds `user_access` and `slack_thread`.
      - Before merging, the owner runs `! pnpm db:migrate:production`. It also applies `0012` if stage 4's migration hasn't run yet.
      - There are no new env vars.
      - Every existing person starts as waiting the next time they open harpy, unless they are the owner or are listed in `HARPY_ALLOWED_EMAILS`.
      - A removed person's scheduled posts and WhatsApp messages are held and checked again hourly.
      - Rollback: reverting the merge brings back the env allowlist. The two new tables stay unused.
    - **Owner checklist:**
      1. Run `! pnpm db:migrate:production`, then merge.
      2. Sign in as the owner. Your brand looks as before, and the sidebar shows Access. If you see the waiting screen instead, use the troubleshooting fix above.
      3. In a private window, sign in with a second Vercel account. It shows "Your request is with the owner" with that account's email. Your sidebar shows Access with 1 after a reload.
      4. Approve it. Reload the private window. The test account gets the Studio with an empty brand: none of your drafts, ideas, voice, media, chats or channels.
      5. Remove it. Its next action fails, and a reload shows "Your request wasn't approved". It stays under Rejected.
      6. On the waiting screen, "Use a different Vercel account" signs out. After you sign out at vercel.com, signing in lets you pick another account.
      7. If Slack is set up: approve the test account again, link its Slack on Channels, and mention harpy in one of your own harpy threads from it. harpy answers "This thread belongs to someone else's harpy. Message me directly." Then remove it again.
- [ ] **Step 2: `docs/how-the-chatbot-works.md`**
  - Rename "Auth, Allowlist and Brands" to "Auth, access requests and brands".
  - Rewrite the bullets:
    - Everyone can sign in.
    - `user_access` and `lib/access/status.ts` hold the three status rules.
    - `getServerViewer`, `getBrandIdForUser` and `resolveChannelAuth` refuse anyone who isn't approved.
    - An approved person gets their own brand.
    - `getViewerAccess` feeds only the waiting screen.
    - Slack threads keep the brand that started them (`slack_thread`).
  - The table row becomes `` `lib/access/*`, `lib/allowlist.ts`, `lib/brand-access.ts` | Access status, the owner and pre-approved lists, and which brand each person acts for. ``
- [ ] **Step 3: `README.md` and `.env.example`**
  - In `README.md`, line 5 becomes "Anyone can sign in with Vercel to ask for access; the owner approves people inside harpy." The "Auth and brands" bullet mentions access requests instead of an email allowlist.
  - In `.env.example`, the comment on `HARPY_ALLOWED_EMAILS` says it is an optional pre-approved list.
- [ ] **Step 4: Run the full verification.**

  ```bash
  pnpm test && pnpm typecheck && pnpm build && pnpm eve:build
  ```

  Expected: all pass. `grep -rn "isEmailAllowed\|HARPY_ALLOWED_EMAILS and redeploy" docs lib app` prints nothing.

- [ ] **Step 5: Commit.** `docs: access requests setup and owner checklist`
