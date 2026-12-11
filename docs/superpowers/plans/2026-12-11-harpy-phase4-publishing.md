# harpy Phase 4 (Publishing and calendar) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A brand connects its X, Threads and LinkedIn accounts on the Channels page. Approving a draft publishes it to the real account at its time, or right away when it has none, within about a minute. A failure is retried and then reported on WhatsApp with Retry. X and Threads threads post as reply chains. The Calendar shows every scheduled, published and failed post and can reschedule or retry one.

**Architecture:**
- **The model writes, plain code publishes.** Approve, Retry, Reschedule and every publish step are plain functions. No tool can approve, schedule or publish.
- **One job table, one dispatcher.** `scheduled_job` holds every piece of deferred work (publish, notify, token upkeep). `runDueJobs()` claims due rows atomically, runs a handler per kind and completes or releases each row.
- **QStash drives the dispatcher.**
  - A 5-minute heartbeat schedule calls `POST /jobs/tick`.
  - Each job due within 6 days also gets a one-off QStash message at its exact time.
  - The tick route lives on a custom eve channel (`agent/channels/jobs.ts`), so Phase 5 can start agent sessions from the same handler.
- **Publishing is idempotent and resumable.**
  - A `post_publication` row per draft revision records each posted thread part.
  - A retry resumes at the first part that didn't post.
  - A timed-out request is checked against the account before anything is resent.
- **Providers are plain fetch modules** (`lib/social/providers/{x,threads,linkedin}.ts`) behind one `SocialProvider` interface. They handle OAuth, refresh, publishing one part, and checking whether an ambiguous part went out.
- **Everything is per brand.** Accounts, jobs and publications key on `brand_id`, so the coming access-requests work (each approved person gets their own brand) needs nothing extra here.

**Tech Stack:** Next.js 16.2.6 (route handlers, server actions), eve 0.82.0 (`defineChannel` with `POST` routes), Drizzle 0.45.1 on Neon (neon-http, no transactions), Upstash Redis (OAuth state), `@upstash/qstash` 2.13.0, X API v2, Threads Graph API v1.0, LinkedIn Posts API (`Linkedin-Version: 202611`), WhatsApp Cloud API (existing), vitest 5.0.5.

**Spec:** `docs/superpowers/specs/2026-10-22-harpy-content-studio-design.md`. Read sections 3.1, 3.6 (Calendar), 6 (Phase 4 row), 8.5, 8.6, 8.7, 8.8 (image checks), 8.10 and 9. This plan implements Phase 4 on top of merged Phases 1 to 3 (`main` at `a677fcf`). Two spec details are superseded here, with the reasons:
- The spec's tick path `/eve/v1/jobs/tick` is in eve's framework-owned namespace. eve 0.82 says custom routes must not use `/eve/v1/*` (`node_modules/eve/docs/channels/custom.mdx`), so the tick is `POST /jobs/tick`.
- Spec 8.7 lists eight job kinds. Phase 4 builds the five it needs (table under Global Constraints). Phase 5 adds the rest to the same table.

**Research this plan rests on** (checked against the live docs on 2026-12-11; these facts are restated where a task needs them):
- **X:**
  - Authorize at `https://x.com/i/oauth2/authorize` with PKCE S256. The token endpoint is `POST https://api.x.com/2/oauth2/token`, form-encoded, with HTTP Basic client auth.
  - The code lives 30 seconds. Access tokens last 2 hours. Refresh tokens need `offline.access`, are single use (each refresh returns a new one) and last about 6 months.
  - Scopes: `tweet.read tweet.write users.read media offline.access`. `media.write` is a deprecated alias.
  - `POST /2/tweets` takes `{ text, reply?: { in_reply_to_tweet_id }, media?: { media_ids } }` and returns 201 with `data.id`.
  - `POST /2/media/upload` is one multipart request (`media` bytes, `media_category=tweet_image`) and returns `data.id`. Images can be JPG, PNG, GIF or WEBP, up to 5 MB.
  - `GET /2/users/me` returns `data.id` and `data.username`.
  - `GET /2/users/:id/tweets` with `start_time` and `max_results` (5 to 100) costs about $0.005 per post read for a user who doesn't own the app.
  - A post costs $0.015, or $0.20 if it contains a URL. A 402 means the credits ran out.
  - Pay-per-use replies are only allowed to posts that mention or quote the account. Whether self-thread replies are exempt is **not confirmed**, so the owner checklist tests it first.
- **Threads:**
  - Authorize at `https://threads.com/oauth/authorize` (comma-separated scopes). The short-lived token comes from `POST https://graph.threads.com/oauth/access_token` (form fields `client_id`, `client_secret`, `grant_type=authorization_code`, `redirect_uri`, `code`).
  - The long-lived token comes from `GET https://graph.threads.com/access_token?grant_type=th_exchange_token&client_secret=…&access_token=…` and lasts 60 days.
  - Refresh with `GET https://graph.threads.com/refresh_access_token?grant_type=th_refresh_token&access_token=…`, only once the token is at least 24 hours old.
  - Scopes: `threads_basic,threads_content_publish,threads_manage_replies` (replies need the third).
  - Publishing:
    1. `POST /v1.0/{user-id}/threads` (`media_type` `TEXT` or `IMAGE`, `text`, `image_url`, `reply_to_id`) returns a container id.
    2. Poll `GET /v1.0/{container-id}?fields=status,error_message` until `FINISHED`.
    3. `POST /v1.0/{user-id}/threads_publish` with `creation_id`.
  - Get the profile from `GET /v1.0/me?fields=id,username`. The id is a string, and the numeric `user_id` in the token response must not be used.
  - Images must be JPEG or PNG, up to 8 MB. Text is limited to 500 characters, with emoji counted as UTF-8 bytes.
  - Until App Review, only accounts with the Threads Tester role can be used.
- **LinkedIn:**
  - Authorize at `https://www.linkedin.com/oauth/v2/authorization` (space-separated scopes `openid profile email w_member_social`, no PKCE). The token comes from `POST https://www.linkedin.com/oauth/v2/accessToken`, form fields with the client secret in the body.
  - Tokens last 60 days. Self-serve apps get no refresh token.
  - Get the profile from `GET /v2/userinfo`. `sub` gives `urn:li:person:{sub}`.
  - Posts:
    - Endpoint: `POST https://api.linkedin.com/rest/posts`.
    - Headers: `Linkedin-Version: 202611` (sunsets 2027-11-16) and `X-Restli-Protocol-Version: 2.0.0`.
    - The new URN comes back in the `x-restli-id` header.
  - Images:
    1. `POST /rest/images?action=initializeUpload` with `{ initializeUploadRequest: { owner } }` returns `value.uploadUrl` and `value.image`.
    2. `PUT` the bytes to `uploadUrl` with the Bearer token.
  - A self-serve app **can't read posts back**, so an ambiguous LinkedIn publish can't be checked.
  - `commentary` must escape `| { } @ [ ] ( ) < > # \ * _ ~` with a backslash.
  - Text limit: 3,000 characters.
- **QStash (`@upstash/qstash` 2.13.0):**
  - `new Receiver({ currentSigningKey, nextSigningKey }).verify({ signature, body, url, clockTolerance })` resolves true or throws.
  - `url` must equal the published URL.
  - `client.publishJSON({ url, body, notBefore })` takes `notBefore` in Unix seconds, with a maximum delay of 7 days on the free plan.
  - `client.schedules.create({ destination, cron, scheduleId, body, headers })` overwrites a schedule with the same `scheduleId`.
  - The free plan allows 1,000 messages a day, and retries count.
  - Set `QSTASH_URL` explicitly, because the SDK defaults to the EU endpoint.

**eve docs to read before the matching task** (all under `node_modules/eve/docs/`): `channels/custom.mdx` ("Define a channel", route operation surfaces) for Task 5.

## Global Constraints

- **eve docs.** Read the relevant guide in `node_modules/eve/docs/` before writing code that touches eve.
- **Lowercase names.** Write "eve" and "harpy" in lowercase in UI copy, docs, prompts and comments.
- **Copy.** UI copy and WhatsApp replies use sentence case and straight quotes, with no em dashes or en dashes. WhatsApp reply copy stays in `lib/whatsapp/copy.ts`. Publish failure reasons live in `lib/publish/copy.ts` (Task 11).
- **Versions.** Leave existing versions as they are. Add exactly one dependency, pinned with no caret: `@upstash/qstash@2.13.0`.
- **No publish tool.** No agent tool may approve, schedule, retry or publish. `propose_schedule` keeps only suggesting a time on a `pending_review` draft.
- **Tenant ids.** Every query on brand data filters on `brand_id`. Server actions get the brand from `getBrandIdForUser(viewer)`. Routes and job handlers trust only ids they loaded themselves, never ids from a request body.
- **Secrets.** Social tokens are stored only through `encryptSecret` and read through `decryptSecret` (`lib/crypto/secret-box.ts`). Tokens, codes, verifiers and client secrets never appear in logs, errors returned to the UI, or job payloads.
- **Outbound requests.** Every `fetch` to X, Threads, LinkedIn, Blob and WhatsApp has a timeout: `AbortSignal.timeout(ms)`, 20,000 ms by default, 30,000 ms for image downloads and uploads.
- **Tables.** These follow the same rules as Phases 2 and 3:
  - every new table has `brand_id` (FK `brand.id`, cascade) and `timestamp(name, { withTimezone: true })`;
  - enums are `text` with `.$type<...>()`;
  - ids come from `randomUUID()`;
  - new tables are added to `REQUIRED_TABLES` in `lib/db/client.ts`.
- **Atomic writes.** neon-http has no transactions. Every claim or state change is one conditional `update ... returning`, or an `insert ... on conflict`.
- **Env vars** (all optional; a platform without its pair shows "Not set up yet"):

  | Var | Used by |
  |---|---|
  | `X_CLIENT_ID`, `X_CLIENT_SECRET` | X OAuth 2.0 confidential client |
  | `THREADS_APP_ID`, `THREADS_APP_SECRET` | Threads app |
  | `LINKEDIN_CLIENT_ID`, `LINKEDIN_CLIENT_SECRET` | LinkedIn app |
  | `QSTASH_URL`, `QSTASH_TOKEN`, `QSTASH_CURRENT_SIGNING_KEY`, `QSTASH_NEXT_SIGNING_KEY` | jobs (Task 5) |

- **Redis keys** (Upstash REST through `getRedis()`):

  | Key | Value | TTL |
  |---|---|---|
  | `social:oauth:<state>` | `{ brandId, userId, platform, codeVerifier }` JSON | 600 s |
  | `social:refresh:<accountId>` | `"1"` (refresh lock) | 30 s |

- **Job kinds** (`scheduled_job.kind`):

  | Kind | Payload | Dedupe key |
  |---|---|---|
  | `publish_post` | `{ draftId, revision }` | `publish:<draftId>` |
  | `notify_published` | `{}` | `published:<brandId>:<Math.floor(ms / 120000)>` |
  | `notify_failed` | `{ draftId, revision }` | `failed:<draftId>:<revision>:<failedAtMs>` |
  | `notify_reconnect` | `{ accountId, reason }` | `reconnect:<accountId>:<reason>:<accessExpiresAt ISO or "none">` |
  | `token_upkeep` | `{ accountId }` | `upkeep:<accountId>` |

