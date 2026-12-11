# harpy local writer and daily caps Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Approved people can write Studio drafts with an open model on their own computer (Ollama), and everything that still runs on the owner's AI account has a daily per-person cap for anyone who isn't the owner.

**Architecture:**
- **The server decides, the browser only runs the model.**
  - A prepare action builds the same writer message and JSON schema the cloud writer gets.
  - The browser sends them to Ollama on `http://localhost:11434`.
  - A submit action replays the browser's outputs through the existing `writeTarget` / `runDrafting` / `runRevision` code, so local drafts get the same parse, lint, repair and save as cloud drafts.
- **Caps** are a small `lib/caps` module on the existing Upstash Redis. They are spent at the one place each channel starts a cloud turn:
  - eve auth for web chat and Studio;
  - `planInbound` for WhatsApp;
  - `decideSlackInbound` for Slack;
  - `generateBrandImage` for images.

**Tech Stack:** Next.js 16.2.6 (cacheComponents), React 19, eve 0.82, zod 4.4.3 (`z.toJSONSchema`), Upstash Redis, vitest 5 (node env, `lib/**` and `components/**` only), Ollama HTTP API from the browser with `fetch`.

**Spec:** `docs/superpowers/specs/2026-12-11-harpy-local-writer-design.md`

**Branch:** `harpy-local-writer`, on top of `harpy-access-requests` (PR #6). Rebase onto main once #6 merges.

**Decisions made while planning (the controller's calls; check them in review):**
- **Model sizes.** The Ollama library lists `gemma4:e4b` at 6.6 GB and `gemma4:12b` at 7.7 to 8.0 GB, so the page says "about 7 GB" and "about 8 GB", and asks for 8 GB and 10 GB of free disk. Both tags exist exactly as the spec names them.
- **Which model to recommend.** Chrome reports `navigator.deviceMemory` as 8 at most, so it can't detect 16 GB. The page always recommends the default model. It adds a warning only when the browser reports less than 8.
- **Refusals from eve auth.** They use the documented `ForbiddenError` (403) with a `code`, not a 429. eve 0.82 documents only 401 and 403 for auth functions. The browser checks the caps first (without spending) and shows the cap copy, so a 403 is only seen by someone calling eve's API directly.
- **Hourly chat limit.** The hourly `chat:send` limit moves into eve auth. Studio requests (messages starting `STUDIO_REQUEST_PREFIX`) skip it, because they have their own hourly `draft:run` / `draft:revise` limits. Every message, Studio included, counts against the daily cloud-turn cap.
- **Links.** Local drafts are written from the idea's text only. The cloud flow has the agent fetch links with `web_fetch`, and a local run has no agent. In local mode, Studio says so when the idea contains a link.
- **Redis.** When Redis isn't configured, caps allow the turn, like `enforceRateLimit`. A Redis error propagates.
- **Time-zone changes.** A person who changes the brand's time zone can reach at most two or three day buckets at once. This is accepted.

## Global Constraints

- Production, preview and `.env.local` share one Neon database. Tests mock `@/lib/db/*`, `@/lib/redis` and `@/lib/rate-limit`, and never import `@/lib/db/client` unmocked. Never run `pnpm dev`, evals, migrations or `vercel` commands.
- No schema change and no migration. 0013 is the last migration and is frozen.
- No new dependency. The browser calls Ollama with `fetch`.
- Before writing code that touches eve (eve auth, channels, sessions), read the relevant guide in `node_modules/eve/docs/`, as AGENTS.md requires.
- Copy: no em dashes, en dashes or curly quotes. "harpy" and "eve" are lowercase. Use the exact strings below.
- Tests go in `lib/**/*.test.ts` or `components/**/*.test.ts` only. vitest doesn't run tests under `app/`. Keep logic in `lib/`, and keep `app/actions/*` as thin wrappers.
- Server actions follow `app/actions/studio.ts`: `context()` for the viewer and brand, zod input, and `Failure = { ok: false; message: string }`.
- The brand always comes from the session (`getBrandIdForUser`), never from action input.
- Daily caps, per person per day, reset at midnight in the brand's time zone: cloud turns 20, images 3, voice notes 10. The owner (`isOwnerEmail`) is never capped.
- Cap copy (exact):
  - cloud turns: `You've used today's 20 harpy messages. Studio can keep drafting with the local writer on your computer. More messages tomorrow.`
  - images: `You've used today's 3 images. More tomorrow.`
  - voice notes: `You've used today's 10 voice notes. Type your message instead, or try tomorrow.`
- Local writer copy (exact):
  - status lines: `Ollama isn't running, or harpy can't reach it.`, `Connected. The model isn't downloaded yet.`, `Ready: <model label>.`
  - failure: `Your local writer stopped responding. Check that Ollama is running, then try again.`
  - link note: `The local writer writes from your idea's text. It can't open links.`
- Ollama: origin `http://localhost:11434`. A limit of 3 minutes per call (`180_000` ms). Calls run one target at a time.
- Models (one constant):
  - `gemma4:e4b`: "Gemma 4 E4B", for posts and threads. The default. About 7 GB, needs 8 GB RAM and 8 GB free disk.
  - `gemma4:12b`: "Gemma 4 12B", for long posts, UGC and reel scripts. About 8 GB, needs 16 GB RAM and 10 GB free disk.
- The cloud writer is never used silently as a fallback.

## Review Focus

1. **A message POST whose body isn't plain JSON** (an upload, or a shape eve adds later) must still count as a message. Only a positively identified respond-only body (`inputResponses` and no `message`) is exempt. Test in Task 2.
2. **The day boundary in the brand's time zone**, including an invalid or empty zone (falls back to UTC), and a time just before and just after local midnight. Test in Task 1.
3. **Ollama answers with non-JSON, JSON of the wrong shape, or for the wrong platform.** Nothing is saved, the target shows the server's message, and the idea stays requested so Retry works. Tests in Tasks 5 and 6.
4. **A local submit naming an idea or draft from another brand** returns "That idea is gone." / "That draft is gone." and saves nothing. Test in Task 5.
5. **The owner on every channel** (web, Studio, WhatsApp, Slack, images) is never refused by a daily cap. The hourly limits still apply. Tests in Tasks 1 to 4.

---

### Task 1: Daily caps core

**Files:**
- Create: `lib/caps/limits.ts`, `lib/caps/day.ts`, `lib/caps/daily.ts`, `lib/db/users.ts`
- Modify: `lib/rate-limit.ts` (add a check that doesn't spend)
- Test: `lib/caps/day.test.ts`, `lib/caps/daily.test.ts`, `lib/rate-limit.test.ts` (create if missing)

**Interfaces:**
- Produces:
  - `DAILY_CAPS = { cloudTurns: 20, images: 3, voiceNotes: 10 } as const`
  - `type DailyCapKind = keyof typeof DAILY_CAPS`
  - `CAP_COPY: Record<DailyCapKind, string>` (the exact copy, built from `DAILY_CAPS`)
  - `localDayKey(now: Date, timeZone: string): string`, returning `YYYY-MM-DD`
  - `secondsUntilLocalMidnight(now: Date, timeZone: string): number`
  - `type DailyCapResult = { readonly ok: true } | { readonly ok: false; readonly message: string; readonly retryAfter: number }`
  - `spendDailyCap(input: { readonly kind: DailyCapKind; readonly userId: string; readonly brandId: string; readonly email?: string | null; readonly now?: Date }): Promise<DailyCapResult>`
  - `peekDailyCap(input: same): Promise<DailyCapResult>`, which never increments
  - `assertUnderRateLimit(options: LimitOptions): Promise<void>`, which throws `RateLimitError` when the current window's count is already `>= limit` and never increments; export `LimitOptions`
  - `getUserEmail(userId: string): Promise<string | null>`, in `lib/db/users.ts`

- [ ] **Step 1: Write the failing tests**
  - `day.test.ts`:
    - `localDayKey(new Date("2026-12-11T18:29:00Z"), "Asia/Kolkata")` is `"2026-12-11"`, and with `18:30:00Z` it is `"2026-12-12"`.
    - `secondsUntilLocalMidnight(new Date("2026-12-11T18:29:00Z"), "Asia/Kolkata")` is `60`.
    - `localDayKey(new Date("2026-12-11T03:00:00Z"), "America/New_York")` is `"2026-12-10"`.
    - An invalid zone (`"Mars/Base"`) and `""` behave as `"UTC"`.
  - `daily.test.ts`. Mock `@/lib/redis` with a fake that has `incr`, `get` and `expire` backed by a Map, mock `@/lib/db/brands` `getBrandSettings`, mock `@/lib/db/users`, and use `vi.stubEnv("HARPY_OWNER_EMAIL", "owner@x.com")`.
    - `spends 20 cloud turns and refuses the 21st with CAP_COPY.cloudTurns and retryAfter = seconds to local midnight`.
    - `keys by user and local day`: the key is `cap:cloudTurns:<userId>:<YYYY-MM-DD>`, and `expire` is called once, on the first spend, with `secondsUntilLocalMidnight + 3600`.
    - `never caps the owner`: with `email: "Owner@X.com "`, the 25th spend is `ok: true` and Redis is not touched.
    - `looks up the email when none is given`: `getUserEmail` is called, and an owner match exempts.
    - `peek does not increment`: after 20 spends, `peekDailyCap` is refused and the count stays 20. After 19 spends, peek is ok.
    - `uses the brand time zone, falling back to UTC`.
    - `allows when Redis is not configured`: `getRedis` returns null.
  - `rate-limit.test.ts`: `assertUnderRateLimit` throws `RateLimitError` when the current window holds `limit`, passes below it, and never calls `incr`.
- [ ] **Step 2: Run `pnpm vitest run lib/caps lib/rate-limit.test.ts`.** Expected: FAIL (modules missing).
- [ ] **Step 3: Implement.**
  - `localDayKey`: `Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" })`.
  - Seconds to midnight: `formatToParts` with `hourCycle: "h23"`, then `86_400 - (h*3600 + m*60 + s)`.
  - Validate the zone with `isValidTimeZone` from `lib/time-zone.ts`.
  - The time zone comes from `getBrandSettings(brandId)`, with the existing safe-read pattern.
  - `getUserEmail` selects `user.email` by id, in the style of `findUserIdByEmail` in `lib/db/brands.ts`.
  - The owner check is `isOwnerEmail(email)`.
- [ ] **Step 4: Run the same command.** Expected: PASS. Then run `pnpm typecheck`.
- [ ] **Step 5: Commit** `feat(caps): daily per-person caps with owner exemption`.

### Task 2: Web caps in eve auth, and the hourly chat limit moves there

**Files:**
- Create: `lib/eve-request.ts`, `lib/caps/web.ts`
- Modify: `lib/eve-auth.ts`, `app/actions/chat.ts` (`checkSendLimitAction`), `app/actions/studio.ts` (add `checkCloudTurnAction`), `app/(app)/_components/studio/idea-composer.tsx`, `idea-item.tsx` and `draft-editor.tsx` (cloud paths check first)
- Test: `lib/eve-request.test.ts`, `lib/eve-auth.test.ts`, `lib/caps/web.test.ts`

**Interfaces:**
- Consumes: Task 1.
- Produces:
  - `type EveRequestKind = "message" | "studio_message" | "other"`
  - `classifyEveRequest(request: Request): Promise<EveRequestKind>`
  - `CHAT_SEND_LIMIT = 25`, `CHAT_SEND_WINDOW_SECONDS = 3600`, exported from `lib/caps/web.ts`
  - `checkWebSend(input: { readonly viewer: Viewer; readonly brandId: string; readonly message: string | null }): Promise<{ readonly allowed: true } | { readonly allowed: false; readonly message: string; readonly retryAfter: number }>`, which spends nothing
  - `checkCloudTurnAction(): Promise<{ allowed: true } | { allowed: false; message: string }>`

- [ ] **Step 1: Read** `node_modules/eve/docs/guides/auth-and-route-protection.md`, and find the request body the eve client sends for `sessions.create` and a follow-up send / respond (search `node_modules/eve/dist` for the client's `fetch` of `/session`). Note the field names in the task report.
- [ ] **Step 2: Write the failing tests.**
  - `eve-request.test.ts`:
    - `GET .../eve/v1/session/s1/stream` is `"other"`.
    - `POST .../eve/v1/session/s1/cancel` (and `compact`, `clear`, `reset`) is `"other"`.
    - `POST /eve/v1/session` with `{ message: "hi" }` is `"message"`.
    - `POST /eve/v1/session/s1` with `{ message: "Studio request: Draft idea i1." }` is `"studio_message"`.
    - `POST /eve/v1/session/s1` with `{ inputResponses: [...] }` and no `message` is `"other"`.
    - A POST with a non-JSON body (`multipart/form-data`) is `"message"`.
    - A path with a service prefix (`/_eve_internal/eve/v1/session`) is classified like `/eve/v1/session`.
    - The original request's body can still be read afterwards.
  - `eve-auth.test.ts`, extending the existing mocks; mock `@/lib/caps/daily` and `@/lib/rate-limit`:
    - `a message POST spends chat:send and the cloud-turn cap once`.
    - `a studio_message spends only the cloud-turn cap`.
    - `GET and other POSTs spend nothing`.
    - `a refused cloud turn throws ForbiddenError with code "daily_cap" and CAP_COPY.cloudTurns`.
    - `a refused hourly send throws ForbiddenError with code "rate_limited" and "Too many requests. Please wait a moment and try again. Retry in <n>s."`.
    - `the owner is not daily-capped`: `spendDailyCap` is called with the session email, and its owner exemption decides. Assert the email is passed.
  - `web.test.ts` (`checkWebSend`):
    - no message: allowed with no checks;
    - over the hourly limit: refused with the `RateLimitError` message and `retryAfter`;
    - at the daily cap: refused with `CAP_COPY.cloudTurns`;
    - only `assertUnderRateLimit` and `peekDailyCap` are called, never a spend.
- [ ] **Step 3: Run `pnpm vitest run lib/eve-request.test.ts lib/eve-auth.test.ts lib/caps/web.test.ts`.** Expected: FAIL.
- [ ] **Step 4: Implement.**
  - **`classifyEveRequest`:**
    - Match the method `POST` and a pathname matching `/\/v1\/session(?:\/[^/]+)?\/?$/`.
    - Read the body with `request.clone()`.
    - Return `"other"` only for a JSON object with `inputResponses` and no `message`.
    - Return `"studio_message"` when `message` is a string starting with `STUDIO_REQUEST_PREFIX`.
    - Return `"message"` for everything else.
  - **`betterAuthEveAuth`.** After the brand is resolved, for a message kind:
    - call `enforceRateLimit({ key: id, limit: CHAT_SEND_LIMIT, prefix: "chat:send", windowSeconds: CHAT_SEND_WINDOW_SECONDS })`, except for `studio_message`;
    - then call `spendDailyCap({ kind: "cloudTurns", userId: id, brandId, email })`;
    - map refusals to `ForbiddenError`.
  - **`checkSendLimitAction`** keeps `assertChatMessageLength` and returns `checkWebSend(...)`. It no longer spends.
  - **`checkCloudTurnAction`** peeks the cloud-turn cap.
  - **Studio cloud paths** (`IdeaComposer.submit` before `createIdeaAction`, `IdeaItem.retry`, `DraftEditor.ask`) call `checkCloudTurnAction` first and show its message with `toast.error` when refused.
- [ ] **Step 5: Run the tests again, then `pnpm typecheck`.** Expected: PASS.
- [ ] **Step 6: Commit** `feat(caps): enforce chat and cloud-turn limits in eve auth`.

### Task 3: WhatsApp and Slack caps

**Files:**
- Modify: `lib/whatsapp/inbound.ts` (`InboundDeps`, `planInbound`), `lib/slack-auth.ts` (`decideSlackInbound`)
- Test: `lib/whatsapp/inbound.test.ts`, `lib/slack-auth.test.ts`

**Interfaces:**
- Consumes: Task 1, `AuthResult.attributes.{brandId,email}` and `principalId`.
- Produces:
  - `InboundDeps.spendCap(kind: DailyCapKind, auth: AuthResult): Promise<DailyCapResult>`
  - `InboundDeps.peekCap(kind: DailyCapKind, auth: AuthResult): Promise<DailyCapResult>`
  - `decideSlackInbound` input gains an optional `spendCloudTurn?: (auth: AuthResult) => Promise<DailyCapResult>`, defaulting to the real one.

- [ ] **Step 1: Write the failing tests.**
  - `inbound.test.ts`:
    - `a refused cloud turn replies with CAP_COPY.cloudTurns and starts no turn`.
    - `a voice note at the voice cap replies with CAP_COPY.voiceNotes and is not transcribed`.
    - `a voice note when the cloud cap is reached replies with the cloud copy before spending a voice note`: `peekCap("cloudTurns")` is refused, and `spendCap("voiceNotes")` is not called.
    - `the cloud turn is spent before an edit reply marks a draft`: when refused, `requestRevision` is not called.
    - `spendCap receives the channel auth` (its `principalId`, `brandId` and `email`).
  - `slack-auth.test.ts`:
    - `a refused cloud turn returns a reply with CAP_COPY.cloudTurns`;
    - `spendCloudTurn is not called for drop or other-brand replies`.
- [ ] **Step 2: Run `pnpm vitest run lib/whatsapp/inbound.test.ts lib/slack-auth.test.ts`.** Expected: FAIL.
- [ ] **Step 3: Implement.**
  - **WhatsApp:**
    - Before transcription, `peekCap("cloudTurns")` then `spendCap("voiceNotes")`. Each refusal is `{ kind: "reply", text: <copy> }`.
    - After the voice and attachment handling and before the edit-target block, `spendCap("cloudTurns")`.
    - The default deps call `spendDailyCap` / `peekDailyCap` with `userId: auth.principalId`, `brandId` and `email` from `auth.attributes`.
  - **Slack:** spend just before returning `{ kind: "turn" }`.
- [ ] **Step 4: Run the tests again.** Expected: PASS. Then run `pnpm typecheck`.
- [ ] **Step 5: Commit** `feat(caps): cap WhatsApp and Slack turns and voice notes`.

### Task 4: Image cap and a Generate button

**Files:**
- Modify: `lib/media/generate.ts`
- Create: `lib/media/draft-image.ts`
- Modify: `app/actions/studio.ts` (add `generateDraftImageAction`), `app/(app)/_components/studio/studio-draft.tsx` (button)
- Test: `lib/media/generate.test.ts`, `lib/media/draft-image.test.ts`

**Interfaces:**
- Consumes: Task 1, `getDraft(brandId, draftId)`, and the store function `attachDraftImageStep` uses (`setDraftMedia` in `lib/drafts/store.ts`).
- Produces:
  - `generateImageForDraft(input: { readonly brandId: string; readonly userId: string; readonly draftId: string; readonly expectedRevision: number }): Promise<{ ok: true; url: string } | { ok: false; message: string }>`
  - `generateDraftImageAction(input: { draftId: string; expectedRevision: number })`, the same result type.

- [ ] **Step 1: Write the failing tests.**
  - `generate.test.ts`:
    - `a person at the image cap gets CAP_COPY.images and no image call`;
    - `the per-person cap is spent before the per-brand cap`;
    - `spendDailyCap gets kind "images", userId and brandId`.
  - `draft-image.test.ts`:
    - `generates from the draft's imagePrompt and attaches it at the expected revision`;
    - `a draft from another brand is "That draft is gone."`;
    - `a draft with no image prompt is "This draft has no image idea."`;
    - `a draft that already has an image is "This draft already has an image."`;
    - `a stale revision is "This draft changed. Refresh and try again."`.
- [ ] **Step 2: Run `pnpm vitest run lib/media`.** Expected: FAIL.
- [ ] **Step 3: Implement.**
  - The person cap goes after `isMediaConfigured()` and before the `image:generate` brand cap. The 50 a day per brand stays as the outer ceiling.
  - Studio shows a "Generate image" button on a post draft that has an image prompt and no image. It toasts the result.
  - Check `lib/studio` snapshot types for the field names of the image prompt and media, and add them to the snapshot if they're missing.
- [ ] **Step 4: Run the tests again, then `pnpm typecheck`.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(caps): per-person image cap and a Generate image button`.

### Task 5: Local writer, server side

**Files:**
- Modify:
  - `lib/drafts/steps.ts`: extract `buildDraftingPlan` and `buildRevisionPlan` from `prepareDrafting` and `prepareRevision`; those two then call the new functions.
  - `lib/drafts/orchestrate.ts`: export `briefFor`; add `generateImages: boolean` to `DraftingPlan` and skip `addImage` when it's false. Cloud plans set `true`.
- Create: `lib/local-writer/replay.ts`, `lib/local-writer/drafting.ts`, `app/actions/local-writer.ts`
- Test: `lib/local-writer/replay.test.ts`, `lib/local-writer/drafting.test.ts`, plus the existing `lib/drafts/steps.test.ts` and `orchestrate.test.ts`, which must still pass.

**Interfaces:**
- Consumes: `writeTarget`, `runDrafting`, `runRevision`, `DraftingDeps` and `RevisionDeps` (build them the way `agent/tools/draft_posts.ts` and `revise_draft.ts` do, but call the step functions directly), `WRITER_INSTRUCTIONS`, `buildWriterMessage`, `buildRevisionMessage`, `outputSchemaFor`, `requestRevision` and `clearRevisionRequest`.
- Produces:
  - `type LocalTargetKey = "x" | "linkedin" | "threads" | "reel_script" | "carousel_outline"`
  - `type LocalWriterJob = { readonly targetKey: LocalTargetKey; readonly label: string; readonly message: string; readonly schema: Record<string, unknown> }`
  - `type LocalSubmitResult = { readonly ok: true; readonly kind: "saved" } | { readonly ok: true; readonly kind: "repair"; readonly message: string } | { readonly ok: false; readonly message: string }`
  - `LOCAL_OUTPUT_MAX_CHARS = 60_000`
  - `replayConversation(outputs: readonly unknown[]): WriterConversation & { readonly asked: readonly string[]; readonly exhausted: boolean }`
  - `prepareLocalDraft(input: { readonly brandId: string; readonly ideaId: string }): Promise<{ ok: true; system: string; jobs: readonly LocalWriterJob[] } | { ok: false; message: string }>`
  - `submitLocalDraft(input: { readonly brandId: string; readonly userId: string; readonly ideaId: string; readonly targetKey: LocalTargetKey; readonly outputs: readonly unknown[] }): Promise<LocalSubmitResult>`
  - `prepareLocalRevision(input: { readonly brandId: string; readonly draftId: string; readonly expectedRevision: number; readonly instruction: string }): Promise<{ ok: true; system: string; job: LocalWriterJob } | { ok: false; message: string }>`
  - `submitLocalRevision(input: { readonly brandId: string; readonly userId: string; readonly draftId: string; readonly instruction: string; readonly outputs: readonly unknown[] }): Promise<LocalSubmitResult>`
  - `abandonLocalRevision(input: { readonly brandId: string; readonly draftId: string }): Promise<void>`
  - Actions in `app/actions/local-writer.ts`: `prepareLocalDraftAction({ ideaId })`, `submitLocalDraftAction({ ideaId, targetKey, outputs })`, `prepareLocalRevisionAction({ draftId, expectedRevision, instruction })`, `submitLocalRevisionAction({ draftId, instruction, outputs })`, `abandonLocalRevisionAction({ draftId })`. Each takes the brand and user from `context()`.

- [ ] **Step 1: Write the failing tests.**
  - `replay.test.ts`:
    - it answers `{ ok: true, data }` in order and records every asked message;
    - past the end it returns `{ ok: false }` and sets `exhausted`.
  - `drafting.test.ts`. Mock the store, brief context, review and step modules as in `lib/drafts/steps.test.ts`.
    - `prepare returns one job per requested target without a draft, with WRITER_INSTRUCTIONS as system, buildWriterMessage(briefFor(...)) as message and z.toJSONSchema(outputSchemaFor(target)) as schema`.
    - `prepare for an idea in another brand is "That idea is gone."`, because `getIdea` is called with the session brand.
    - `submit with one output that lints clean saves it through saveGeneratedDraft with the session brandId and returns saved`.
    - `submit with one output that has lint errors returns repair with buildRepairMessage(errors) and saves nothing`.
    - `submit with two outputs saves the repaired output, or the first when the repair does not parse` (same rule as `writeTarget`).
    - `submit with the wrong shape or the wrong platform returns { ok: false, message: "The writer returned the wrong shape." } and saves nothing`.
    - `submit with an output over LOCAL_OUTPUT_MAX_CHARS is refused before parsing`.
    - `submit for a target the idea did not request is refused`.
    - `local drafts never generate an image` (`generateImages: false`, and `generateImage` is not called).
    - `submit normalizes suggestedTime like the cloud writer`.
    - Revision: `prepareLocalRevision marks the revision and returns buildRevisionMessage`; `submitLocalRevision completes through completeRevision at the expected revision`; `abandonLocalRevision clears the request`.
- [ ] **Step 2: Run `pnpm vitest run lib/local-writer lib/drafts`.** Expected: FAIL for the new tests. The existing drafts tests still PASS.
- [ ] **Step 3: Implement.**
  - **Submit.**
    1. Rebuild the one-target plan on the server.
    2. Run `writeTarget(replayConversation(outputs), briefFor(plan, entry), mode)`.
    3. If the replay is exhausted with one output, return `{ kind: "repair", message: replay.asked[1] }`.
    4. Otherwise run `runDrafting` / `runRevision` with a fresh replay as `openWriter`, then map its result.
  - **Prepare.** Skip targets that already have a draft or piece, as `runDrafting` does.
- [ ] **Step 4: Run the tests again, then `pnpm typecheck`.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(local-writer): prepare and submit actions that reuse the cloud checks`.

### Task 6: Local writer, browser client

**Files:**
- Create:
  - `lib/local-writer/models.ts`
  - `lib/local-writer/ollama.ts`
  - `lib/local-writer/setup.ts`
  - `lib/local-writer/prefs.ts`
  - `lib/local-writer/run.ts`
- Test: one `*.test.ts` beside each

**Interfaces:**
- Consumes: Task 5 types (`LocalWriterJob`, `LocalSubmitResult`). Import them as types only; the browser files must not import server modules.
- Produces:
  - `LOCAL_MODELS: readonly { tag: string; label: string; use: string; download: string; ramGb: number; diskGb: number; isDefault: boolean }[]`
  - `OLLAMA_ORIGIN = "http://localhost:11434"`, `LOCAL_CALL_TIMEOUT_MS = 180_000`
  - `type LocalWriterStatus = { state: "unreachable" } | { state: "no_model"; version: string } | { state: "ready"; version: string; model: string }`
  - `checkLocalWriter(model: string, fetchImpl?: typeof fetch): Promise<LocalWriterStatus>`
  - `statusLine(status: LocalWriterStatus): string`
  - `pullModel(model: string, onProgress: (p: { status: string; completed: number; total: number }) => void, options?: { signal?: AbortSignal; fetchImpl?: typeof fetch }): Promise<void>`
  - `type LocalMessage = { role: "system" | "user" | "assistant"; content: string }`
  - `chatLocal(input: { model: string; messages: readonly LocalMessage[]; format: Record<string, unknown>; signal?: AbortSignal }, fetchImpl?: typeof fetch): Promise<{ ok: true; data: unknown; raw: string } | { ok: false; message: string }>`
  - `type ClientOs = "windows" | "mac" | "linux" | "other"`
  - `detectOs(userAgent: string): ClientOs`
  - `originCommand(os: ClientOs, origin: string): { command: string; after: string } | null`
  - `localNetworkPermission(): Promise<"granted" | "prompt" | "denied" | "unknown">`
  - `recommendModel(deviceMemory: number | undefined): { tag: string; note: string | null }`
  - `LOCAL_WRITER_STORAGE_KEY = "harpy:local-writer"`
  - `type LocalWriterPrefs = { model: string; useLocal: boolean | null; ready: boolean }`
  - `readPrefs(storage: Pick<Storage, "getItem">): LocalWriterPrefs`
  - `writePrefs(storage: Pick<Storage, "setItem">, prefs: LocalWriterPrefs): void`
  - `defaultWriter(input: { isOwner: boolean; prefs: LocalWriterPrefs }): "cloud" | "local"`
  - `type LocalJobState = { phase: "waiting" | "writing" | "checking" | "repairing" | "saved" } | { phase: "failed"; message: string }`
  - `runLocalJobs(input: { system: string; jobs: readonly LocalWriterJob[]; model: string; ask: typeof chatLocal; submit: (job: LocalWriterJob, outputs: readonly unknown[]) => Promise<LocalSubmitResult>; onUpdate: (targetKey: string, state: LocalJobState) => void }): Promise<void>`

- [ ] **Step 1: Write the failing tests** (all `fetch` is faked).
  - `checkLocalWriter`:
    - a rejected `/api/version` is `unreachable`;
    - a version with no matching `/api/tags` name is `no_model`;
    - an exact `name` match is `ready`;
    - `statusLine` gives the three exact lines.
  - `pullModel`:
    - parses an NDJSON stream split across chunks;
    - reports `completed` and `total`;
    - resolves on `status: "success"`;
    - rejects on an `error` line.
  - `chatLocal`:
    - posts `{ model, messages, format, stream: false }` to `/api/chat`;
    - parses `message.content` as JSON;
    - returns the failure copy on a network error, on a timeout (fake timers at 180 s) and on non-JSON content.
  - `originCommand`. The exact strings:
    - windows: `setx OLLAMA_ORIGINS "https://eve-harpy.vercel.app"`;
    - mac: `launchctl setenv OLLAMA_ORIGINS "https://eve-harpy.vercel.app"`;
    - linux: `sudo mkdir -p /etc/systemd/system/ollama.service.d && printf '[Service]\nEnvironment="OLLAMA_ORIGINS=https://eve-harpy.vercel.app"\n' | sudo tee /etc/systemd/system/ollama.service.d/harpy.conf && sudo systemctl daemon-reload && sudo systemctl restart ollama`;
    - other: `null`.

    The `after` text:
    - Windows: "Then quit Ollama from the system tray and open it again."
    - macOS: "Then quit Ollama and open it again. Run this again after you restart your Mac."
    - Linux: "This restarts Ollama with the new setting."

    `detectOs` covers Windows, macOS, Linux and Android/iOS (which are `other`).
  - `recommendModel`:
    - `8` and `undefined` give the default with no note;
    - `4` gives the default with `Your browser reports less than 8 GB of memory. The default model may not run on this computer.`
  - `defaultWriter`:
    - an explicit `useLocal` wins;
    - otherwise the owner gets `cloud`;
    - a non-owner gets `local` only when `ready`.
  - `runLocalJobs`:
    - jobs run one at a time;
    - a clean submit is `saved`;
    - a `repair` result sends `[system, user, assistant(raw), user(repair)]` and submits both outputs;
    - an Ollama failure marks only that job `failed` with the failure copy and calls no submit;
    - a server refusal marks it `failed` with the server's message;
    - later jobs still run.
- [ ] **Step 2: Run `pnpm vitest run lib/local-writer`.** Expected: FAIL.
- [ ] **Step 3: Implement.**
  - `localNetworkPermission` queries `"loopback-network"`, then `"local-network-access"`, and treats a thrown `TypeError` as unsupported.
  - The model status matches `/api/tags` `models[].name` exactly.
- [ ] **Step 4: Run the tests again, then `pnpm typecheck`.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(local-writer): Ollama client, setup commands and job runner`.

### Task 7: Settings "Local writer" card

**Files:**
- Create: `app/(app)/settings/_components/local-writer-card.tsx`
- Modify: `app/(app)/settings/_components/settings-view.tsx` (add `<Section title="Local writer">` after Time zone)
- Test: none new. The logic is in Task 6.

**Interfaces:**
- Consumes: everything from Task 6.

- [ ] **Step 1: Build the card** with `Card`, `Button`, `Badge` and `toast`, following `settings-view.tsx`. It shows:
  - **Status line.** It checks on mount and after each step, and saves `ready` into prefs.
  - **"What your computer needs".**
    - Windows 10 or 11, macOS 12 or later, or Linux.
    - 8 GB of RAM for the default model, or 16 GB for the better one.
    - 8 GB of free disk for the default model, or 10 GB for the better one.
    - Chrome or Edge 142 or later, or Firefox. Not Safari.
    - A graphics card isn't needed, but drafts are faster with one.
  - **Step 1. Install Ollama**, a link to `https://ollama.com/download`.
  - **Step 2. Let harpy reach it.** Show `originCommand(detectOs(navigator.userAgent), window.location.origin)` with a copy button and its `after` text. For `other`, say the local writer needs a Windows, Mac or Linux computer.
  - **Step 3. Allow the local connection.**
    - Before the button: "Your browser asks before a site talks to programs on your computer. harpy only talks to Ollama."
    - The button runs the status check from the click.
    - When the permission is `denied`: "Open this site's settings from the icon next to the address bar and allow local network access, then press Check again."
  - **Step 4. Download the model.**
    - A choice between the two `LOCAL_MODELS`, with the default preselected and the `recommendModel` note.
    - A Download button with a progress bar (`completed / total`) and a Cancel button (abort).
    - Speed note: "On a laptop without a graphics card, a post takes about 10 seconds and a 300-word script about 45. The better model takes about twice as long."
  - **Step 5. Test.** "Write a test post" runs `chatLocal` with a fixed short prompt and a schema `{ type: "object", properties: { post: { type: "string" } }, required: ["post"] }`, then shows the post and the seconds it took.
  - **The switch.** "Use the local writer for Studio drafts", which saves `useLocal`.
- [ ] **Step 2: Run `pnpm typecheck && pnpm build`.** Expected: PASS. The Settings page stays static (`○` or partial prerender, as before).
- [ ] **Step 3: Commit** `feat(local-writer): Local writer setup card in Settings`.

### Task 8: Studio drafts and revisions on the local writer

**Files:**
- Create: `app/(app)/_components/studio/use-local-writer.ts`, a hook that reads prefs and status, and holds per-idea and per-draft job states
- Modify:
  - `idea-composer.tsx`: a writer switch, `ToggleGroup type="single"` with "harpy cloud" and "This computer"; the link note; local submit
  - `idea-item.tsx`: local progress per target, and Retry of failed local targets
  - `draft-editor.tsx`: local revision
  - `app/api/studio/route.ts` and the snapshot type: add `isOwner: boolean`
- Test: `lib/studio/snapshot.test.ts` (the `isOwner` field)

**Interfaces:**
- Consumes: Tasks 5 and 6.

- [ ] **Step 1: Write the failing test.** `loadStudioSnapshot` (or the route's builder) returns `isOwner: true` only when `isOwnerEmail(viewer.email)` is true.
- [ ] **Step 2: Run `pnpm vitest run lib/studio`.** Expected: FAIL. Implement it, then run again and expect PASS.
- [ ] **Step 3: Wire the UI.**
  - **The switch** defaults through `defaultWriter`, and its choice saves `useLocal`.
  - **"This computer" when not `ready`:** the button reads "Set up the local writer" and links to `/settings#local-writer`.
  - **Local submit:**
    1. `createIdeaAction`
    2. `prepareLocalDraftAction`
    3. `runLocalJobs`, with `submitLocalDraftAction` as `submit`, so the hook's state drives the idea's per-target lines: "Writing X post on this computer", "Checking", "Saved", or the failure with a Retry button.
  - **Retry** reruns `prepareLocalDraftAction` (which skips saved targets) and `runLocalJobs`.
  - **The stalled "Try again"** uses the current writer: local runs the same retry, cloud keeps `retryIdeaAction` + `startHarpyRun`.
  - **Revisions on "This computer":**
    1. `prepareLocalRevisionAction`
    2. `runLocalJobs` with one job, with `submitLocalRevisionAction` as `submit`
    3. If Ollama fails, `abandonLocalRevisionAction`, then show the failure copy.
  - **Cloud paths** stay as they are, behind the Task 2 check.
- [ ] **Step 4: Run `pnpm test && pnpm typecheck && pnpm build && pnpm eve:build`.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(local-writer): draft and revise in Studio on this computer`.

### Task 9: Docs and final check

**Files:**
- Create: `docs/local-writer.md`
- Modify:
  - `docs/setup-and-deploy.md`: a "Local writer and daily caps" stage section and owner checklist
  - `docs/how-the-chatbot-works.md`: one paragraph
  - `README.md`: docs index line

- [ ] **Step 1: Write `docs/local-writer.md`.** Cover:
  - the same requirements and steps as the card, with the exact commands;
  - troubleshooting:
    - the origin setting. On Windows, `setx` replaces an existing `OLLAMA_ORIGINS`, so add origins separated by commas. macOS forgets the setting after a restart.
    - the browser permission;
    - slow drafts;
    - disk space;
    - Safari not supported;
  - that links aren't read locally.
- [ ] **Step 2: Write the setup-and-deploy section.**
  - No env vars and no migration.
  - The caps and their copy.
  - Checklist:
    - set up the local writer on a Windows laptop;
    - draft an X thread and a LinkedIn post locally;
    - check that a non-owner hits the 20-turn cap and sees the message;
    - check that the owner is never capped;
    - check that a non-owner's 4th image is refused.
- [ ] **Step 3: Write the paragraph in how-the-chatbot-works.** The local writer runs in the browser and the server checks and saves. Daily caps and where each is counted. The owner exemption.
- [ ] **Step 4: Run `pnpm test && pnpm typecheck && pnpm build && pnpm eve:build`.** Expected: all PASS. Grep the changed docs for em dashes, en dashes and curly quotes, and expect none.
- [ ] **Step 5: Commit** `docs: local writer guide and daily caps`.
