# harpy access requests: design

Date: 2026-12-11. Status: approved by the owner on 2026-12-11 ("go ahead"). Built after stage 4, on top of its branch.

**Calls made for the owner (check these):** signing in is the request (approach 1); each approved person gets their own brand; Remove always works, even on pre-approved emails; a Slack thread stays with the brand that started it; the owner hears about requests through a sidebar count only, with no WhatsApp ping yet.

## Intent

Today only the owner can choose who gets into harpy, and only by editing env vars (`HARPY_OWNER_EMAIL`, `HARPY_ALLOWED_EMAILS`) and redeploying. The owner wants harpy to work like a public app: anyone can sign in with Vercel to ask for access, the owner approves or rejects each request inside harpy, and an approved person uses harpy as their own app with their own brand.

The owner also reported that they couldn't sign in to their own account. The likely cause was that the Vercel account they sign in with returned an email that wasn't `HARPY_OWNER_EMAIL`. On 2026-12-11 the owner chose their owner email, `HARPY_OWNER_EMAIL` was updated in production and preview, and production was redeployed. `HARPY_ALLOWED_EMAILS` isn't set anywhere, so today only the owner can sign in. This design also makes any future mismatch visible (see "The waiting screen").

## Goals

- Anyone with a Vercel account can sign in, and signing in creates an access request.
- The owner sees waiting requests in harpy and approves or rejects each one. No redeploy, no env edits.
- An approved person gets their own private brand: their own drafts, ideas, voice, media, chats and channels. They see nothing of the owner's brand, and the owner's brand never changes because of them.
- The owner can remove someone's access later and give it back.
- The owner can always get in.

## Non-goals

- Other sign-in methods. Vercel stays the only one (the owner confirmed "sign in with vercel").
- Inviting people into someone else's brand (teams). Existing team memberships keep working, but there's no new way to create them.
- Billing, plans or per-user quotas beyond the limits harpy already has.
- Telling the owner about new requests by WhatsApp or email. A count in the sidebar is enough for now (a WhatsApp ping needs a new Meta-approved template).
- Telling a person by message when they're approved. They find out the next time they open harpy.

## Anti-goals (a failure even if everything else works)

- A person who isn't approved reaches any brand data, chat, agent turn, tool, upload or channel link.
- A new person lands in the owner's brand.
- The owner is locked out, or approval depends on a redeploy.
- A removed person keeps working for more than a few seconds after removal.

## Approaches

1. **Signing in is the request (picked).** Sign-in with Vercel creates the account as waiting. A waiting screen tells them their request is with the owner. The owner approves on an Access page. One identity from start to finish, so no email-matching problems.
2. **A request form, then sign in after approval.** Dropped. The email a person types often differs from their Vercel email, which is the same mismatch that's probably locking the owner out today.
3. **Invite codes the owner hands out.** Dropped. The owner wants requests to come to them, not to go find people.

The owner handed over the how (they asked for decisions to be made for them), so approach 1 is my call.

## How it works

### Access status