- **Constants:**

  | Constant | Value | File |
  |---|---|---|
  | `PUBLISHES_PER_DAY` | 25 (per brand, rolling 24 h) | `lib/publish/run.ts` |
  | `PUBLISH_RETRY_DELAYS_MS` | `[60_000, 300_000, 900_000]` | `lib/publish/run.ts` |
  | `AMBIGUOUS_RECHECK_MS` | 120,000 | `lib/publish/run.ts` |
  | `PART_TIME_BUDGET_MS` | 150,000 | `lib/publish/run.ts` |
  | `JOB_LEASE_MS` | 300,000 | `lib/jobs/run.ts` |
  | `JOB_RETRY_DELAYS_MS` | `[60_000, 300_000, 900_000]` | `lib/jobs/run.ts` |
  | `MAX_JOB_ATTEMPTS` | 4 | `lib/jobs/run.ts` |
  | `CLAIM_EARLY_MS` | 30,000 | `lib/jobs/store.ts` |
  | `TICK_BUDGET_MS` | 240,000 | `lib/jobs/tick.ts` |
  | `WAKE_HORIZON_MS` | 6 days | `lib/jobs/qstash.ts` |
  | `REFRESH_SKEW_MS` | 300,000 | `lib/social/tokens.ts` |
  | `STUCK_PUBLISHING_MS` | 600,000 | `lib/publish/schedule.ts` |
  | `LINKEDIN_VERSION` | `"202611"` | `lib/social/providers/linkedin.ts` |

## Review Focus

1. **Two approvals of one draft at once** (a WhatsApp tap and a web click, or a redelivered tap) publish it once. Pinned in Task 10 (conditional transitions) and Task 11 (`post_publication` idempotency key).
2. **Edit or Skip on a scheduled draft minutes before its time** never publishes the old text. The job re-checks status and revision when it runs. Pinned in Task 11 ("skips a draft whose revision moved on") and Task 2 (edit and skip from `scheduled`).
3. **A thread whose second part fails after the first part posted** resumes at part two on retry and never reposts part one. Pinned in Task 11 ("resumes a thread at the first unposted part").
4. **A revoked or expired token with several posts scheduled** fails each post with a reconnect reason, but sends one reconnect notification, not one per post. Pinned in Task 11 and Task 13 (`markAccountNeedsReauth` returns true only once).
5. **Times in the brand's time zone across a daylight-saving change.** A Calendar reschedule entered as local time is stored as the right instant, and the Calendar shows it on the right day. Pinned in Task 15 (`localInputToIso` around the Europe/London change on 2027-03-28).

---

### Task 1: Tables, types and the QStash dependency

**Files:**
- Modify: `lib/db/schema.ts` (add `socialAccount`, `postPublication`, `scheduledJob`; add `publishNotifiedAt` to `draft`)
- Create: `lib/db/migrations/0012_publishing.sql` (generated) and its snapshot
- Modify: `lib/db/client.ts` (`REQUIRED_TABLES`)
- Create: `lib/social/types.ts`, `lib/jobs/types.ts`
- Modify: `package.json` (dependency)
- Test: `lib/db/client.test.ts` (existing; extend)

**Interfaces:**
- Produces, in `lib/social/types.ts`:
  ```ts
  export type SocialAccountStatus = "active" | "needs_reauth" | "revoked";
  export type SocialAccountRecord = {
    readonly id: string; readonly brandId: string; readonly platform: SocialPlatform;
    readonly externalUserId: string; readonly handle: string; readonly status: SocialAccountStatus;
    readonly scopes: string; readonly accessExpiresAt: Date | null; readonly refreshExpiresAt: Date | null;
    readonly tokensUpdatedAt: Date; readonly lastError: string | null; readonly connectedByUserId: string | null;
  };
  export type ProviderTokens = {
    readonly accessToken: string; readonly refreshToken: string | null;
    readonly accessExpiresAt: Date | null; readonly refreshExpiresAt: Date | null; readonly scopes: string;
  };
  export type PublishedPart = { readonly index: number; readonly postId: string; readonly url: string | null };
  export type PublicationStatus = "sending" | "sent" | "ambiguous" | "failed";
  ```
- Produces, in `lib/jobs/types.ts`: `JobKind`, `JobPayloads` (the table under Global Constraints), `JobStatus = "pending" | "running" | "done" | "failed" | "cancelled"`, and the following:
  ```ts
  export type JobRecord<K extends JobKind = JobKind> = {
    readonly id: string; readonly brandId: string; readonly kind: K; readonly payload: JobPayloads[K];
    readonly nextRunAt: Date; readonly status: JobStatus; readonly attempts: number;
    readonly leaseToken: string | null; readonly lastError: string | null; readonly dedupeKey: string;
  };
  export type JobOutcome =
    | { readonly kind: "done" }
    | { readonly kind: "reschedule"; readonly at: Date }            // planned next run, not a failure
    | { readonly kind: "retry"; readonly at: Date; readonly error: string }
    | { readonly kind: "failed"; readonly error: string };
  export type JobHandler<K extends JobKind> = (job: JobRecord<K>, now: Date) => Promise<JobOutcome>;
  export type JobHandlers = { readonly [K in JobKind]?: JobHandler<K> };
  ```

- [ ] **Step 1: Add the tables to `lib/db/schema.ts`**

  | Table | Columns | Indexes |
  |---|---|---|
  | `social_account` | `id`, `brand_id`, `platform` (`SocialPlatform`), `provider` (text, default `'direct'`), `external_user_id`, `handle`, `access_token_enc` (text, not null), `refresh_token_enc` (text, null), `access_expires_at`, `refresh_expires_at`, `scopes` (text, default `''`), `status` (`SocialAccountStatus`, default `'active'`), `last_error`, `tokens_updated_at` (not null, default now), `connected_by_user_id` (FK `user.id`, set null), `created_at`, `updated_at` | unique `idx_social_account_brand_platform` on (`brand_id`, `platform`) |
  | `post_publication` | `id`, `brand_id`, `draft_id` (FK `draft.id`, cascade), `revision` (int), `platform`, `idempotency_key` (not null), `status` (`PublicationStatus`, default `'sending'`), `parts` (jsonb `PublishedPart[]`, default `'[]'`), `pending_ref` (text, null), `attempts` (int, default 0), `last_error`, `started_at` (not null, default now), `finished_at`, `created_at`, `updated_at` | unique `idx_post_publication_key` on `idempotency_key`; `idx_post_publication_brand_started` on (`brand_id`, `started_at`) |
  | `scheduled_job` | `id`, `brand_id`, `kind` (`JobKind`), `payload` (jsonb), `next_run_at` (not null), `status` (`JobStatus`, default `'pending'`), `lease_until`, `lease_token`, `attempts` (int, default 0), `last_error`, `dedupe_key` (not null), `wake_requested_for` (tstz, null), `created_at`, `updated_at` | unique `idx_scheduled_job_dedupe` on `dedupe_key`; `idx_scheduled_job_due` on (`status`, `next_run_at`) |

  On `draft`, add `publishNotifiedAt: tstz("publish_notified_at")`.

  Export the `SocialAccount`, `PostPublication` and `ScheduledJob` inferred types.

- [ ] **Step 2: Generate the migration.** Run `pnpm drizzle-kit generate --name publishing`. Expected: `lib/db/migrations/0012_publishing.sql` with three `CREATE TABLE`s, one `ALTER TABLE "draft" ADD COLUMN "publish_notified_at"`, and no `DROP`. Read the SQL and confirm that it only adds things.

- [ ] **Step 3: Add `social_account`, `post_publication` and `scheduled_job` to `REQUIRED_TABLES`,** keeping the list alphabetical. Extend `lib/db/client.test.ts` so that the generated `to_regclass` check includes `public."scheduled_job"`.

- [ ] **Step 4: Add the dependency.** Run `pnpm add @upstash/qstash@2.13.0 --save-exact`. Expected: `"@upstash/qstash": "2.13.0"` in `package.json`.

- [ ] **Step 5: Verify.** Run `pnpm typecheck && pnpm test lib/db`. Expected: both pass.

- [ ] **Step 6: Commit.** `feat(db): social accounts, publications and the job table`

---

### Task 2: Draft state rules for publishing, and two stage 2 fixes

**Files:**
- Modify: `lib/drafts/state.ts`, `lib/review.ts`, `lib/drafts/store.ts` (`setDraftMedia`)
- Test: `lib/drafts/state.test.ts`, `lib/review.test.ts`, `lib/drafts/store.test.ts`

**Interfaces:**
- Produces: `ReviewAction` gains `"retry"`, and `ACTION_FROM_STATES` becomes:

  | Action | From states |
  |---|---|
  | `approve` | `pending_review` |
  | `skip` | `pending_review`, `approved`, `scheduled`, `failed` |
  | `edit` | `pending_review`, `approved`, `scheduled`, `failed` |
  | `restore` | `skipped` |
  | `retry` | `failed` |

  `stateAfter("retry")` is `"scheduled"`. `publishing` and `published` accept no review action.

- [ ] **Step 1: Write the failing tests**
  - In `state.test.ts`:
    - `canApply("skip", "scheduled")` and `canApply("edit", "failed")` are true;
    - `canApply("edit", "publishing")`, `canApply("skip", "published")` and `canApply("approve", "failed")` are false;
    - `canApply("retry", "failed")` is true, and `canApply("retry", "scheduled")` is false.
  - In `review.test.ts`, `skipDraft` SQL sets `"approved_at" = null` and `"approved_via" = null` (stage 2 left them set).
  - In `store.test.ts`, the `setDraftMedia` update filters on `status = 'pending_review'`, so an image that lands after approval never joins a draft the owner already approved.

- [ ] **Step 2: Run** `pnpm test lib/drafts/state.test.ts lib/review.test.ts lib/drafts/store.test.ts`. Expected: the new cases fail.

- [ ] **Step 3: Implement the table above,** clear `approved_at` and `approved_via` in `skipDraft`, and add `eq(draft.status, "pending_review")` to `setDraftMedia`'s `where`. Check the WhatsApp tap path: `reviewFailureReply` in `lib/whatsapp/review.ts` must still compile against the wider state lists.

- [ ] **Step 4: Run** `pnpm test lib/drafts lib/review.test.ts lib/whatsapp`. Expected: all pass.

- [ ] **Step 5: Commit.** `feat(drafts): review rules for scheduled and failed drafts`

---

### Task 3: Social config, HTTP errors and the account store

**Files:**
- Create: `lib/social/config.ts`, `lib/social/http.ts`, `lib/social/accounts.ts`, `lib/social/tokens.ts`, `lib/social/provider.ts`
- Test: `lib/social/config.test.ts`, `lib/social/http.test.ts`, `lib/social/accounts.test.ts`, `lib/social/tokens.test.ts`

**Interfaces:**
- Produces, in `lib/social/config.ts`:
  - `type SocialAppConfig = { readonly clientId: string; readonly clientSecret: string }`.
  - `getSocialAppConfig(platform: SocialPlatform, env?: Env): SocialAppConfig | null`, which reads the env pairs in Global Constraints and trims them. It returns null if either value is missing.
  - `socialCallbackUrl(platform: SocialPlatform, env?: Env): string` returns `appUrl("/api/social/<platform>/callback")`.
- Produces, in `lib/social/http.ts`:
  ```ts
  export type ProviderErrorKind = "auth" | "retryable" | "permanent" | "ambiguous";
  export class ProviderError extends Error {
    readonly kind: ProviderErrorKind; readonly status: number | null;
    readonly retryAfterMs: number | null; readonly detail: string;   // provider's message, ≤ 140 chars, no tokens
  }
  export async function requestJson(url: string, init: RequestInit & {
    readonly write?: boolean; readonly timeoutMs?: number; readonly fetch?: typeof fetch;
  }): Promise<{ readonly status: number; readonly headers: Headers; readonly body: unknown }>;
  ```
- Produces, in `lib/social/provider.ts`, the `SocialProvider` interface that Tasks 6 to 9 implement:
  ```ts
  export type PublishImage = { readonly url: string; readonly mediaType: string; readonly byteSize: number };
  export type CheckPartResult =
    | { readonly kind: "published"; readonly postId: string; readonly url: string | null }
    | { readonly kind: "not_found" } | { readonly kind: "unknown" };
  export interface SocialProvider {
    readonly platform: SocialPlatform;
    readonly usesPkce: boolean;
    readonly scopes: readonly string[];
    authorizeUrl(input: { config: SocialAppConfig; redirectUri: string; state: string; codeChallenge: string | null }): string;
    exchangeCode(input: { config: SocialAppConfig; code: string; redirectUri: string; codeVerifier: string | null; now: Date; fetch?: typeof fetch }): Promise<ProviderTokens>;
    fetchProfile(input: { accessToken: string; fetch?: typeof fetch }): Promise<{ externalUserId: string; handle: string }>;
    refresh?(input: { config: SocialAppConfig; accessToken: string; refreshToken: string | null; now: Date; fetch?: typeof fetch }): Promise<ProviderTokens>;
    revoke?(input: { config: SocialAppConfig; accessToken: string; fetch?: typeof fetch }): Promise<void>;
    publishPart(input: {
      accessToken: string; account: SocialAccountRecord; text: string; images: readonly PublishImage[];
      replyToPostId: string | null; onPendingRef: (ref: string) => Promise<void>; fetch?: typeof fetch;
    }): Promise<{ postId: string; url: string | null }>;
    checkPart(input: {
      accessToken: string; account: SocialAccountRecord; text: string; partIndex: number;
      pendingRef: string | null; since: Date; fetch?: typeof fetch;
    }): Promise<CheckPartResult>;
  }
  ```
- Produces, in `lib/social/accounts.ts`:
  - `upsertSocialAccount(input: { brandId; platform; externalUserId; handle; tokens: ProviderTokens; connectedByUserId: string }): Promise<SocialAccountRecord>`
  - `getSocialAccount(brandId: string, platform: SocialPlatform): Promise<SocialAccountRecord | null>`
  - `getSocialAccountById(id: string): Promise<SocialAccountRecord | null>`
  - `listSocialAccounts(brandId: string): Promise<SocialAccountRecord[]>`
  - `readAccountTokens(id: string): Promise<{ accessToken: string; refreshToken: string | null } | null>`
  - `saveRefreshedTokens(input: { id: string; previousTokensUpdatedAt: Date; tokens: ProviderTokens }): Promise<boolean>`
  - `markAccountNeedsReauth(id: string, error: string): Promise<boolean>`: true only for the call that flips an `active` row.
  - `disconnectSocialAccount(brandId: string, platform: SocialPlatform): Promise<{ accessToken: string } | null>`: sets `revoked`, blanks `access_token_enc` to `''` and nulls the refresh token. Returns the old token so the caller can revoke it at the provider.
- Produces, in `lib/social/tokens.ts`: `getAccessToken(account: SocialAccountRecord, deps: { now: Date; provider: SocialProvider; config: SocialAppConfig; fetch?: typeof fetch }): Promise<string>`.
  - It refreshes when the provider has `refresh` and `accessExpiresAt - now < REFRESH_SKEW_MS`.
  - It holds the `social:refresh:<id>` lock while refreshing.
  - If the lock is taken, or if `saveRefreshedTokens` returns false, it re-reads the tokens once and uses them.
  - A refresh `ProviderError` of kind `auth` propagates.