- Each user has one access status: `pending`, `approved` or `rejected`.
- It's stored in a new table, `user_access`: `user_id` (primary key, references `user`, cascade delete), `status`, `requested_at`, `decided_at`, `decided_by_user_id`. A new migration that only adds this table (the number after stage 4's 0012), so it can run before the merge.
- Status rules, in order:
  1. The owner (email matches `HARPY_OWNER_EMAIL`) is always `approved`, whatever the table says.
  2. Otherwise the `user_access` row decides.
  3. With no row yet, the row is created: `approved` if the email is in `HARPY_ALLOWED_EMAILS` (a pre-approved list, so today's allowed people keep working), `pending` otherwise.
- So `HARPY_ALLOWED_EMAILS` only sets the starting status. Once a row exists the owner's decision wins: Remove works on a pre-approved person too, and taking an email off the env list later changes nothing for someone who already has a row. (My call: the env list as an override would make Remove useless for those people.)
- The row is written when the account is first created (a Better Auth `user.create.after` hook). If that write fails, or for accounts created before this change, the row is created the first time the status is read, using rule 3.
- Removing someone sets them to `rejected`. Giving access back sets them to `approved`. Their brand and data are kept either way.

### The sign-in gate

- Better Auth no longer refuses new accounts or new sessions for unknown emails (the `user.create.before` and `session.create.before` allowlist hooks go). Everyone who signs in gets a session, so the waiting screen knows who they are.
- **Every data path stays behind one gate.** `getServerViewer` (`lib/session.ts`) returns a viewer only for an `approved` user. Every server action and API route already goes through it, so a waiting or rejected person gets nothing from them.
- The eve web auth (`lib/eve-auth.ts`) throws a `ForbiddenError` for anyone not `approved`, as it does for unknown emails today.
- Channel auth (`lib/channel-auth.ts`) and link-code redemption (`lib/link-codes.ts`) check `approved` instead of the email allowlist.
- `isEmailAllowed` and its callers go. `lib/allowlist.ts` keeps `getOwnerEmail` and the pre-approved list.
- Status reads aren't cached across requests, so removing someone takes effect on their next request. The brand-id cache in `lib/brand-access.ts` (5 minutes) is fine to keep, because the status check runs before it.

### Which brand an approved person gets

- In `lib/brand-access-policy.ts`, `join-owner-brand` becomes "create the user's own brand" (`ensureOwnerBrand(user.id)`, which already makes the user the owner of a new brand).
- Order: an existing membership wins (today's teammates stay in the owner's brand), then the owner gets the owner's brand, then everyone else gets their own.
- The `owner_not_signed_in` denial goes, since nobody depends on the owner's brand existing any more.

### The waiting screen

- A signed-in person who isn't approved sees a full-page screen in place of the app, with no sidebar or data:
  - Waiting: "Your request is with the owner. You asked as {email}. Check back later."
  - Rejected: "Your request wasn't approved. You asked as {email}."
  - Both have "Use a different Vercel account". Signing out of harpy doesn't sign you out of vercel.com, so the next sign-in would quietly return the same account. The button signs out of harpy and the screen says to sign out of vercel.com first. If Vercel's OAuth accepts a `prompt` that forces its account chooser, the builder uses it instead.
- Showing the email is what fixes the owner's lockout: if the owner sees their own screen with an email that isn't `HARPY_OWNER_EMAIL`, they set `HARPY_OWNER_EMAIL` to that email and redeploy, once.
- The shell needs a separate, non-data call that returns `{ state, email }` for the signed-in person (`signed-out`, `pending`, `rejected`, `approved`). It must not widen `getServerViewer`.
- Signed-out copy for the sign-in button stays "Sign in with Vercel". The page beside it says that new people are asking for access.

### The owner's Access page

- New route `/access`, listed in the sidebar only for the owner, with a count of waiting requests.
- Three groups: Waiting (newest first), Approved and Rejected. Each row shows avatar, name, email and when they asked or were decided.
- Buttons: Waiting has Approve and Reject. Approved has Remove. Rejected has Approve.
- The owner's own row isn't listed, and the owner can't change their own status.
- Server actions check that the caller is the owner (the session email matches `HARPY_OWNER_EMAIL`) on the server, every time. The page hides itself for everyone else, and its actions refuse.

## Constraints

- Production and preview share one Neon database (see the deploy notes), so tests and evals must not write access rows to it.
- Auto mode can't run production migrations: the owner runs `! pnpm db:migrate:production` for the new migration (0013) before merging.
- `HARPY_OWNER_EMAIL` stays required: without it nobody can approve anyone.
- Better Auth 1.5.5 database hooks and the eve `ForbiddenError` already in use are the mechanisms. No new dependencies.

## Other places that assume one owner (checked)

- WhatsApp: numbers on the WhatsApp allow list auto-link to the owner only. That stays. Other people link their own phone with a code from their Channels page, which already carries their brand.
- Slack: the Slack app lives in the owner's workspace. Anyone there can link with a code, and it maps to their own brand. But eve keeps one session per Slack thread for everyone who posts in it, so a person from another brand replying in the owner's thread would get a turn inside the owner's session (unposted drafts, tool results, recalled voice). **My call: a Slack thread stays with the brand that started it.** harpy remembers the brand on a thread's first turn. A reply from someone in a different brand gets one short line ("This thread belongs to someone else's harpy. Message me directly.") and no turn. DMs are unaffected. The builder picks where the thread's brand is stored.
- Evals sign in as the owner (`lib/eval-auth.ts`). No change.
- AI cost: every approved person spends on the owner's AI Gateway account. The per-session budget ($5) and the existing rate limits apply per person. Approval is the main control.

## Docs

- `docs/setup-and-deploy.md`: replace the allowlist section with access requests, mark `HARPY_ALLOWED_EMAILS` as an optional pre-approved list, and add a stage checklist (migrate, merge, sign in as owner, approve a test account, check it gets its own empty brand, remove it, check it's out).
- `docs/how-the-chatbot-works.md`: update the sign-in paragraph.
- `lib/auth-errors.ts`: the `not_allowed` copy no longer mentions env vars.

## Left to the builder

- Exact names for the new module (for example `lib/access.ts`) and the status helper.
- Whether the status write on account creation uses a hook or happens lazily only. The status rules above must hold either way.
- The visual design of the waiting screen and the Access page, following the existing design tokens and the Settings page layout.
- Test coverage: the status rules, the brand decision table, the owner-only checks on the Access actions, and that `getServerViewer` returns null for waiting and rejected users.