- [ ] **Step 1: Write the failing tests**
  - **`http.test.ts`**, with a fake fetch for each case:

    | Request | Result |
    |---|---|
    | 200 JSON | returns `{ status: 200, body }` |
    | 401 | `kind: "auth"` |
    | 429 with `retry-after: 30` | `kind: "retryable"`, `retryAfterMs: 30000` |
    | 503, `write: false` | `retryable` |
    | 503, `write: true` | `ambiguous` |
    | 400 `{ detail: "Your Tweet text is too long." }` | `permanent`, `detail` = that text |
    | 402 | `permanent` |
    | fetch throws `AbortError`, `write: true` | `ambiguous` |
    | fetch throws `AbortError`, `write: false` | `retryable` |

  - **`config.test.ts`:** `getSocialAppConfig("x", { X_CLIENT_ID: " a ", X_CLIENT_SECRET: "b" })` returns `{ clientId: "a", clientSecret: "b" }`. A missing secret returns null. `socialCallbackUrl("threads", { BETTER_AUTH_URL: "https://eve-harpy.vercel.app" })` returns `"https://eve-harpy.vercel.app/api/social/threads/callback"`.
  - **`accounts.test.ts`** (mocked `db.execute`, as in `lib/review.test.ts`):
    - `upsertSocialAccount` writes `encryptSecret(token)` and never the plain token (assert the SQL params don't contain `"plain-access"`);
    - its conflict target is `("brand_id", "platform")`, and it sets `status = 'active'`;
    - `markAccountNeedsReauth` filters on `"status" = 'active'` and returns false when no row comes back;
    - `saveRefreshedTokens` filters on `tokens_updated_at` equal to the previous value.
  - **`tokens.test.ts`:**
    - with `accessExpiresAt` 10 minutes away, there's no refresh call;
    - with it 2 minutes away, `refresh` is called once and the new token is returned;
    - when `saveRefreshedTokens` returns false, the function re-reads tokens and returns the stored token, not the one it just got;
    - a provider with no `refresh` returns the stored token, even when expired.

- [ ] **Step 2: Run** `pnpm test lib/social`. Expected: FAIL (modules missing).

- [ ] **Step 3: Implement.**
  - In `requestJson`, set `signal: AbortSignal.timeout(init.timeoutMs ?? 20_000)`.
  - Build `detail` from the body's `detail`, then `error.message`, then `message`, cut to 140 characters.
  - Never include the request's headers or body in an error.

- [ ] **Step 4: Run** `pnpm test lib/social && pnpm typecheck`. Expected: PASS.

- [ ] **Step 5: Commit.** `feat(social): provider errors, app config and the encrypted account store`

---

### Task 4: The job queue and dispatcher

**Files:**
- Create: `lib/jobs/store.ts`, `lib/jobs/run.ts`
- Test: `lib/jobs/store.test.ts`, `lib/jobs/run.test.ts`

**Interfaces:**
- Consumes: `JobRecord`, `JobOutcome` and `JobHandlers` (Task 1).
- Produces, in `lib/jobs/store.ts`:
  - `enqueueJob<K extends JobKind>(input: { brandId: string; kind: K; payload: JobPayloads[K]; runAt: Date; dedupeKey: string }): Promise<JobRecord<K> | null>`.
    - It upserts on `dedupe_key`. The update sets `payload`, `next_run_at`, `status = 'pending'`, `attempts = 0`, `last_error = null`, `lease_until = null`, `lease_token = null` and `wake_requested_for = null`, with the guard `where "scheduled_job"."status" <> 'running'`.
    - It returns null when a running job holds the key.
  - `claimDueJobs(input: { limit: number; leaseMs: number }): Promise<JobRecord[]>`. This is one statement:

    ```sql
    update "scheduled_job" set "status" = 'running', "lease_token" = <uuid>, "lease_until" = now() + <leaseMs>, "attempts" = "attempts" + 1, "updated_at" = now()
    where "id" in (
      select "id" from "scheduled_job"
      where ("status" = 'pending' and "next_run_at" <= now() + interval '30 seconds')
         or ("status" = 'running' and "lease_until" < now())
      order by "next_run_at" limit <limit> for update skip locked)
    returning *
    ```

  - `completeJob(id: string, leaseToken: string): Promise<void>` sets `done`, guarded on `lease_token`.
  - `releaseJob(id: string, leaseToken: string, input: { at: Date; error: string | null; resetAttempts: boolean }): Promise<void>` sets `pending` and `next_run_at`, guarded on `lease_token`.
  - `failJob(id: string, leaseToken: string, error: string): Promise<void>` sets `failed`.
  - `cancelJob(dedupeKey: string): Promise<boolean>` sets `cancelled` where `status = 'pending'`.
  - `listJobsNeedingWake(horizonMs: number): Promise<{ id: string; nextRunAt: Date }[]>` returns `pending` jobs with `next_run_at <= now() + horizon`, where `wake_requested_for` is null or differs from `next_run_at`.
  - `markWakeRequested(id: string, runAt: Date): Promise<void>`.
- Produces, in `lib/jobs/run.ts`: `runDueJobs(input: { handlers: JobHandlers; budgetMs: number; now?: () => Date; batchSize?: number }): Promise<{ ran: number; retried: number; failed: number }>`.
  - It claims batches of `batchSize` (default 5) until a claim comes back empty or `budgetMs` has passed. Then it maps each outcome:

    | Outcome | Store call |
    |---|---|
    | `done` | `completeJob` |
    | `reschedule` | `releaseJob(at, error: null, resetAttempts: true)` |
    | `retry` | `releaseJob(at, error, resetAttempts: true)`: the handler owns its retry budget |
    | `failed` | `failJob` |
    | thrown, or no handler for the kind | if `attempts >= MAX_JOB_ATTEMPTS`, `failJob`; otherwise `releaseJob(now + JOB_RETRY_DELAYS_MS[attempts - 1], error, resetAttempts: false)` |

  - It logs one line per failed job, with the kind and id only.

- [ ] **Step 1: Write the failing tests**
  - **`store.test.ts`** (SQL shape, mocked `db.execute`):
    - the claim SQL contains `for update skip locked`, `interval '30 seconds'` and both the pending and expired-lease branches;
    - `enqueueJob` SQL has `on conflict ("dedupe_key") do update` and `<> 'running'`;
    - `completeJob` and `releaseJob` filter on `"lease_token"`.
  - **`run.test.ts`** (fake store, injected through `vi.mock("@/lib/jobs/store")`):
    - a `done` handler completes its job;
    - a handler that throws on a job with `attempts: 1` releases it at now + 60 s with `resetAttempts: false`;
    - the same handler with `attempts: 4` fails the job;
    - a `retry` outcome releases with `resetAttempts: true`;
    - an unknown kind is handled like a throw;
    - with `budgetMs: 0`, it stops after the first batch;
    - one job throwing doesn't stop the others in the batch.

- [ ] **Step 2: Run** `pnpm test lib/jobs`. Expected: FAIL.

- [ ] **Step 3: Implement** both modules.

- [ ] **Step 4: Run** `pnpm test lib/jobs`. Expected: PASS.

- [ ] **Step 5: Commit.** `feat(jobs): scheduled_job queue with leases and a dispatcher`

---

### Task 5: QStash wakes, the tick route and the job scripts

Read `node_modules/eve/docs/channels/custom.mdx` ("Define a channel") first.

**Files:**
- Create: `lib/jobs/qstash.ts`, `lib/jobs/heartbeat.ts`, `lib/jobs/handlers.ts`, `lib/jobs/tick.ts`, `agent/channels/jobs.ts`, `scripts/jobs-setup.mjs`, `scripts/jobs-tick.mjs`
- Modify: `package.json` (scripts)
- Test: `lib/jobs/qstash.test.ts`, `lib/jobs/tick.test.ts`

**Interfaces:**
- Consumes: `runDueJobs`, `listJobsNeedingWake` and `markWakeRequested` (Task 4).
- Produces, in `lib/jobs/qstash.ts`:
  - `TICK_PATH = "/jobs/tick"` and `tickUrl(env?: Env): string` (`appUrl(TICK_PATH)`).
  - `getQstashConfig(env?: Env): { url: string; token: string; currentSigningKey: string; nextSigningKey: string } | null`. It needs all three secrets; `url` is `QSTASH_URL`, or `https://qstash.upstash.io` when unset.
  - `isJobsConfigured(env?: Env): boolean`.
  - `requestWake(job: { id: string; nextRunAt: Date }, deps?: { now?: Date; publish?: (body: { url: string; body: { jobId: string }; notBefore?: number }) => Promise<unknown> }): Promise<boolean>`. It returns false when QStash isn't configured or the job is beyond `WAKE_HORIZON_MS`. Otherwise it publishes, setting `notBefore` to `Math.floor(nextRunAt / 1000)` only when the job is in the future, then calls `markWakeRequested` and returns true.
  - `verifyTickSignature(input: { signature: string | null; body: string; env?: Env; receiver?: { verify(args: { signature: string; body: string; url: string; clockTolerance: number }): Promise<boolean> } }): Promise<boolean>`. It returns false when there's no signature, no config, or `verify` throws. It calls `verify` with `url: tickUrl()` and `clockTolerance: 5`.
- Produces, in `lib/jobs/heartbeat.ts`:
  - `type HeartbeatStep = (now: Date) => Promise<void>`.
  - `HEARTBEAT_STEPS: HeartbeatStep[]`, which starts with `requestDueWakes` (wakes every job from `listJobsNeedingWake(WAKE_HORIZON_MS)`). Tasks 10 and 11 append steps.
  - `runHeartbeat(now: Date): Promise<void>` runs each step and logs and swallows a step's error, so one bad step doesn't stop the tick.
- Produces, in `lib/jobs/handlers.ts`: `JOB_HANDLERS: JobHandlers`, which starts empty. Tasks 11, 12 and 13 add their handlers.
- Produces, in `lib/jobs/tick.ts`: `handleTick(request: Request, deps?: { env?: Env; verify?: typeof verifyTickSignature; heartbeat?: typeof runHeartbeat; run?: typeof runDueJobs; now?: () => Date }): Promise<Response>`.
  - It reads `await request.text()` once.
  - It's authorized when the signature verifies, or when `NODE_ENV !== "production"` and the header `x-harpy-dev-tick` is `"1"`. Otherwise it returns 401.
  - It runs `runHeartbeat`, then `runDueJobs({ handlers: JOB_HANDLERS, budgetMs: TICK_BUDGET_MS })`, then `runHeartbeat` again so retries set during this tick get their wakes.
  - It returns 200 with JSON `{ ran, retried, failed }`.
  - The body's `jobId` is informational only: every tick runs whatever is due.

- [ ] **Step 1: Write the failing tests**
  - **`qstash.test.ts`:**
    - `requestWake` for a job 10 minutes ahead publishes `{ url: "https://eve-harpy.vercel.app/jobs/tick", body: { jobId }, notBefore: <seconds> }` (env `BETTER_AUTH_URL` plus the three QStash vars) and returns true;
    - for a job 7 days ahead it doesn't publish and returns false;
    - for a past-due job it publishes without `notBefore`;
    - without config it returns false;
    - `verifyTickSignature` returns false for a null signature and when the receiver throws, and returns true when it resolves true;
    - the receiver sees `url: "https://eve-harpy.vercel.app/jobs/tick"`.
  - **`tick.test.ts`:**
    - an unsigned request in production gets 401 and nothing runs;
    - a request with `x-harpy-dev-tick: 1` where `NODE_ENV=test` runs heartbeat, then jobs, then heartbeat, and returns `{ ran: 2, retried: 0, failed: 0 }` from the fake run;
    - a valid signature in production runs;
    - a heartbeat step that throws still lets the jobs run.

- [ ] **Step 2: Run** `pnpm test lib/jobs`. Expected: the new cases FAIL.

- [ ] **Step 3: Implement the modules,** then the channel:

  ```ts
  // agent/channels/jobs.ts
  import { defineChannel, POST } from "eve/channels";
  import { handleTick } from "@/lib/jobs/tick";

  // QStash calls this every 5 minutes, and at each job's exact time. All logic
  // is in lib/jobs; Phase 5 starts background agent sessions from here too.
  export default defineChannel({
    routes: [POST("/jobs/tick", (request) => handleTick(request))],
  });
  ```

- [ ] **Step 4: Write the scripts.** They're plain Node ESM with no `@/` imports.
  - **`scripts/jobs-setup.mjs`** reads `QSTASH_TOKEN` and `QSTASH_URL` (default `https://qstash.upstash.io`), and the origin from `BETTER_AUTH_URL`, then `VERCEL_PROJECT_PRODUCTION_URL` (prefix `https://`).
    - It calls `new Client({ token, baseUrl }).schedules.create({ scheduleId: "harpy-heartbeat", destination: "<origin>/jobs/tick", cron: "*/5 * * * *", body: "{}", headers: { "Content-Type": "application/json" } })`.
    - It prints `Heartbeat schedule harpy-heartbeat -> <destination>`.
    - It exits 1 with a one-line message if the token or origin is missing.
  - **`scripts/jobs-tick.mjs`** POSTs `{}` to `http://localhost:3000/jobs/tick` (or `process.argv[2]`) with `x-harpy-dev-tick: 1`, and prints the status and body.
  - In **`package.json`**, add `"jobs:setup": "vercel env run -e production -- node scripts/jobs-setup.mjs"` and `"jobs:tick": "node scripts/jobs-tick.mjs"`.

- [ ] **Step 5: Verify.** Run `pnpm test lib/jobs && pnpm typecheck && pnpm eve:build`. Expected: all pass, and the eve build lists a `jobs` channel.

- [ ] **Step 6: Commit.** `feat(jobs): qstash wakes, heartbeat and the /jobs/tick channel`

---

### Task 6: OAuth connect and callback

**Files:**
- Create: `lib/social/oauth.ts`, `lib/social/providers/index.ts`, `app/api/social/[platform]/connect/route.ts`, `app/api/social/[platform]/callback/route.ts`
- Test: `lib/social/oauth.test.ts`

**Interfaces:**
- Consumes: `SocialProvider`, `getSocialAppConfig`, `socialCallbackUrl` and `upsertSocialAccount` (Task 3), and `enqueueJob` (Task 4).
- Produces, in `lib/social/providers/index.ts`: `getProvider(platform: SocialPlatform): SocialProvider`. Until Tasks 7 to 9 land, a platform whose module is missing throws `Error("provider not built")`. Each of those tasks registers its provider here.
- Produces, in `lib/social/oauth.ts`:
  - `createPkcePair(): { verifier: string; challenge: string }`: the verifier is 64 base64url characters (48 random bytes), and the challenge is base64url(sha256(verifier)).
  - `startConnect(input: { platform: SocialPlatform; brandId: string; userId: string; deps?: { provider?: SocialProvider; env?: Env } }): Promise<{ ok: true; url: string } | { ok: false; reason: "not_configured" | "unavailable" }>`. It stores the state under `social:oauth:<state>` (`ex: 600`). `unavailable` means there's no Redis.
  - `finishConnect(input: { platform: SocialPlatform; code: string; state: string; userId: string; brandId: string; now: Date; deps?: { provider?: SocialProvider; env?: Env } }): Promise<{ ok: true; account: SocialAccountRecord } | { ok: false; reason: "invalid_state" | "not_configured" | "exchange_failed" }>`.
    - It `getdel`s the state.
    - It rejects with `invalid_state` unless `platform`, `userId` and `brandId` all match.
    - It exchanges the code, fetches the profile and upserts the account.
    - It enqueues `token_upkeep` at now + 24 h with key `upkeep:<accountId>`.
    - A `ProviderError` becomes `exchange_failed`.
  - `connectRedirectPath(result: { ok: true; platform } | { ok: false; platform; reason: string }): string` returns `/channels?social=connected&platform=<p>`, or `/channels?social=error&platform=<p>&reason=<reason>`.
- Routes:
  - **`connect` (GET):**
    - With no viewer, redirect to `/channels?social=error&reason=signin`.
    - An invalid platform gets 404.
    - Otherwise call `startConnect` with `getBrandIdForUser(viewer)` and redirect to the provider URL or `connectRedirectPath`.
  - **`callback` (GET):**
    - With `error` in the query, redirect to `connectRedirectPath` with reason `denied`.
    - Otherwise call `finishConnect` with the viewer and brand and redirect to `connectRedirectPath`.
    - Never echo the query string.

- [ ] **Step 1: Write the failing tests** (`oauth.test.ts`, with a fake provider and an in-memory Redis stub through `vi.mock("@/lib/redis")`):
  - `createPkcePair` gives a 64-character verifier, and its challenge equals base64url(sha256(verifier)), checked against `node:crypto`.
  - `startConnect` stores `{ brandId, userId, platform, codeVerifier }` with `ex: 600`, and returns the fake provider's URL built with `codeChallenge` when `usesPkce`, or `null` when not.
  - `startConnect` without config returns `not_configured`, and without Redis returns `unavailable`.
  - `finishConnect` with a state stored for another user returns `invalid_state` and makes no exchange call. The state is consumed either way.
  - A good `finishConnect` upserts once and enqueues `token_upkeep` with key `upkeep:<id>` at now + 86,400,000 ms.
  - When the exchange throws `ProviderError("permanent")`, `finishConnect` returns `exchange_failed`.
  - `connectRedirectPath` gives the two path shapes above.

- [ ] **Step 2: Run** `pnpm test lib/social/oauth.test.ts`. Expected: FAIL.

- [ ] **Step 3: Implement the module and the two routes.** Use `crypto.randomBytes(24).toString("base64url")` for `state`.

- [ ] **Step 4: Run** `pnpm test lib/social && pnpm typecheck`. Expected: PASS.

- [ ] **Step 5: Commit.** `feat(social): oauth connect and callback with pkce and single-use state`

---

### Task 7: The X provider

**Files:**
- Create: `lib/social/providers/x.ts`
- Modify: `lib/social/providers/index.ts` (register)
- Test: `lib/social/providers/x.test.ts`

**Interfaces:**
- Consumes: `SocialProvider`, `requestJson` and `ProviderError` (Task 3).
- Produces: `xProvider: SocialProvider`, plus the pure helper `sameXText(a: string, b: string): boolean`. It compares after replacing every `https?://\S+` with `<url>` (X rewrites links to t.co) and collapsing whitespace.

Facts (from the research): authorize at `https://x.com/i/oauth2/authorize`; tokens at `https://api.x.com/2/oauth2/token`; revoke at `https://api.x.com/2/oauth2/revoke`.

| Method | Behavior |
|---|---|
| `usesPkce` / `scopes` | `true` / `["tweet.read", "tweet.write", "users.read", "media", "offline.access"]`, space-joined in the URL |
| `authorizeUrl` | params `response_type=code`, `client_id`, `redirect_uri`, `scope`, `state`, `code_challenge`, `code_challenge_method=S256` |
| `exchangeCode` | form `grant_type=authorization_code&code&redirect_uri&code_verifier`, header `Authorization: Basic base64(id:secret)`. Map to `ProviderTokens`: `accessExpiresAt = now + expires_in s`, `refreshExpiresAt = now + 180 days` |
| `refresh` | form `grant_type=refresh_token&refresh_token`, Basic auth. The response's new refresh token replaces the old one |
| `revoke` | form `token=<access>&token_type_hint=access_token`, Basic auth. Errors are swallowed |
| `fetchProfile` | `GET /2/users/me`: `externalUserId = data.id`, `handle = "@" + data.username` |
| `publishPart` | When `images.length > 0`: download each from its Blob URL (30 s timeout), then `POST /2/media/upload` as multipart (`media` = Blob of the bytes, `media_category=tweet_image`), collecting `data.id`. Then `POST /2/tweets` with `write: true` and JSON `{ text, reply?, media? }`. Returns `{ postId: data.id, url: "https://x.com/<username>/status/<id>" }` |
| `checkPart` | `GET /2/users/<externalUserId>/tweets?max_results=10&start_time=<since - 60 s, ISO>`. The first `data[]` item with `sameXText(item.text, text)` gives `published`; otherwise `not_found` |

`publishPart` maps X errors to these user-facing messages:

| Response | `ProviderError` |
|---|---|
| 402 | `permanent`, `detail`: "Your X API credits ran out. Add credits in the X developer portal." |
| 403 on a reply | `permanent`, with X's `detail` kept |

- [ ] **Step 1: Write the failing tests** (a fake fetch records each request):
  - the authorize URL contains `code_challenge_method=S256` and `scope=tweet.read%20tweet.write%20users.read%20media%20offline.access`;
  - `exchangeCode` sends `Authorization: Basic ` + base64(`id:secret`) and no `client_id` in the body, and maps `expires_in: 7200` to now + 2 h;
  - `publishPart` with one image makes three calls in order (Blob GET, media upload, tweet), and the tweet body has `media.media_ids: ["m1"]`;
  - a reply part sends `reply.in_reply_to_tweet_id: "p1"` and no `media`;
  - a 402 gives `permanent` with the credits message;
  - `sameXText("see https://a.co/x now", "see  https://t.co/abc now")` is true;
  - `checkPart` returns `published` with the matching id, and `not_found` when no text matches.

- [ ] **Step 2: Run** `pnpm test lib/social/providers/x.test.ts`. Expected: FAIL.

- [ ] **Step 3: Implement and register** in `providers/index.ts`.

- [ ] **Step 4: Run** `pnpm test lib/social`. Expected: PASS.

- [ ] **Step 5: Commit.** `feat(social): x provider with media upload and thread replies`

---

### Task 8: The Threads provider

**Files:**
- Create: `lib/social/providers/threads.ts`
- Modify: `lib/social/providers/index.ts`
- Test: `lib/social/providers/threads.test.ts`

**Interfaces:**
- Consumes: as in Task 7.
- Produces: `threadsProvider: SocialProvider`, plus `waitForContainer(input: { accessToken; containerId; fetch?; sleep?: (ms: number) => Promise<void>; pollMs?: number; maxMs?: number }): Promise<"FINISHED" | "PUBLISHED" | "ERROR" | "EXPIRED" | "TIMEOUT">`. The defaults are `pollMs` 3,000 and `maxMs` 45,000.

Facts: `GRAPH = "https://graph.threads.com"` and API version `v1.0`.

| Method | Behavior |
|---|---|
| `usesPkce` / `scopes` | `false` / `["threads_basic", "threads_content_publish", "threads_manage_replies"]`, comma-joined |
| `authorizeUrl` | `https://threads.com/oauth/authorize` with `client_id`, `redirect_uri`, `scope`, `response_type=code`, `state` |
| `exchangeCode` | `POST {GRAPH}/oauth/access_token` (form `client_id`, `client_secret`, `grant_type=authorization_code`, `redirect_uri`, `code`), then `GET {GRAPH}/access_token?grant_type=th_exchange_token&client_secret=…&access_token=<short>`. Tokens: the long-lived token, `refreshToken: null`, `accessExpiresAt = now + expires_in s` |
| `refresh` | `GET {GRAPH}/refresh_access_token?grant_type=th_refresh_token&access_token=<current>` |
| `fetchProfile` | `GET {GRAPH}/v1.0/me?fields=id,username`: the id is the **string** from this response, and `handle = "@" + username` |
| `publishPart` | `POST {GRAPH}/v1.0/<externalUserId>/threads` (`media_type` `IMAGE` with `image_url` = the first image's Blob URL when there's an image, else `TEXT`; `text`; `reply_to_id` when replying), then `await onPendingRef(containerId)`, then `waitForContainer`. `FINISHED` leads to `POST …/threads_publish` with `creation_id` (`write: true`) and `GET {GRAPH}/v1.0/<mediaId>?fields=permalink`. `ERROR` or `EXPIRED` throws `permanent` with Threads' `error_message`; `TIMEOUT` throws `retryable` |
| `checkPart` | With a `pendingRef`: `GET /<pendingRef>?fields=status`. If it isn't `PUBLISHED`, return `not_found`. If it is, look the post up in `GET /v1.0/me/threads` (part 0) or `/v1.0/me/replies` (later parts) with `fields=id,text,permalink&since=<unix seconds of since - 60 s>`, and match `text` after collapsing whitespace. A match is `published`; a published container with no match is `unknown`. With no `pendingRef`, return `not_found` |

- [ ] **Step 1: Write the failing tests:**
  - `exchangeCode` makes two calls (the POST short-token, then the GET long-token) and returns the long token, with `accessExpiresAt` 60 days out for `expires_in: 5184000`;
  - `fetchProfile` keeps an id longer than 16 digits exactly, as a string;
  - `publishPart` with an image creates an `IMAGE` container with `image_url`, calls `onPendingRef("c1")` before publishing, and polls status until `FINISHED` (fake sleep, two polls);
  - a container in `ERROR` throws `permanent`;
  - `waitForContainer` returns `TIMEOUT` after `maxMs` with a fake clock;
  - `checkPart` returns `not_found` for a container still `FINISHED`, and `published` when the container is `PUBLISHED` and `/me/replies` has the text for part 1.

- [ ] **Step 2: Run** `pnpm test lib/social/providers/threads.test.ts`. Expected: FAIL.

- [ ] **Step 3: Implement and register.**

- [ ] **Step 4: Run** `pnpm test lib/social`. Expected: PASS.

- [ ] **Step 5: Commit.** `feat(social): threads provider with containers and reply chains`

---

### Task 9: The LinkedIn provider

**Files:**
- Create: `lib/social/providers/linkedin.ts`
- Modify: `lib/social/providers/index.ts`
- Test: `lib/social/providers/linkedin.test.ts`

**Interfaces:**
- Produces: `linkedinProvider: SocialProvider` (no `refresh`), `LINKEDIN_VERSION = "202611"`, and `toLinkedInCommentary(text: string): string`.
  - `toLinkedInCommentary` turns `#word` (letters, digits and `_` after a `#` at a word start) into `{hashtag|\#|word}`.
  - It escapes every other reserved character (`| { } @ [ ] ( ) < > # \ * _ ~`) with a backslash.

| Method | Behavior |
|---|---|
| `usesPkce` / `scopes` | `false` / `["openid", "profile", "email", "w_member_social"]`, space-joined |
| `authorizeUrl` | `https://www.linkedin.com/oauth/v2/authorization` with `response_type=code`, `client_id`, `redirect_uri`, `state`, `scope` |
| `exchangeCode` | `POST https://www.linkedin.com/oauth/v2/accessToken`, form fields `grant_type=authorization_code`, `code`, `client_id`, `client_secret`, `redirect_uri`. `refreshToken: null` and `accessExpiresAt = now + expires_in s` |
| `fetchProfile` | `GET https://api.linkedin.com/v2/userinfo`: `externalUserId = sub`, `handle = name` |
| `publishPart` | Every `/rest/*` call sends `Linkedin-Version: 202611` and `X-Restli-Protocol-Version: 2.0.0`. With an image: `POST /rest/images?action=initializeUpload` with `{ initializeUploadRequest: { owner: "urn:li:person:<sub>" } }`, then `PUT` the downloaded bytes to `value.uploadUrl` with the Bearer token, then post with `content: { media: { id: value.image } }`. The post is `POST /rest/posts` (`write: true`) with the body from the research, `commentary: toLinkedInCommentary(text)`. The `postId` is the `x-restli-id` header, and the url is `https://www.linkedin.com/feed/update/<urn>/` |
| `checkPart` | Always `{ kind: "unknown" }`: a self-serve app can't read posts back |

- [ ] **Step 1: Write the failing tests:**
  - `toLinkedInCommentary("Ship it (today) #buildinpublic @team")` equals `"Ship it \\(today\\) {hashtag|\\#|buildinpublic} \\@team"`;
  - `toLinkedInCommentary("a_b * c")` equals `"a\\_b \\* c"`;
  - `publishPart` with an image makes the init, PUT and post calls in order, and the post body has `author: "urn:li:person:s1"`, `visibility: "PUBLIC"`, `lifecycleState: "PUBLISHED"` and `content.media.id` from init;
  - a post response with header `x-restli-id: urn:li:share:9` returns `postId: "urn:li:share:9"` and the feed URL;
  - every `/rest/` request carries `Linkedin-Version: 202611`;
  - `checkPart` returns `unknown`.

- [ ] **Step 2: Run** `pnpm test lib/social/providers/linkedin.test.ts`. Expected: FAIL.

- [ ] **Step 3: Implement and register.**

- [ ] **Step 4: Run** `pnpm test lib/social`. Expected: PASS.

- [ ] **Step 5: Commit.** `feat(social): linkedin provider for personal profile posts`

---

### Task 10: Scheduling on approval, retry and reschedule

**Files:**
- Create: `lib/publish/schedule.ts`, `lib/publish/copy.ts`
- Modify: `app/actions/studio.ts` (`approveDraftAction`, `skipDraftAction`), `lib/whatsapp/review.ts` (approve and skip taps), `lib/social/oauth.ts` (`finishConnect`), `lib/jobs/heartbeat.ts`, `lib/whatsapp/copy.ts`
- Test: `lib/publish/schedule.test.ts`, `lib/publish/copy.test.ts`, `lib/whatsapp/review.test.ts` (extend)

**Interfaces:**
- Consumes: `approveDraft` and `skipDraft` (`lib/review.ts`), `getSocialAccount` (Task 3), `enqueueJob` and `cancelJob` (Task 4), `requestWake` (Task 5) and `normalizeProposedTime` (`lib/drafts/schedule.ts`).
- Produces, in `lib/publish/schedule.ts`:
  ```ts
  export type ScheduleOutcome =
    | { readonly kind: "scheduled"; readonly at: string; readonly now: boolean }   // now: publishes right away
    | { readonly kind: "waiting_for_account" }
    | { readonly kind: "not_schedulable" };                                         // state or revision moved on
  export async function schedulePublish(input: { brandId: string; draftId: string; revision: number; now: Date }): Promise<ScheduleOutcome>;
  export async function approveAndSchedule(input: Parameters<typeof approveDraft>[0] & { now: Date }): Promise<{ review: ReviewResult; schedule: ScheduleOutcome | null }>;
  export async function retryDraft(input: { brandId: string; draftId: string; expectedRevision: number; now: Date }): Promise<{ review: ReviewResult; schedule: ScheduleOutcome | null }>;
  export async function rescheduleDraft(input: { brandId: string; draftId: string; scheduledAt: string; now: Date }): Promise<{ ok: true; schedule: ScheduleOutcome } | { ok: false; message: string }>;
  export async function cancelPublish(draftId: string): Promise<void>;       // cancelJob("publish:<draftId>")
  export async function scheduleWaitingDrafts(input: { brandId?: string; platform?: SocialPlatform; now: Date }): Promise<number>;
  export async function unscheduleForPlatform(input: { brandId: string; platform: SocialPlatform }): Promise<number>;
  ```
- **`schedulePublish` rules:**
  1. If there's no `active` account for the draft's platform, return `waiting_for_account` and leave the draft `approved`.
  2. `at` is the draft's `scheduled_at` when that's more than 60 s after `now`; otherwise it's `now`.
  3. Run `update "draft" set "status" = 'scheduled', "scheduled_at" = <at>, "error" = null where id, brand, revision and "status" in ('approved','failed','scheduled') returning *`. No row means `not_schedulable`.
  4. `enqueueJob` `publish_post` `{ draftId, revision }` with key `publish:<draftId>` at `at`, then `requestWake`.
- **`retryDraft`** runs only from `failed` (`canApply("retry")`), then calls `schedulePublish`. A retry's time is always now, because `at` falls back to now when `scheduled_at` is past.
- **`rescheduleDraft`** validates with `normalizeProposedTime`, then `update "scheduled_at"` where status is in `('approved','scheduled','failed')`, then calls `schedulePublish`.
- **`scheduleWaitingDrafts`** finds `approved` drafts (optionally for one brand and platform) whose brand has an active account for the draft's platform, and schedules each. It's added to `HEARTBEAT_STEPS` (all brands), and called from `finishConnect` (that brand and platform).
- **`unscheduleForPlatform`** moves `scheduled` drafts for that brand and platform back to `approved` and cancels their jobs. Task 14 calls it on disconnect.
- Skip and edit of a `scheduled` draft call `cancelPublish(draftId)` after the review write succeeds. The job re-checks the draft anyway (Task 11), so a missed cancel can't publish stale text.
- Produces, in `lib/publish/copy.ts`: `scheduleMessage(outcome: ScheduleOutcome, label: string, timezone: string): string`. The copy is exact:

  | Outcome | Copy |
  |---|---|
  | `scheduled`, `now: true` | `Publishing the ${label} post now. I'll send the link when it's live.` |
  | `scheduled`, `now: false` | `Scheduled the ${label} post for ${formatLocalTime(at, timezone)}.` |
  | `waiting_for_account` | `Approved. Connect ${label} on the Channels page and I'll schedule it.` |
  | `not_schedulable` | `That draft changed. Showing the latest.` |

- WhatsApp: in `lib/whatsapp/review.ts`, the approve tap calls `approveAndSchedule` and replies `scheduleMessage(...)` instead of `COPY.approved`. `COPY.alreadyApproved` becomes `"That draft is already approved."`. The web `approveDraftAction` returns the same message in its result, for the Studio toast (Task 15).

- [ ] **Step 1: Write the failing tests** (`schedule.test.ts`, mocking `db.execute`, `getSocialAccount`, `enqueueJob` and `requestWake`):
  - with no account, the result is `waiting_for_account` and nothing is written or enqueued;
  - `scheduled_at` 2 hours ahead gives `scheduled` at that time with `now: false`, and enqueues `publish:<id>` for that time;
  - `scheduled_at` 30 s ahead, null or in the past gives `now: true` and enqueues for `now`;
  - when the update returns no row, the result is `not_schedulable` and nothing is enqueued;
  - `retryDraft` on a `scheduled` draft returns the review failure `invalid_state` without scheduling;
  - `rescheduleDraft` with `"not a time"` returns `{ ok: false, message: "I couldn't read that time." }`;
  - `scheduleWaitingDrafts({ brandId, platform: "x", now })` schedules both approved X drafts and returns 2;
  - **Review Focus 1:** two concurrent `approveAndSchedule` calls where the second `approveDraft` returns `invalid_state` give exactly one `enqueueJob`.

  In `copy.test.ts`, assert the four copy lines. Use `formatLocalTime` from `lib/studio/view-model.ts` for the time.

  In `review.test.ts` (WhatsApp):
  - an approve tap with an active account replies with the "Publishing the X post now…" text;
  - a skip tap on a `scheduled` draft calls `cancelPublish`.

- [ ] **Step 2: Run** `pnpm test lib/publish lib/whatsapp/review.test.ts`. Expected: FAIL.

- [ ] **Step 3: Implement,** and wire the callers listed under Files.

- [ ] **Step 4: Run** `pnpm test && pnpm typecheck`. Expected: PASS.

- [ ] **Step 5: Commit.** `feat(publish): schedule on approve, retry, reschedule and waiting drafts`

---

### Task 11: The publish runner

**Files:**
- Create: `lib/publish/run.ts`, `lib/publish/publications.ts`, `lib/publish/media.ts`
- Modify: `lib/publish/copy.ts` (failure reasons), `lib/publish/schedule.ts` (`recoverStuckPublishing` heartbeat step), `lib/jobs/handlers.ts` (register `publish_post`)
- Test: `lib/publish/run.test.ts`, `lib/publish/media.test.ts`, `lib/publish/publications.test.ts`

**Interfaces:**
- Consumes: Tasks 3 to 10.
- Produces, in `lib/publish/publications.ts`:
  - `openPublication(input: { brandId; draftId; revision; platform }): Promise<PublicationRecord>`, keyed `"<draftId>:<revision>"` with insert on conflict do nothing, then a select. `PublicationRecord` has `{ id, status, parts: PublishedPart[], pendingRef, attempts, startedAt }`.
  - `beginAttempt(id): Promise<number>` sets `status = 'sending'` and `attempts = attempts + 1`, and returns `attempts`.
  - `setPendingRef(id, ref: string | null)`.
  - `recordPart(id, part: PublishedPart)` appends to `parts` only when no part with that `index` is there yet, and clears `pending_ref`.
  - `finishPublication(id, status: "sent" | "ambiguous" | "failed", error: string | null)`.
  - `countSentSince(brandId, since: Date): Promise<number>`.
- Produces, in `lib/publish/media.ts`: `checkImages(platform: SocialPlatform, assets: readonly { blobUrl; mediaType; byteSize }[]): { ok: true; images: PublishImage[] } | { ok: false; reason: string }`.

  | Platform | Images used | Types | Max size |
  |---|---|---|---|
  | `x` | up to 4 | `image/jpeg`, `image/png`, `image/gif`, `image/webp` | 5 MB |
  | `threads` | the first | `image/jpeg`, `image/png` | 8 MB |
  | `linkedin` | the first | `image/jpeg`, `image/png`, `image/gif` | 36 MB |

- Produces, in `lib/publish/run.ts`: `runPublishJob: JobHandler<"publish_post">`, with injectable deps (`provider`, `now`, `fetch`, `elapsed`) for tests.
- Failure copy in `lib/publish/copy.ts`, exact:
  - `notConnected(label)`: `"${label} isn't connected. Connect it on the Channels page, then tap Retry."`
  - `reconnect(label)`: `"harpy lost access to ${label}. Sign in again on the Channels page, then tap Retry."`
  - `dailyLimit`: `"harpy posts at most 25 times a day. Tap Retry tomorrow."`
  - `image(reason)`: `"The image can't be posted: ${reason}."`
  - `unknownOutcome(label)`: `"${label} didn't confirm the post. Check your profile before you tap Retry."`
  - `generic(label, detail)`: `"${label} said: ${detail}"`

**The runner, in order:**
1. Load the draft.
   - If it's gone, its revision differs from the payload, or its status isn't `scheduled`, return `done`. *(Review Focus 2.)*
   - If `scheduled_at` is more than 30 s after now, return `reschedule` at `scheduled_at`.
2. If `countSentSince(brand, now - 24 h) >= PUBLISHES_PER_DAY`, fail the draft with `dailyLimit`.
3. Get the active account; if there's none, fail the draft with `notConnected`.
4. Claim: `update "draft" set "status" = 'publishing' where id, brand, revision and "status" = 'scheduled' returning *`. No row means `done`.
5. Call `openPublication`. If its status is `sent`, mark the draft published from the stored parts and return `done`. If its status is `sending` or `ambiguous`, the last attempt didn't finish, so check the next unposted part first (step 8's ambiguous rule) before sending anything.
6. `getAccessToken`. An `auth` error runs `markAccountNeedsReauth`, and only when that returns true enqueues `notify_reconnect` (`reason: "revoked"`). Then fail the draft with `reconnect`. *(Review Focus 4.)*
7. Load the draft's media assets for this brand and run `checkImages`. A failure fails the draft with `image(reason)`.
8. Parts: X and Threads use `draft.posts` (the thread parts; a single post is one part). LinkedIn uses the whole `draft.text` as one part.
   - For each index from `parts.length` on: `beginAttempt`, then `publishPart` (images only on part 0, `replyToPostId` = the previous part's `postId`, `onPendingRef = setPendingRef`), then `recordPart`.
   - Stop early and return `retry` at now + 5 s when `elapsed() > PART_TIME_BUDGET_MS`. Parts already posted are kept. *(Review Focus 3.)*
9. All parts done:
   - `finishPublication(sent)`;
   - `update "draft" set "status" = 'published', "published_at" = now(), "external_post_id" = <part 0 id>, "external_url" = <part 0 url>, "error" = null, "publish_notified_at" = null where status = 'publishing' and revision`;
   - enqueue `notify_published` at now + 60 s with its key;
   - return `done`.
10. Errors from `publishPart` or `checkPart`:

    | `ProviderError.kind` | What happens |
    |---|---|
    | `auth` | as step 6 |
    | `permanent` | fail the draft with `generic(label, detail)`, or `detail` alone for the X credits message |
    | `retryable` | if `attempts < 3`: draft back to `scheduled`, return `retry` at now + `max(PUBLISH_RETRY_DELAYS_MS[attempts - 1], retryAfterMs)`. Otherwise fail with `generic` |
    | `ambiguous` | `finishPublication(ambiguous)`, draft back to `scheduled`, return `retry` at now + `AMBIGUOUS_RECHECK_MS` |

    On the next run of an ambiguous part, call `checkPart(since: publication.startedAt)`:
    - `published`: `recordPart` and continue with the next part;
    - `not_found`: send again;
    - `unknown` (LinkedIn): fail the draft with `unknownOutcome(label)`.

    Any other thrown error counts as `retryable`.
11. Failing a draft is `update "draft" set "status" = 'failed', "error" = <message> where id, brand, revision and status in ('publishing','scheduled') returning *`, then `finishPublication(failed)`. Only when a row came back, enqueue `notify_failed` `{ draftId, revision }` at now. Return `done`, because the failure is handled.
- **`recoverStuckPublishing(now)`** (a heartbeat step): drafts `publishing` with `updated_at` older than `STUCK_PUBLISHING_MS` go back to `scheduled` and get their `publish:<id>` job re-enqueued at now. Their `post_publication` row then routes the next run through the ambiguous check.

- [ ] **Step 1: Write the failing tests** (`run.test.ts`, with a fake provider, store and clock; one test per numbered line):
  - **Review Focus 2:** a draft whose revision moved from 3 to 4 returns `done`, with no claim and no provider call. A draft now `skipped` also returns `done`.
  - The 26th post in 24 hours fails with the daily-limit copy and enqueues `notify_failed`.
  - No account fails with `notConnected("X")`.
  - **Review Focus 4:** an auth error on two drafts of the same account enqueues `notify_reconnect` once (the second `markAccountNeedsReauth` returns false). Both drafts end `failed` with `reconnect("X")`.
  - A two-part X thread posts part 0 with media and part 1 with `replyToPostId` = part 0's id. The draft becomes `published` with part 0's url, and `notify_published` is enqueued at now + 60 s.
  - **Review Focus 3:** a publication with `parts: [{ index: 0 }]` posts only part 1, replying to part 0's id. Part 0 is never sent again.
  - A `retryable` error on attempt 1 returns `retry` at now + 60 s with the draft back to `scheduled`. On attempt 3 it fails.
  - An `ambiguous` error returns `retry` at now + 120 s. On the next run, `checkPart` returning `published` records the part without calling `publishPart`.
  - LinkedIn `ambiguous`, then `checkPart` returning `unknown`, fails with `unknownOutcome("LinkedIn")`.
  - The elapsed budget exceeded after part 1 of 3 returns `retry` at now + 5 s, with two parts recorded.
  - `media.test.ts`: `checkImages("threads", [{ mediaType: "image/webp" }])` fails with a reason naming JPEG or PNG; a 6 MB PNG for X fails with "larger than 5 MB"; X with five images uses four.
  - `publications.test.ts`: the `recordPart` SQL guards on the index not already being present, and `openPublication` uses `on conflict ("idempotency_key") do nothing`.

- [ ] **Step 2: Run** `pnpm test lib/publish`. Expected: FAIL.

- [ ] **Step 3: Implement,** register `publish_post: runPublishJob` in `JOB_HANDLERS`, and append `recoverStuckPublishing` to `HEARTBEAT_STEPS`.

- [ ] **Step 4: Run** `pnpm test && pnpm typecheck`. Expected: PASS.

- [ ] **Step 5: Commit.** `feat(publish): idempotent, resumable publish runner`

---

### Task 12: Publishing notifications and outbox fixes

**Files:**
- Create: `lib/notify/publishing.ts`
- Modify: `lib/notify/types.ts`, `lib/notify/store.ts`, `lib/whatsapp/cards.ts` (verbs), `lib/whatsapp/review.ts` (new taps; release a tap claim on throw), `lib/whatsapp/copy.ts`, `lib/whatsapp/cloud-api.ts` (timeout), `lib/whatsapp/inbound.ts` (timeouts), `lib/whatsapp/statuses.ts` (if it calls the claim), `lib/jobs/handlers.ts`
- Test: `lib/notify/publishing.test.ts`, `lib/notify/store.test.ts`, `lib/whatsapp/cards.test.ts`, `lib/whatsapp/review.test.ts`, `lib/whatsapp/cloud-api.test.ts`

**Interfaces:**
- `NotificationKind` gains `"post_published" | "post_failed" | "reconnect_needed"`. `NotificationPayload` becomes a union:
  ```ts
  | { kind: "post_published"; drafts: readonly { id: string; platform: SocialPlatform; url: string | null }[] }
  | { kind: "post_failed"; draftId: string; revision: number }
  | { kind: "reconnect_needed"; accountId: string; reason: "expiring" | "expired" | "revoked" }
  ```
- `HarpyAction` gains these verbs:

  | Verb | Id |
  |---|---|
  | `retry` | `harpy:retry:<draftId>:<revision>` |
  | `open` | `harpy:open:<draftId>` |
  | `posted` | `harpy:posted:<notificationId>` |
  | `channels` | `harpy:channels` |

  Each id stays under 256 characters.
- Produces, in `lib/notify/publishing.ts`, three job handlers. The recipient is `findWhatsAppRecipient(brandId, brand.ownerUserId)`. When WhatsApp isn't configured or there's no recipient, each handler returns `done` without sending.
  - **`notifyPublishedJob: JobHandler<"notify_published">`**
    - It claims with `update "draft" set "publish_notified_at" = now() where "brand_id" = <brand> and "status" = 'published' and "publish_notified_at" is null returning "id", "platform", "external_url"`. No rows means `done`.
    - It inserts one `post_published` notification, keyed `post_published:<sha256 of the sorted ids>`.
    - With the window open, it sends a text: `COPY.posted(items)`.
    - With the window closed, it sends the `harpy_post_published` template with param 1 = the labels joined as "X, LinkedIn and Threads", and the button payload `harpy:posted:<notificationId>`.
  - **`notifyFailedJob: JobHandler<"notify_failed">`**
    - If the draft is no longer `failed` at that revision, it returns `done`.
    - With the window open, it sends an interactive button message: body `` `Your ${label} post couldn't be published. ${draft.error}` ``, buttons Retry (`harpy:retry:…`) and Open (`harpy:open:…`).
    - With the window closed, it sends the `harpy_post_failed` template with params `[label, templateParam(draft.error, 80)]` and the payloads `[retry, open]`.
  - **`notifyReconnectJob: JobHandler<"notify_reconnect">`**
    - With the window open, it sends the text `COPY.reconnect(label, by, channelsUrl)`.
    - With the window closed, it sends the `harpy_reconnect_needed` template with params `[label, by]`, where `by` is the access expiry in the brand time zone (`"Mon 14 Dec"`) or `"today"`, and the payload `harpy:channels`.
  - Every send goes through `insertNotification`, then `markNotificationSent` or `markNotificationFailed`. A failed send throws, so the job dispatcher retries it.
- WhatsApp tap handling, in `handleHarpyAction`:

  | Tap | Reply |
  |---|---|
  | `retry` | `retryDraft(...)`, then `scheduleMessage(...)`, or the review failure reply |
  | `open` | `` `Open it in harpy: ${appUrl("/calendar")}` `` |
  | `posted` | reads the notification's payload and replies `COPY.posted(items)` |
  | `channels` | `` `Open Channels: ${appUrl("/channels")}` `` |

- New `COPY` entries (exact):
  - `posted(items)`: one item gives `` `Posted to ${label}: ${url}` ``. Several items give `"Posted:"` followed by one `` `${label}: ${url}` `` line each. A null url reads `"live"`.
  - `reconnect(label, by, url)`: `` `harpy needs you to sign in to ${label} again by ${by}. Open Channels: ${url}` ``.
- Outbox fixes (carried over from stage 3):
  - `claimTemplateFallback` also takes `pending` rows: `where id and (("status" = 'sent' and "delivery" = 'service') or "status" = 'pending')`, setting `status = 'sent'` and `delivery = 'template'`.
  - `markNotificationSent` only writes where `"status" = 'pending'`, so a fallback that won the race keeps its template delivery.
  - `sendWhatsApp` passes `signal: AbortSignal.timeout(20_000)`.
  - In `lib/whatsapp/inbound.ts`, voice-note download and transcription get `AbortSignal.timeout(30_000)`.
  - In `lib/whatsapp/review.ts`, the `reply()` helper logs `console.error("whatsapp reply failed", code)` when `!ok`. `handleHarpyAction` deletes the `wa:tap:<id>` claim when its work throws, then rethrows, so the redelivered tap runs.
- Register the three handlers in `JOB_HANDLERS`.

- [ ] **Step 1: Write the failing tests:**
  - `parseHarpyActionId("harpy:retry:d1:3")` gives `{ verb: "retry", draftId: "d1", revision: 3 }`;
  - `harpy:posted:n1` and `harpy:channels` round-trip through `harpyActionId`;
  - `notifyPublishedJob` with two claimed drafts and the window open sends one text that starts `"Posted:"` with two lines;
  - with the window closed, it sends the template with param `"X and LinkedIn"` and payload `harpy:posted:<id>`;
  - with no rows claimed, nothing is sent;
  - `notifyFailedJob` for a draft that has since moved to `scheduled` sends nothing;
  - `notifyReconnectJob` with the window closed sends `harpy_reconnect_needed` with `["LinkedIn", "Mon 14 Dec"]` for an expiry of 2026-12-14 in `Asia/Kolkata`;
  - a `retry` tap calls `retryDraft` and replies with the schedule message;
  - a tap whose handler throws deletes `wa:tap:<id>` and rethrows;
  - `store.test.ts`: the `claimTemplateFallback` SQL contains `"status" = 'pending'`, and `markNotificationSent` filters on `"status" = 'pending'`;
  - `cloud-api.test.ts`: the fetch init has a `signal`.

- [ ] **Step 2: Run** `pnpm test lib/notify lib/whatsapp`. Expected: FAIL.

- [ ] **Step 3: Implement.**

- [ ] **Step 4: Run** `pnpm test && pnpm typecheck`. Expected: PASS.

- [ ] **Step 5: Commit.** `feat(notify): published, failed and reconnect notifications on whatsapp`

---

### Task 13: Token upkeep

**Files:**
- Create: `lib/social/upkeep.ts`
- Modify: `lib/jobs/handlers.ts`
- Test: `lib/social/upkeep.test.ts`

**Interfaces:**
- Produces: `runTokenUpkeep: JobHandler<"token_upkeep">`. It returns `done` for a missing or non-active account. Otherwise it applies the platform rule below and returns `reschedule` at now + 24 h.

| Platform | Rule |
|---|---|
| `threads` | If `now - tokensUpdatedAt >= 7 days`, call `provider.refresh` and `saveRefreshedTokens` |
| `x` | If `now - tokensUpdatedAt >= 30 days`, refresh through `getAccessToken` with a forced refresh, which keeps the 6-month refresh token alive |
| `linkedin` | If `accessExpiresAt <= now`, mark `needs_reauth`, enqueue `notify_reconnect` (`expired`) and return `done`. Otherwise, if 10 days or fewer are left, enqueue `notify_reconnect` (`expiring`) keyed `reconnect:<id>:expiring:<accessExpiresAt ISO>`, so each token gets one reminder |

A refresh `auth` error marks `needs_reauth`, enqueues `notify_reconnect` (`revoked`) when the mark returned true, and returns `done`.

- [ ] **Step 1: Write the failing tests:**
  - Threads with `tokensUpdatedAt` 8 days ago refreshes once and reschedules at now + 24 h; at 2 days, no refresh.
  - LinkedIn with 9 days left enqueues `reconnect:<id>:expiring:<iso>` once. Running again the next day enqueues the same key (the upsert keeps one row) and still reschedules.
  - LinkedIn expired: marks `needs_reauth`, enqueues `expired` and returns `done`.
  - X refresh throwing `auth` marks `needs_reauth` and enqueues `revoked` once.
  - A `revoked` account returns `done` with no provider call.

- [ ] **Step 2: Run** `pnpm test lib/social/upkeep.test.ts`. Expected: FAIL.

- [ ] **Step 3: Implement and register `token_upkeep`.** Add `force?: boolean` to `getAccessToken`'s deps, and pin it in `tokens.test.ts`.

- [ ] **Step 4: Run** `pnpm test lib/social`. Expected: PASS.

- [ ] **Step 5: Commit.** `feat(social): weekly threads refresh, x keep-alive and linkedin reminders`

---

### Task 14: Social accounts on the Channels page

**Files:**
- Create: `app/actions/social.ts`, `lib/social/view.ts`
- Modify: `app/(app)/channels/_components/channels-view.tsx`
- Test: `lib/social/view.test.ts`

**Interfaces:**
- Produces, in `lib/social/view.ts`:
  - `type SocialAccountView = { platform: SocialPlatform; label: string; state: "not_set_up" | "not_connected" | "connected" | "needs_reauth"; handle: string | null; reconnectBy: string | null }`.
  - `toSocialAccountViews(input: { configured: Readonly<Record<SocialPlatform, boolean>>; accounts: readonly SocialAccountRecord[]; now: Date }): SocialAccountView[]`. It lists the platforms in `SOCIAL_PLATFORMS` order.
    - A revoked account reads as `not_connected`.
    - `reconnectBy` is the ISO expiry for LinkedIn within 10 days, otherwise null.
  - `socialNoticeFromQuery(params: { social?: string; platform?: string; reason?: string }): { tone: "success" | "error"; text: string } | null`. The text is exact:

    | Query | Text |
    |---|---|
    | `connected` | `` `${label} is connected.` `` |
    | `error` + `denied` | `` `${label} wasn't connected. You cancelled the sign-in.` `` |
    | `error` + `signin` | `"Sign in to harpy first, then connect your accounts."` |
    | `error` + `not_configured` | `` `${label} isn't set up for harpy yet.` `` |
    | `error` + anything else | `` `Couldn't connect ${label}. Try again.` `` |

- Server actions in `app/actions/social.ts`:
  - `listSocialAccountsAction(): Promise<{ ok: true; accounts: SocialAccountView[] } | { ok: false }>`.
  - `disconnectSocialAccountAction(platform: SocialPlatform): Promise<{ ok: boolean }>` runs `disconnectSocialAccount`, then best-effort `provider.revoke`, then `unscheduleForPlatform` (Task 10).
- UI, per card:

  | State | Shows |
  |---|---|
  | `not_set_up` | the muted line "Not set up yet. The setup guide is docs/social-setup.md." |
  | `not_connected` | a Connect button linking to `/api/social/<platform>/connect` (a plain `<a>`, not a server action) |
  | `connected` | handle, status pill "Connected", and a Disconnect `ConfirmActionButton` with the body `` `harpy will stop posting to ${label}. Scheduled ${label} posts wait until you connect again.` `` |
  | `needs_reauth` | the failed-status pill and a "Sign in again" link to the same connect route |

  It reads `useSearchParams()` once and shows `socialNoticeFromQuery` with `sonner`'s `toast`. The "Available in a later stage" tooltip and the disabled button go.

- [ ] **Step 1: Write the failing tests** (`view.test.ts`):
  - with X configured and connected, Threads configured and not connected, and LinkedIn not configured, the three states come out in order;
  - LinkedIn connected and expiring in 5 days gives `reconnectBy` set; at 20 days, null;
  - a revoked account reads as `not_connected`;
  - each `socialNoticeFromQuery` row above;
  - an unknown `platform` gives null.

- [ ] **Step 2: Run** `pnpm test lib/social/view.test.ts`. Expected: FAIL.

- [ ] **Step 3: Implement.**

- [ ] **Step 4: Verify.** Run `pnpm test && pnpm typecheck && pnpm build`. Expected: PASS. Then run `pnpm dev`, open `/channels` signed in, and check that each card shows the right state for your local env.

- [ ] **Step 5: Commit.** `feat(channels): connect, reconnect and disconnect social accounts`

---

### Task 15: Calendar, and publishing state in Studio

**Files:**
- Create: `lib/calendar/query.ts`, `lib/calendar/view-model.ts`, `app/actions/calendar.ts`, `app/(app)/calendar/_components/calendar-view.tsx`, `app/(app)/calendar/_components/post-dialog.tsx`
- Modify: `app/(app)/calendar/page.tsx`, `lib/studio/snapshot.ts` (Up next), `app/(app)/_components/studio/studio-draft.tsx`, `app/(app)/_components/studio/studio-rail.tsx`
- Test: `lib/calendar/view-model.test.ts`, `lib/calendar/query.test.ts`

**Interfaces:**
- Produces, in `lib/calendar/query.ts`:
  - `listCalendarDrafts(brandId: string, range: { from: Date; to: Date }): Promise<DraftRecord[]>`. It returns drafts with status in `('scheduled','publishing','published','failed')` whose `coalesce("published_at", "scheduled_at")` falls in `[from, to)`.
  - `listWaitingDrafts(brandId: string): Promise<DraftRecord[]>`, for `approved` drafts, which wait for an account.
- Produces, in `lib/calendar/view-model.ts`:
  - `weekStartFor(now: Date, timezone: string): string` gives the local Monday as `YYYY-MM-DD`.
  - `weekRange(weekStart: string, timezone: string): { from: Date; to: Date }` covers the local Monday 00:00 to the next Monday 00:00 as instants.
  - `buildWeek(input: { weekStart: string; timezone: string; drafts: readonly DraftRecord[] }): { days: { date: string; label: string; items: CalendarItem[] }[] }` returns 7 days, each with items sorted by time. `label` is like `"Mon 14"`.
  - `type CalendarItem = { draftId: string; revision: number; platform: SocialPlatform; status: DraftState; time: string; title: string; url: string | null; error: string | null }`. `time` is `published_at ?? scheduled_at`, and `title` is the first line, cut to 60 characters.
  - `localInputToIso(value: string, timezone: string): string | null` turns a `datetime-local` value (`YYYY-MM-DDTHH:mm`) read in the brand's time zone into an ISO instant, or null if invalid. Its counterpart is `isoToLocalInput(iso: string, timezone: string): string`.
- Server actions in `app/actions/calendar.ts`:
  - `getCalendarWeekAction({ weekStart?: string }) → { ok: true; timezone; weekStart; days; waiting: CalendarItem[]; jobsConfigured: boolean }`;
  - `rescheduleDraftAction({ draftId, local: string })`, which uses `localInputToIso`, then `rescheduleDraft`, then `scheduleMessage`;
  - `retryDraftAction({ draftId, expectedRevision })`.
- **Calendar UI:**
  - A header with the week label, previous and next buttons, and a Week / List toggle.
  - **Week view:** 7 columns of `TimelineItem`s.
  - **List view:** the same items grouped by day.
  - **"Waiting for an account":** a section above the views when there are waiting drafts.
  - **Scheduler warning:** when `!jobsConfigured`, a muted banner says `"Scheduling isn't set up yet, so posts won't go out on their own. See docs/social-setup.md."`.
  - **Post dialog:** clicking an item opens it.
    - It shows the text, the status, and the url (an "Open post" link) or the error.
    - **Reschedule** (`<input type="datetime-local">` prefilled with `isoToLocalInput`) is shown for scheduled, failed or approved posts.
    - **Retry** is shown for failed posts.
    - **Skip** is shown for scheduled or failed posts, through the existing `skipDraftAction`.
  - Results show as a `toast`.
- **Studio:**
  - `studio-draft.tsx` shows a status line under the draft: "Scheduled · <local time>", "Posted · View post" (a link), "Couldn't post · <error>" with a Retry button, or "Waiting for <label> to be connected" for an approved draft with no account.
  - The approve toast uses the message the action now returns (Task 10).
  - Up next (`lib/studio/snapshot.ts`) lists `scheduled` and `approved` drafts ordered by `scheduled_at` nulls last. The rail text "Approved drafts show up here." becomes "Scheduled posts show up here."

- [ ] **Step 1: Write the failing tests** (`view-model.test.ts`):
  - `weekStartFor(new Date("2026-12-13T20:00:00Z"), "Asia/Kolkata")` is `"2026-12-14"`, because it's already Monday 01:30 in Kolkata.
  - **Review Focus 5:** `localInputToIso("2027-03-28T09:30", "Europe/London")` is `"2027-03-28T08:30:00.000Z"` (BST starts that day at 01:00 UTC). `localInputToIso("2027-03-27T09:30", "Europe/London")` is `"2027-03-27T09:30:00.000Z"`. `localInputToIso("nope", "UTC")` is null.
  - `isoToLocalInput("2027-03-28T08:30:00.000Z", "Europe/London")` is `"2027-03-28T09:30"`.
  - `buildWeek` puts a post published at `2026-12-14T23:30:00Z` on Tuesday for `Asia/Kolkata`, and sorts two items on one day by time.

  `query.test.ts`: the SQL filters on `brand_id`, the four statuses and `coalesce("published_at", "scheduled_at")`.

- [ ] **Step 2: Run** `pnpm test lib/calendar`. Expected: FAIL.

- [ ] **Step 3: Implement** the helpers, the actions and the UI. Use `Intl.DateTimeFormat` with `timeZone` for every conversion, with no new date library. `localInputToIso` finds the offset by formatting the candidate instant in the zone and correcting once.

- [ ] **Step 4: Verify.** Run `pnpm test && pnpm typecheck && pnpm build`. Expected: PASS. In `pnpm dev`, check that `/calendar` renders the empty week and the scheduler banner.

- [ ] **Step 5: Commit.** `feat(calendar): week and list views with reschedule and retry`

---

### Task 16: Runbook, setup docs and the final check

**Files:**
- Create: `docs/social-setup.md`
- Modify: `docs/setup-and-deploy.md` (env table; a "Stage 4: Publishing" section with deploy notes and an owner checklist), `docs/how-the-chatbot-works.md` (a short publishing paragraph), `README.md` (if it lists features)

- [ ] **Step 1: Write `docs/social-setup.md`.** One section per app. Each section gives the exact callback URL `https://eve-harpy.vercel.app/api/social/<platform>/callback` (and the localhost one), the env var names, and the commands to set them (`printf '%s' "…" | vercel env add NAME production preview`).
  - **X:**
    - Create a developer app with OAuth 2.0, type "Web App" (a confidential client).
    - Set read and write permissions.
    - Buy pay-per-use credits.
    - Know the costs: $0.015 a post, $0.20 with a link, $0.005 per post read when harpy checks a timed-out post.
  - **Threads:**
    - Create a Meta app with the Threads use case.
    - Add the permissions `threads_basic`, `threads_content_publish` and `threads_manage_replies`.
    - Add your Threads account as a **Threads Tester** and accept the invite in Threads.
    - Without App Review, only testers can connect.
  - **LinkedIn:**
    - Create an app linked to a LinkedIn Page you admin.
    - Add the products "Sign In with LinkedIn using OpenID Connect" and "Share on LinkedIn".
    - The API version harpy pins is `202611` (sunsets 2027-11-16). Change `LINKEDIN_VERSION` before then.
    - Tokens last 60 days. harpy reminds you about 10 days before.
  - **QStash:**
    - Create a QStash account (free tier: 1,000 messages a day).
    - Set the four `QSTASH_*` vars, including `QSTASH_URL` for your region.
    - After the deploy, run `pnpm jobs:setup` once. It creates the `harpy-heartbeat` schedule (every 5 minutes, about 288 messages a day).

- [ ] **Step 2: Add the "Stage 4: Publishing" section to `docs/setup-and-deploy.md`.**
  - **Deploy order:** the owner runs `! pnpm db:migrate:production` (migration 0012 only adds tables and one column), then merges. Then they set the env vars and redeploy, then run `pnpm jobs:setup`.
  - **Owner checklist:**
    1. Connect X, Threads and LinkedIn on Channels.
    2. **Test X first:** approve a two-part X thread drafted for "now" and confirm both parts post as a chain. This is the unconfirmed self-reply rule.
    3. Approve a Threads draft with an image and confirm it posts with the image.
    4. Approve a LinkedIn draft for 10 minutes ahead and confirm it posts within a minute of the time.
    5. Disconnect X while an X post is scheduled. Confirm it moves to "Waiting for an account", then reconnect and confirm it's scheduled again.
    6. Force a failure (for example, approve an X post longer than 280 characters on a non-Premium account). Confirm the WhatsApp failure message, then tap Retry.
    7. Check the Calendar week and list views, and a reschedule.
    8. Check the morning WhatsApp reconnect reminder (LinkedIn) later, around day 50.

- [ ] **Step 3: Run the full verification.**

  ```bash
  pnpm test && pnpm typecheck && pnpm build && pnpm eve:build
  ```

  Expected: all pass, with the test count above the 1000 that stage 3 left.

- [ ] **Step 4: Commit.** `docs: social app runbook and stage 4 setup`
