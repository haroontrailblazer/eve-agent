import { PgDialect } from "drizzle-orm/pg-core";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { DraftRecord } from "@/lib/drafts/records";
import type { JobRecord } from "@/lib/jobs/types";
import { ProviderError } from "@/lib/social/http";
import type { CheckPartResult, SocialProvider } from "@/lib/social/provider";
import type { PublicationStatus, PublishedPart, SocialAccountRecord } from "@/lib/social/types";

const mocks = vi.hoisted(() => ({
  execute: vi.fn(),
  getDraft: vi.fn(),
  getSocialAccount: vi.fn(),
  markAccountNeedsReauth: vi.fn(),
  getAccessToken: vi.fn(),
  enqueueJob: vi.fn(),
  loadMediaAssets: vi.fn(),
  openPublication: vi.fn(),
  beginAttempt: vi.fn(),
  setPendingRef: vi.fn(),
  recordPart: vi.fn(),
  finishPublication: vi.fn(),
  countSentSince: vi.fn(),
}));

vi.mock("@/lib/db/client", () => ({ db: { execute: mocks.execute } }));
vi.mock("@/lib/drafts/store", () => ({ getDraft: mocks.getDraft }));
vi.mock("@/lib/social/accounts", () => ({
  getSocialAccount: mocks.getSocialAccount,
  markAccountNeedsReauth: mocks.markAccountNeedsReauth,
}));
vi.mock("@/lib/social/tokens", () => ({ getAccessToken: mocks.getAccessToken }));
vi.mock("@/lib/social/config", () => ({
  getSocialAppConfig: () => ({ clientId: "client", clientSecret: "secret" }),
}));
vi.mock("@/lib/jobs/store", () => ({ enqueueJob: mocks.enqueueJob }));
vi.mock("@/lib/publish/media", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/publish/media")>()),
  loadMediaAssets: mocks.loadMediaAssets,
}));
vi.mock("@/lib/publish/publications", () => ({
  openPublication: mocks.openPublication,
  beginAttempt: mocks.beginAttempt,
  setPendingRef: mocks.setPendingRef,
  recordPart: mocks.recordPart,
  finishPublication: mocks.finishPublication,
  countSentSince: mocks.countSentSince,
}));

const { runPublishJob, PART_TIME_BUDGET_MS } = await import("@/lib/publish/run");

const NOW = new Date("2026-12-11T10:00:00.000Z");
const STARTED = new Date("2026-12-11T09:58:00.000Z");
const at = (ms: number) => new Date(NOW.getTime() + ms);

const COPY = {
  notConnected: "X isn't connected. Connect it on the Channels page, then tap Retry.",
  reconnect: "harpy lost access to X. Sign in again on the Channels page, then tap Retry.",
  dailyLimit: "harpy posts at most 25 times a day. Tap Retry tomorrow.",
  unknownLinkedIn: "LinkedIn didn't confirm the post. Check your profile before you tap Retry.",
  unknownX: "X didn't confirm the post. Check your profile before you tap Retry.",
};

const ACCOUNT: SocialAccountRecord = {
  id: "a1",
  brandId: "b1",
  platform: "x",
  externalUserId: "u1",
  handle: "@me",
  status: "active",
  scopes: "",
  accessExpiresAt: new Date("2026-12-11T12:00:00.000Z"),
  refreshExpiresAt: null,
  tokensUpdatedAt: STARTED,
  lastError: null,
  connectedByUserId: "user1",
};

// The fake store: drafts and publications in memory, written through the same
// conditional statements the runner sends.

type FakeDraft = { -readonly [K in keyof DraftRecord]: DraftRecord[K] } & {
  error: string | null;
  externalPostId: string | null;
};
type FakePublication = {
  id: string;
  status: PublicationStatus;
  parts: PublishedPart[];
  pendingRef: string | null;
  attempts: number;
  startedAt: Date;
  lastError: string | null;
};
type Query = { sql: string; params: unknown[] };

const store = {
  drafts: new Map<string, FakeDraft>(),
  publications: new Map<string, FakePublication>(),
  sentToday: 0,
  accountStatus: "active" as string,
  queries: [] as Query[],
};

function render(query: unknown): Query {
  return new PgDialect().sqlToQuery(query as Parameters<PgDialect["sqlToQuery"]>[0]);
}

function addDraft(overrides: Partial<FakeDraft> = {}): FakeDraft {
  const draft: FakeDraft = {
    id: "d1",
    ideaId: "i1",
    brandId: "b1",
    platform: "x",
    status: "scheduled",
    revision: 3,
    hook: "",
    text: "one",
    posts: ["one"],
    mediaIds: [],
    imagePrompt: null,
    scheduledAt: at(-60_000).toISOString(),
    approvedAt: null,
    approvedVia: null,
    notes: "",
    revisionRequestedAt: null,
    externalUrl: null,
    publishedAt: null,
    createdAt: STARTED.toISOString(),
    updatedAt: STARTED.toISOString(),
    error: null,
    externalPostId: null,
    ...overrides,
  };
  store.drafts.set(draft.id, draft);
  return draft;
}

function addPublication(draftId: string, revision: number, overrides: Partial<FakePublication> = {}): FakePublication {
  const publication: FakePublication = {
    id: `p-${draftId}`,
    status: "sending",
    parts: [],
    pendingRef: null,
    attempts: 0,
    startedAt: STARTED,
    lastError: null,
    ...overrides,
  };
  store.publications.set(`${draftId}:${revision}`, publication);
  return publication;
}

function publication(draftId = "d1", revision = 3): FakePublication {
  const found = store.publications.get(`${draftId}:${revision}`);
  if (!found) throw new Error("no publication");
  return found;
}

function draftOf(id = "d1"): FakeDraft {
  const found = store.drafts.get(id);
  if (!found) throw new Error("no draft");
  return found;
}

function publicationById(id: string): FakePublication {
  const found = [...store.publications.values()].find((p) => p.id === id);
  if (!found) throw new Error("no publication");
  return found;
}

// Applies a draft update only when the draft's status is one its where clause
// allows, so the tests exercise the real status guards.
async function fakeExecute(query: unknown) {
  const q = render(query);
  store.queries.push(q);
  const draft = [...store.drafts.values()].find((d) => q.params.includes(d.id));
  if (!draft || !q.params.includes(draft.revision)) return { rows: [] };
  const allowed = [...q.sql.slice(q.sql.lastIndexOf("where")).matchAll(/'(\w+)'/g)].map((m) => m[1]);
  if (!allowed.includes(draft.status)) return { rows: [] };
  const target = /set "status" = '(\w+)'/.exec(q.sql)?.[1];
  // The claim's due guard, with the database clock at NOW.
  const due = `("scheduled_at" is null or "scheduled_at" <= now() + interval '30 seconds')`;
  if (q.sql.includes(due) && draft.scheduledAt && Date.parse(draft.scheduledAt) > NOW.getTime() + 30_000) {
    return { rows: [] };
  }
  switch (target) {
    case "publishing":
    case "scheduled":
      draft.status = target;
      return { rows: [{ id: draft.id }] };
    case "published":
      draft.status = "published";
      draft.externalPostId = String(q.params[0]);
      draft.externalUrl = q.params[1] === null ? null : String(q.params[1]);
      draft.error = null;
      return { rows: [{ id: draft.id }] };
    case "failed":
      draft.status = "failed";
      draft.error = String(q.params[0]);
      return { rows: [{ id: draft.id }] };
    default:
      throw new Error(`unexpected query: ${q.sql}`);
  }
}

function installStore() {
  mocks.execute.mockImplementation(fakeExecute);
  mocks.getDraft.mockImplementation(async (brandId: string, draftId: string) => {
    const draft = store.drafts.get(draftId);
    return draft && draft.brandId === brandId ? { ...draft } : null;
  });
  mocks.openPublication.mockImplementation(async (input: { draftId: string; revision: number }) => {
    const key = `${input.draftId}:${input.revision}`;
    const found = store.publications.get(key) ?? addPublication(input.draftId, input.revision);
    return {
      id: found.id,
      status: found.status,
      parts: found.parts.map((part) => ({ ...part })),
      pendingRef: found.pendingRef,
      attempts: found.attempts,
      startedAt: found.startedAt,
    };
  });
  mocks.beginAttempt.mockImplementation(async (id: string) => {
    const found = publicationById(id);
    if (found.status === "sent") throw new Error("already sent");
    found.status = "sending";
    found.attempts += 1;
    return found.attempts;
  });
  mocks.setPendingRef.mockImplementation(async (id: string, ref: string | null) => {
    publicationById(id).pendingRef = ref;
  });
  mocks.recordPart.mockImplementation(async (id: string, part: PublishedPart) => {
    const found = publicationById(id);
    if (found.parts.some((p) => p.index === part.index)) return;
    found.parts.push(part);
    found.pendingRef = null;
    found.attempts = 0;
  });
  mocks.finishPublication.mockImplementation(
    async (id: string, status: PublicationStatus, error: string | null, options?: { resetAttempts?: boolean }) => {
      const found = publicationById(id);
      if (found.status === "sent") return;
      found.status = status;
      found.lastError = error;
      if (options?.resetAttempts) found.attempts = 0;
    },
  );
  mocks.countSentSince.mockImplementation(async () => store.sentToday);
  mocks.getSocialAccount.mockImplementation(async () => ({ ...ACCOUNT, status: store.accountStatus }));
  mocks.markAccountNeedsReauth.mockImplementation(async () => {
    if (store.accountStatus !== "active") return false;
    store.accountStatus = "needs_reauth";
    return true;
  });
  mocks.getAccessToken.mockResolvedValue("token-1");
  mocks.loadMediaAssets.mockResolvedValue([]);
  mocks.enqueueJob.mockImplementation(async (input: { dedupeKey: string; runAt: Date }) => ({
    id: `job-${input.dedupeKey}`,
    nextRunAt: input.runAt,
  }));
}

type Step = { postId: string; url: string | null } | Error | undefined;

function fakeProvider(platform: "x" | "threads" | "linkedin" = "x", steps: Step[] = []) {
  let calls = 0;
  const provider = {
    platform,
    usesPkce: false,
    scopes: [] as string[],
    authorizeUrl: () => "",
    exchangeCode: vi.fn(),
    fetchProfile: vi.fn(),
    publishPart: vi.fn(async (input: { text: string }) => {
      const step = steps[calls];
      calls += 1;
      if (step instanceof Error) throw step;
      return step ?? { postId: `id-${input.text}`, url: `https://x.com/me/status/id-${input.text}` };
    }),
    checkPart: vi.fn(async (): Promise<CheckPartResult> => ({ kind: "not_found" })),
  };
  return provider;
}

type FakeProvider = ReturnType<typeof fakeProvider>;

function deps(provider: FakeProvider, elapsed: () => number = () => 0) {
  return { provider: provider as unknown as SocialProvider, now: () => NOW, elapsed };
}

function job(draftId = "d1", revision = 3): JobRecord<"publish_post"> {
  return {
    id: `job-${draftId}`,
    brandId: "b1",
    kind: "publish_post",
    payload: { draftId, revision },
    nextRunAt: NOW,
    status: "running",
    attempts: 1,
    leaseToken: "lease",
    lastError: null,
    dedupeKey: `publish:${draftId}`,
  };
}

function enqueued(kind: string) {
  return mocks.enqueueJob.mock.calls.map((call) => call[0]).filter((input) => input.kind === kind);
}

function claims() {
  return store.queries.filter((q) => q.sql.includes(`set "status" = 'publishing'`));
}

const retryable = (detail = "Too Many Requests", retryAfterMs: number | null = null) =>
  new ProviderError({ kind: "retryable", status: 429, detail, retryAfterMs });
const ambiguous = () => new ProviderError({ kind: "ambiguous", status: 503, detail: "Service Unavailable" });

beforeEach(() => {
  vi.resetAllMocks();
  store.drafts.clear();
  store.publications.clear();
  store.sentToday = 0;
  store.accountStatus = "active";
  store.queries = [];
  installStore();
});

describe("runPublishJob: loading the draft", () => {
  it("returns done with no claim and no provider call when the revision moved or the draft was skipped (Review Focus 2)", async () => {
    const provider = fakeProvider();
    addDraft({ revision: 4 });
    expect(await runPublishJob(job("d1", 3), NOW, deps(provider))).toEqual({ kind: "done" });

    addDraft({ status: "skipped" });
    expect(await runPublishJob(job("d1", 3), NOW, deps(provider))).toEqual({ kind: "done" });

    store.drafts.clear();
    expect(await runPublishJob(job("d1", 3), NOW, deps(provider))).toEqual({ kind: "done" });

    expect(mocks.execute).not.toHaveBeenCalled();
    expect(mocks.openPublication).not.toHaveBeenCalled();
    expect(provider.publishPart).not.toHaveBeenCalled();
    expect(mocks.enqueueJob).not.toHaveBeenCalled();
  });

  it("reschedules at scheduled_at when that is more than 30 seconds away", async () => {
    const later = at(2 * 3_600_000);
    addDraft({ scheduledAt: later.toISOString() });
    const provider = fakeProvider();
    expect(await runPublishJob(job(), NOW, deps(provider))).toEqual({ kind: "reschedule", at: later });
    expect(mocks.execute).not.toHaveBeenCalled();

    addDraft({ scheduledAt: at(20_000).toISOString() });
    expect(await runPublishJob(job(), NOW, deps(provider))).toEqual({ kind: "done" });
    expect(draftOf().status).toBe("published");
  });

  it("waits two minutes without claiming while a revision is in progress (R4)", async () => {
    addDraft({ revisionRequestedAt: at(-10 * 60_000).toISOString() });
    const provider = fakeProvider();
    expect(await runPublishJob(job(), NOW, deps(provider))).toEqual({ kind: "reschedule", at: at(120_000) });
    expect(mocks.execute).not.toHaveBeenCalled();
    expect(provider.publishPart).not.toHaveBeenCalled();

    // A marker older than 30 minutes is stale: the revision failed without clearing it.
    addDraft({ revisionRequestedAt: at(-40 * 60_000).toISOString() });
    expect(await runPublishJob(job(), NOW, deps(provider))).toEqual({ kind: "done" });
    expect(draftOf().status).toBe("published");
  });
});

describe("runPublishJob: claim and checks", () => {
  it("fails the 26th post in 24 hours with the daily-limit copy and enqueues notify_failed", async () => {
    addDraft();
    store.sentToday = 25;
    const provider = fakeProvider();
    expect(await runPublishJob(job(), NOW, deps(provider))).toEqual({ kind: "done" });

    expect(mocks.countSentSince).toHaveBeenCalledWith("b1", at(-24 * 3_600_000));
    expect(draftOf()).toMatchObject({ status: "failed", error: COPY.dailyLimit });
    const failed = store.queries.find((q) => q.sql.includes(`set "status" = 'failed'`));
    expect(failed?.sql).toContain(`and "status" = 'publishing'`);
    expect(failed?.sql).not.toContain("'scheduled'");
    expect(enqueued("notify_failed")).toEqual([
      {
        brandId: "b1",
        kind: "notify_failed",
        payload: { draftId: "d1", revision: 3 },
        runAt: NOW,
        dedupeKey: `failed:d1:3:${NOW.getTime()}`,
      },
    ]);
    expect(claims()).toHaveLength(1);
    expect(provider.publishPart).not.toHaveBeenCalled();
  });

  it("posts the 25th post", async () => {
    addDraft();
    store.sentToday = 24;
    expect(await runPublishJob(job(), NOW, deps(fakeProvider()))).toEqual({ kind: "done" });
    expect(draftOf().status).toBe("published");
  });

  it("fails with notConnected when there is no account", async () => {
    addDraft();
    mocks.getSocialAccount.mockResolvedValue(null);
    const provider = fakeProvider();
    expect(await runPublishJob(job(), NOW, deps(provider))).toEqual({ kind: "done" });
    expect(draftOf()).toMatchObject({ status: "failed", error: COPY.notConnected });
    expect(enqueued("notify_failed")).toHaveLength(1);
    expect(provider.publishPart).not.toHaveBeenCalled();
  });

  it("fails with the reconnect copy, without a second notice, when the account already needs sign-in", async () => {
    addDraft();
    store.accountStatus = "needs_reauth";
    expect(await runPublishJob(job(), NOW, deps(fakeProvider()))).toEqual({ kind: "done" });
    expect(draftOf()).toMatchObject({ status: "failed", error: COPY.reconnect });
    expect(mocks.markAccountNeedsReauth).not.toHaveBeenCalled();
    expect(enqueued("notify_reconnect")).toHaveLength(0);
  });

  it("fails nothing when another run holds the draft, even at the daily limit with no account (R11)", async () => {
    const draft = addDraft();
    mocks.getDraft.mockResolvedValueOnce({ ...draft });
    draft.status = "publishing";
    store.sentToday = 25;
    mocks.getSocialAccount.mockResolvedValue(null);

    expect(await runPublishJob(job(), NOW, deps(fakeProvider()))).toEqual({ kind: "done" });

    expect(draftOf()).toMatchObject({ status: "publishing", error: null });
    expect(store.queries.filter((q) => q.sql.includes(`'failed'`))).toHaveLength(0);
    expect(mocks.enqueueJob).not.toHaveBeenCalled();
    expect(mocks.finishPublication).not.toHaveBeenCalled();
    expect(mocks.countSentSince).not.toHaveBeenCalled();
  });

  it("writes nothing more when the failing update finds the draft already moved (R11)", async () => {
    addDraft();
    const provider = fakeProvider();
    provider.publishPart.mockImplementationOnce(async () => {
      // Stuck recovery took the draft back meanwhile.
      draftOf().status = "scheduled";
      throw new ProviderError({ kind: "permanent", status: 403, detail: "Forbidden" });
    });

    expect(await runPublishJob(job(), NOW, deps(provider))).toEqual({ kind: "done" });

    expect(draftOf()).toMatchObject({ status: "scheduled", error: null });
    expect(mocks.finishPublication).not.toHaveBeenCalled();
    expect(enqueued("notify_failed")).toHaveLength(0);
  });

  it("marks a sent publication published even at the daily limit with no account (R12)", async () => {
    addDraft({ posts: ["one", "two"] });
    addPublication("d1", 3, {
      status: "sent",
      parts: [
        { index: 0, postId: "t0", url: "https://x.com/me/status/t0" },
        { index: 1, postId: "t1", url: "https://x.com/me/status/t1" },
      ],
    });
    store.sentToday = 25;
    mocks.getSocialAccount.mockResolvedValue(null);

    expect(await runPublishJob(job(), NOW, deps(fakeProvider()))).toEqual({ kind: "done" });
    expect(draftOf()).toMatchObject({ status: "published", externalPostId: "t0" });
    expect(enqueued("notify_failed")).toHaveLength(0);
  });

  it("finishes a half-posted thread with the brand at the daily limit (R12)", async () => {
    addDraft({ posts: ["one", "two"] });
    addPublication("d1", 3, { parts: [{ index: 0, postId: "t0", url: "https://x.com/me/status/t0" }] });
    store.sentToday = 25;
    const provider = fakeProvider();

    expect(await runPublishJob(job(), NOW, deps(provider))).toEqual({ kind: "done" });
    expect(provider.publishPart).toHaveBeenCalledTimes(1);
    expect(provider.publishPart.mock.calls[0]?.[0]).toMatchObject({ text: "two", replyToPostId: "t0" });
    expect(draftOf().status).toBe("published");
    expect(mocks.countSentSince).not.toHaveBeenCalled();
  });

  it("claims only a draft that is still due (M2)", async () => {
    addDraft();
    await runPublishJob(job(), NOW, deps(fakeProvider()));
    expect(claims()[0]?.sql).toContain(
      `and "status" = 'scheduled' and ("scheduled_at" is null or "scheduled_at" <= now() + interval '30 seconds')`,
    );
  });

  it("does not publish a draft rescheduled to later between load and claim, and carries the new time (M2)", async () => {
    const draft = addDraft();
    mocks.getDraft.mockResolvedValueOnce({ ...draft });
    draft.scheduledAt = at(2 * 3_600_000).toISOString();
    const provider = fakeProvider();
    expect(await runPublishJob(job(), NOW, deps(provider))).toEqual({ kind: "reschedule", at: at(2 * 3_600_000) });
    expect(claims()).toHaveLength(1);
    expect(draftOf().status).toBe("scheduled");
    expect(mocks.openPublication).not.toHaveBeenCalled();
    expect(provider.publishPart).not.toHaveBeenCalled();
  });

  it("returns done without opening a publication when another run claimed the draft", async () => {
    const draft = addDraft();
    mocks.getDraft.mockResolvedValueOnce({ ...draft });
    draft.status = "publishing";
    const provider = fakeProvider();
    expect(await runPublishJob(job(), NOW, deps(provider))).toEqual({ kind: "done" });
    expect(claims()).toHaveLength(1);
    expect(claims()[0]?.sql).toContain(`"status" = 'scheduled'`);
    expect(claims()[0]?.params).toEqual(["d1", "b1", 3]);
    expect(mocks.openPublication).not.toHaveBeenCalled();
    expect(provider.publishPart).not.toHaveBeenCalled();
  });
});

describe("runPublishJob: access", () => {
  it("enqueues notify_reconnect once for two drafts of the same account and fails both (Review Focus 4)", async () => {
    addDraft({ id: "d1" });
    addDraft({ id: "d2" });
    // Both runs loaded the account while it was still active.
    mocks.getSocialAccount.mockResolvedValue({ ...ACCOUNT });
    mocks.getAccessToken.mockRejectedValue(new ProviderError({ kind: "auth", status: 401, detail: "Unauthorized" }));
    const provider = fakeProvider();

    expect(await runPublishJob(job("d1"), NOW, deps(provider))).toEqual({ kind: "done" });
    expect(await runPublishJob(job("d2"), NOW, deps(provider))).toEqual({ kind: "done" });

    expect(mocks.markAccountNeedsReauth).toHaveBeenCalledTimes(2);
    expect(enqueued("notify_reconnect")).toEqual([
      {
        brandId: "b1",
        kind: "notify_reconnect",
        payload: { accountId: "a1", reason: "revoked" },
        runAt: NOW,
        dedupeKey: "reconnect:a1:revoked:2026-12-11T12:00:00.000Z",
      },
    ]);
    expect(draftOf("d1")).toMatchObject({ status: "failed", error: COPY.reconnect });
    expect(draftOf("d2")).toMatchObject({ status: "failed", error: COPY.reconnect });
    expect(enqueued("notify_failed")).toHaveLength(2);
    expect(provider.publishPart).not.toHaveBeenCalled();
  });

  it("treats an auth error from publishPart the same way", async () => {
    addDraft();
    const provider = fakeProvider("x", [new ProviderError({ kind: "auth", status: 401, detail: "Unauthorized" })]);
    expect(await runPublishJob(job(), NOW, deps(provider))).toEqual({ kind: "done" });
    expect(draftOf()).toMatchObject({ status: "failed", error: COPY.reconnect });
    expect(enqueued("notify_reconnect")).toHaveLength(1);
    expect(publication().status).toBe("failed");
  });

  it("fails with the image reason before sending anything", async () => {
    addDraft({ platform: "threads", mediaIds: ["m1"] });
    mocks.getSocialAccount.mockResolvedValue({ ...ACCOUNT, platform: "threads" });
    mocks.loadMediaAssets.mockResolvedValue([
      { blobUrl: "https://blob.example/m1.webp", mediaType: "image/webp", byteSize: 1000 },
    ]);
    const provider = fakeProvider("threads");
    expect(await runPublishJob(job(), NOW, deps(provider))).toEqual({ kind: "done" });
    expect(mocks.loadMediaAssets).toHaveBeenCalledWith("b1", ["m1"]);
    expect(draftOf()).toMatchObject({
      status: "failed",
      error: "The image can't be posted: Threads only takes JPEG or PNG images.",
    });
    expect(provider.publishPart).not.toHaveBeenCalled();
  });
});

describe("runPublishJob: posting", () => {
  it("posts a two-part X thread with media on part 0 and a reply on part 1, then notifies", async () => {
    addDraft({ text: "one\n\ntwo", posts: ["one", "two"], mediaIds: ["m1"] });
    const image = { blobUrl: "https://blob.example/m1.png", mediaType: "image/png", byteSize: 1000 };
    mocks.loadMediaAssets.mockResolvedValue([image]);
    const provider = fakeProvider();

    expect(await runPublishJob(job(), NOW, deps(provider))).toEqual({ kind: "done" });

    expect(provider.publishPart).toHaveBeenCalledTimes(2);
    expect(provider.publishPart.mock.calls[0]?.[0]).toMatchObject({
      accessToken: "token-1",
      account: { id: "a1" },
      text: "one",
      images: [{ url: image.blobUrl, mediaType: image.mediaType, byteSize: image.byteSize }],
      replyToPostId: null,
    });
    expect(provider.publishPart.mock.calls[1]?.[0]).toMatchObject({ text: "two", images: [], replyToPostId: "id-one" });

    expect(draftOf()).toMatchObject({
      status: "published",
      externalPostId: "id-one",
      externalUrl: "https://x.com/me/status/id-one",
    });
    const published = store.queries.find((q) => q.sql.includes(`'published'`));
    expect(published?.sql).toContain('"publish_notified_at" = null');
    expect(published?.sql).toContain(`"status" = 'publishing'`);
    expect(publication()).toMatchObject({ status: "sent", parts: [{ index: 0 }, { index: 1 }] });

    const runAt = at(60_000);
    expect(enqueued("notify_published")).toEqual([
      {
        brandId: "b1",
        kind: "notify_published",
        payload: {},
        runAt,
        dedupeKey: `published:b1:${Math.floor(runAt.getTime() / 120_000)}`,
      },
    ]);
  });

  it("queues the next window's notice when this window's notice is already running", async () => {
    addDraft();
    mocks.enqueueJob.mockResolvedValueOnce(null);
    expect(await runPublishJob(job(), NOW, deps(fakeProvider()))).toEqual({ kind: "done" });
    const next = at(180_000);
    expect(enqueued("notify_published")).toEqual([
      expect.objectContaining({ runAt: at(60_000) }),
      expect.objectContaining({ runAt: next, dedupeKey: `published:b1:${Math.floor(next.getTime() / 120_000)}` }),
    ]);
  });

  it("posts only the missing part of a thread, replying to the stored part 0 (Review Focus 3)", async () => {
    addDraft({ posts: ["one", "two"] });
    addPublication("d1", 3, { parts: [{ index: 0, postId: "t0", url: "https://x.com/me/status/t0" }] });
    const provider = fakeProvider();

    expect(await runPublishJob(job(), NOW, deps(provider))).toEqual({ kind: "done" });

    expect(provider.publishPart).toHaveBeenCalledTimes(1);
    expect(provider.publishPart.mock.calls[0]?.[0]).toMatchObject({ text: "two", replyToPostId: "t0", images: [] });
    expect(provider.checkPart).not.toHaveBeenCalled();
    expect(draftOf()).toMatchObject({ status: "published", externalUrl: "https://x.com/me/status/t0" });
  });

  it("marks the draft published from the stored parts when the publication was already sent", async () => {
    addDraft({ posts: ["one", "two"] });
    addPublication("d1", 3, {
      status: "sent",
      parts: [
        { index: 0, postId: "t0", url: "https://x.com/me/status/t0" },
        { index: 1, postId: "t1", url: "https://x.com/me/status/t1" },
      ],
    });
    const provider = fakeProvider();
    expect(await runPublishJob(job(), NOW, deps(provider))).toEqual({ kind: "done" });
    expect(provider.publishPart).not.toHaveBeenCalled();
    expect(mocks.getAccessToken).not.toHaveBeenCalled();
    expect(draftOf()).toMatchObject({ status: "published", externalPostId: "t0" });
    expect(enqueued("notify_published")).toHaveLength(1);
  });

  it("uses the whole text as one LinkedIn part", async () => {
    addDraft({ platform: "linkedin", text: "first\n\nsecond", posts: ["first", "second"] });
    mocks.getSocialAccount.mockResolvedValue({ ...ACCOUNT, platform: "linkedin" });
    const provider = fakeProvider("linkedin");
    expect(await runPublishJob(job(), NOW, deps(provider))).toEqual({ kind: "done" });
    expect(provider.publishPart).toHaveBeenCalledTimes(1);
    expect(provider.publishPart.mock.calls[0]?.[0]).toMatchObject({ text: "first\n\nsecond", replyToPostId: null });
  });

  it("passes setPendingRef to the provider as onPendingRef", async () => {
    addDraft({ platform: "threads" });
    mocks.getSocialAccount.mockResolvedValue({ ...ACCOUNT, platform: "threads" });
    const provider = fakeProvider("threads");
    provider.publishPart.mockImplementationOnce(async (input: { text: string }) => {
      await (input as unknown as { onPendingRef: (ref: string) => Promise<void> }).onPendingRef("c1");
      expect(publication().pendingRef).toBe("c1");
      return { postId: "m1", url: null };
    });
    expect(await runPublishJob(job(), NOW, deps(provider))).toEqual({ kind: "done" });
    expect(mocks.setPendingRef).toHaveBeenCalledWith("p-d1", "c1");
    expect(publication().pendingRef).toBeNull();
  });

  it("stops after the time budget with the posted parts kept, and resumes on the next run", async () => {
    addDraft({ posts: ["one", "two", "three"] });
    const provider = fakeProvider();
    const elapsed = () => (provider.publishPart.mock.calls.length >= 2 ? PART_TIME_BUDGET_MS + 1 : 0);

    const outcome = await runPublishJob(job(), NOW, deps(provider, elapsed));
    expect(outcome).toMatchObject({ kind: "retry", at: at(5_000) });
    expect(publication().parts.map((part) => part.index)).toEqual([0, 1]);
    expect(draftOf().status).toBe("scheduled");

    expect(await runPublishJob(job(), NOW, deps(provider))).toEqual({ kind: "done" });
    expect(provider.publishPart).toHaveBeenCalledTimes(3);
    expect(provider.publishPart.mock.calls[2]?.[0]).toMatchObject({ text: "three", replyToPostId: "id-two" });
    expect(provider.checkPart).not.toHaveBeenCalled();
    expect(draftOf().status).toBe("published");
  });
});

describe("runPublishJob: provider errors", () => {
  it("retries a retryable error at +60 s with the draft back to scheduled, and fails on attempt 3", async () => {
    addDraft();
    const provider = fakeProvider("x", [retryable(), retryable(), retryable()]);

    expect(await runPublishJob(job(), NOW, deps(provider))).toMatchObject({ kind: "retry", at: at(60_000) });
    expect(draftOf().status).toBe("scheduled");
    expect(publication().attempts).toBe(1);

    expect(await runPublishJob(job(), NOW, deps(provider))).toMatchObject({ kind: "retry", at: at(300_000) });
    expect(provider.checkPart).not.toHaveBeenCalled();

    expect(await runPublishJob(job(), NOW, deps(provider))).toEqual({ kind: "done" });
    expect(draftOf()).toMatchObject({ status: "failed", error: "X said: Too Many Requests" });
    expect(enqueued("notify_failed")).toHaveLength(1);
    expect(provider.publishPart).toHaveBeenCalledTimes(3);
  });

  it("gives a fresh retry budget when the owner taps Retry after a failure", async () => {
    addDraft();
    const provider = fakeProvider("x", [retryable(), retryable(), retryable(), retryable()]);
    await runPublishJob(job(), NOW, deps(provider));
    await runPublishJob(job(), NOW, deps(provider));
    expect(await runPublishJob(job(), NOW, deps(provider))).toEqual({ kind: "done" });
    expect(draftOf().status).toBe("failed");
    expect(publication().attempts).toBe(0);

    draftOf().status = "scheduled";
    expect(await runPublishJob(job(), NOW, deps(provider))).toMatchObject({ kind: "retry", at: at(60_000) });
    expect(draftOf().status).toBe("scheduled");
  });

  it("checks a part left ambiguous by a failed draft before sending it again after Retry", async () => {
    addDraft();
    const provider = fakeProvider("x", [ambiguous()]);
    await runPublishJob(job(), NOW, deps(provider));
    mocks.getAccessToken.mockRejectedValueOnce(new ProviderError({ kind: "auth", status: 401, detail: "" }));
    expect(await runPublishJob(job(), NOW, deps(provider))).toEqual({ kind: "done" });
    expect(draftOf()).toMatchObject({ status: "failed", error: COPY.reconnect });
    expect(publication()).toMatchObject({ status: "ambiguous", attempts: 0 });

    // The owner signs in again and taps Retry.
    store.accountStatus = "active";
    draftOf().status = "scheduled";
    provider.checkPart.mockResolvedValue({ kind: "published", postId: "t9", url: null });
    expect(await runPublishJob(job(), NOW, deps(provider))).toEqual({ kind: "done" });
    expect(provider.publishPart).toHaveBeenCalledTimes(1);
    expect(draftOf()).toMatchObject({ status: "published", externalPostId: "t9" });
  });

  it("waits for Retry-After when it is longer than the backoff", async () => {
    addDraft();
    const provider = fakeProvider("x", [retryable("", 90_000)]);
    expect(await runPublishJob(job(), NOW, deps(provider))).toMatchObject({ kind: "retry", at: at(90_000) });
  });

  it("retries part 2 of a 4-part thread after parts 0 and 1 succeeded (R2)", async () => {
    addDraft({ posts: ["one", "two", "three", "four"] });
    const provider = fakeProvider("x", [undefined, undefined, retryable()]);
    expect(await runPublishJob(job(), NOW, deps(provider))).toMatchObject({ kind: "retry", at: at(60_000) });
    expect(draftOf().status).toBe("scheduled");
    expect(publication()).toMatchObject({ attempts: 1, parts: [{ index: 0 }, { index: 1 }] });
  });

  it("retries an ambiguous error at +120 s, then records the part checkPart finds without posting again", async () => {
    addDraft();
    const provider = fakeProvider("x", [ambiguous()]);

    expect(await runPublishJob(job(), NOW, deps(provider))).toMatchObject({ kind: "retry", at: at(120_000) });
    expect(publication().status).toBe("ambiguous");
    expect(draftOf().status).toBe("scheduled");

    provider.checkPart.mockResolvedValue({ kind: "published", postId: "t9", url: "https://x.com/me/status/t9" });
    expect(await runPublishJob(job(), NOW, deps(provider))).toEqual({ kind: "done" });

    expect(provider.publishPart).toHaveBeenCalledTimes(1);
    expect(provider.checkPart).toHaveBeenCalledWith(
      expect.objectContaining({ text: "one", partIndex: 0, pendingRef: null, since: STARTED, accessToken: "token-1" }),
    );
    expect(mocks.recordPart).toHaveBeenCalledWith("p-d1", { index: 0, postId: "t9", url: "https://x.com/me/status/t9" });
    expect(draftOf()).toMatchObject({ status: "published", externalPostId: "t9" });
  });

  it("sends again when checkPart finds nothing", async () => {
    addDraft();
    const provider = fakeProvider("x", [ambiguous()]);
    await runPublishJob(job(), NOW, deps(provider));
    expect(await runPublishJob(job(), NOW, deps(provider))).toEqual({ kind: "done" });
    expect(provider.checkPart).toHaveBeenCalledTimes(1);
    expect(provider.publishPart).toHaveBeenCalledTimes(2);
    expect(draftOf().status).toBe("published");
  });

  it("gives up with unknownOutcome after a third ambiguous X send, and checks first on Retry (R13)", async () => {
    addDraft();
    const provider = fakeProvider("x", [ambiguous(), ambiguous(), ambiguous()]);
    await runPublishJob(job(), NOW, deps(provider));
    await runPublishJob(job(), NOW, deps(provider));
    expect(await runPublishJob(job(), NOW, deps(provider))).toEqual({ kind: "done" });
    expect(provider.publishPart).toHaveBeenCalledTimes(3);
    expect(draftOf()).toMatchObject({ status: "failed", error: COPY.unknownX });
    expect(publication().status).toBe("ambiguous");

    draftOf().status = "scheduled";
    provider.checkPart.mockClear();
    expect(await runPublishJob(job(), NOW, deps(provider))).toEqual({ kind: "done" });
    expect(provider.checkPart).toHaveBeenCalledTimes(1);
    expect(provider.publishPart).toHaveBeenCalledTimes(4);
    const checked = provider.checkPart.mock.invocationCallOrder[0] ?? Infinity;
    expect(checked).toBeLessThan(provider.publishPart.mock.invocationCallOrder[3] ?? -1);
    expect(draftOf().status).toBe("published");
  });

  it("marks a third ambiguous LinkedIn send failed, so Retry sends without a check (R13)", async () => {
    addDraft({ platform: "linkedin", text: "hello", posts: ["hello"] });
    mocks.getSocialAccount.mockResolvedValue({ ...ACCOUNT, platform: "linkedin" });
    addPublication("d1", 3, { status: "failed", attempts: 2 });
    const provider = fakeProvider("linkedin", [ambiguous()]);
    expect(await runPublishJob(job(), NOW, deps(provider))).toEqual({ kind: "done" });
    expect(draftOf()).toMatchObject({ status: "failed", error: COPY.unknownLinkedIn });
    expect(publication().status).toBe("failed");
  });

  it("fails a LinkedIn post whose ambiguous send can't be checked with unknownOutcome", async () => {
    addDraft({ platform: "linkedin", text: "hello", posts: ["hello"] });
    mocks.getSocialAccount.mockResolvedValue({ ...ACCOUNT, platform: "linkedin" });
    const provider = fakeProvider("linkedin", [ambiguous()]);
    provider.checkPart.mockResolvedValue({ kind: "unknown" });

    expect(await runPublishJob(job(), NOW, deps(provider))).toMatchObject({ kind: "retry", at: at(120_000) });
    expect(await runPublishJob(job(), NOW, deps(provider))).toEqual({ kind: "done" });

    expect(provider.publishPart).toHaveBeenCalledTimes(1);
    expect(draftOf()).toMatchObject({ status: "failed", error: COPY.unknownLinkedIn });
    expect(enqueued("notify_failed")).toHaveLength(1);
    // The owner was told to check first, so Retry sends again without another check.
    expect(publication().status).toBe("failed");
  });

  it("resends a LinkedIn post after a retryable error without a check", async () => {
    addDraft({ platform: "linkedin", text: "hello", posts: ["hello"] });
    mocks.getSocialAccount.mockResolvedValue({ ...ACCOUNT, platform: "linkedin" });
    const provider = fakeProvider("linkedin", [retryable()]);
    provider.checkPart.mockResolvedValue({ kind: "unknown" });

    expect(await runPublishJob(job(), NOW, deps(provider))).toMatchObject({ kind: "retry" });
    expect(await runPublishJob(job(), NOW, deps(provider))).toEqual({ kind: "done" });
    expect(provider.checkPart).not.toHaveBeenCalled();
    expect(draftOf().status).toBe("published");
  });

  it("retries an unexpected error and checks before sending again", async () => {
    addDraft();
    const provider = fakeProvider("x", [new TypeError("boom")]);
    expect(await runPublishJob(job(), NOW, deps(provider))).toMatchObject({ kind: "retry", at: at(60_000) });
    expect(publication().status).toBe("sending");
    expect(await runPublishJob(job(), NOW, deps(provider))).toEqual({ kind: "done" });
    expect(provider.checkPart).toHaveBeenCalledTimes(1);
    expect(draftOf().status).toBe("published");
  });

  // I3: token and check retries back off with how late the draft is, so a
  // stuck draft wakes about 100 times a day instead of 1,440.
  it.each([
    ["30 s", 30_000, 60_000],
    ["5 min", 300_000, 300_000],
    ["2 h", 2 * 3_600_000, 900_000],
  ])("retries a retryable token error on a draft %s overdue after clamp(lateness, 60 s, 15 min)", async (_label, late, delay) => {
    addDraft({ scheduledAt: at(-late).toISOString() });
    mocks.getAccessToken.mockRejectedValue(retryable("Bad Gateway"));
    expect(await runPublishJob(job(), NOW, deps(fakeProvider()))).toMatchObject({ kind: "retry", at: at(delay) });
    expect(draftOf().status).toBe("scheduled");
  });

  it("retries a token error after 60 s when the draft has no time", async () => {
    addDraft({ scheduledAt: null });
    mocks.getAccessToken.mockRejectedValue(retryable("Bad Gateway"));
    expect(await runPublishJob(job(), NOW, deps(fakeProvider()))).toMatchObject({ kind: "retry", at: at(60_000) });
  });

  it("keeps a longer Retry-After on a token error", async () => {
    addDraft({ scheduledAt: at(-30_000).toISOString() });
    mocks.getAccessToken.mockRejectedValue(retryable("Too Many Requests", 120_000));
    expect(await runPublishJob(job(), NOW, deps(fakeProvider()))).toMatchObject({ kind: "retry", at: at(120_000) });
  });

  it("backs off a retryable check error on a draft 2 h overdue by 15 minutes", async () => {
    addDraft({ scheduledAt: at(-2 * 3_600_000).toISOString() });
    addPublication("d1", 3, { status: "ambiguous", attempts: 1 });
    const provider = fakeProvider();
    provider.checkPart.mockRejectedValue(retryable("Service Unavailable"));
    expect(await runPublishJob(job(), NOW, deps(provider))).toMatchObject({ kind: "retry", at: at(900_000) });
    expect(provider.publishPart).not.toHaveBeenCalled();
    expect(draftOf().status).toBe("scheduled");
  });

  it("fails a token error still retryable a day late with the reconnect copy, without touching the account (R14)", async () => {
    addDraft({ scheduledAt: at(-60_000).toISOString() });
    mocks.getAccessToken.mockRejectedValue(retryable("Bad Gateway"));
    expect(await runPublishJob(job(), NOW, deps(fakeProvider()))).toMatchObject({ kind: "retry", at: at(60_000) });
    expect(draftOf().status).toBe("scheduled");

    draftOf().scheduledAt = at(-25 * 3_600_000).toISOString();
    expect(await runPublishJob(job(), NOW, deps(fakeProvider()))).toEqual({ kind: "done" });
    expect(draftOf()).toMatchObject({ status: "failed", error: COPY.reconnect });
    expect(mocks.markAccountNeedsReauth).not.toHaveBeenCalled();
    expect(enqueued("notify_reconnect")).toHaveLength(0);
    expect(enqueued("notify_failed")).toHaveLength(1);
  });

  it("fails a check still retryable a day late with unknownOutcome (R14)", async () => {
    addDraft({ scheduledAt: at(-60_000).toISOString() });
    const provider = fakeProvider("x", [ambiguous()]);
    await runPublishJob(job(), NOW, deps(provider));
    provider.checkPart.mockRejectedValue(retryable("Service Unavailable"));
    expect(await runPublishJob(job(), NOW, deps(provider))).toMatchObject({ kind: "retry" });
    expect(draftOf().status).toBe("scheduled");

    draftOf().scheduledAt = at(-25 * 3_600_000).toISOString();
    expect(await runPublishJob(job(), NOW, deps(provider))).toEqual({ kind: "done" });
    expect(draftOf()).toMatchObject({ status: "failed", error: COPY.unknownX });
    expect(provider.publishPart).toHaveBeenCalledTimes(1);
    expect(publication().status).toBe("ambiguous");
  });

  it("rejects when recordPart fails after a post, leaving the part to be checked next run (R10)", async () => {
    addDraft();
    const provider = fakeProvider();
    mocks.recordPart.mockRejectedValueOnce(new Error("db blip"));

    await expect(runPublishJob(job(), NOW, deps(provider))).rejects.toThrow("db blip");
    expect(publication()).toMatchObject({ status: "sending", attempts: 1, parts: [] });
    expect(draftOf().status).toBe("publishing");

    // Stuck recovery puts the draft back; the next run checks before sending.
    draftOf().status = "scheduled";
    provider.checkPart.mockResolvedValue({ kind: "published", postId: "id-one", url: null });
    expect(await runPublishJob(job(), NOW, deps(provider))).toEqual({ kind: "done" });
    expect(provider.checkPart).toHaveBeenCalledTimes(1);
    expect(provider.publishPart).toHaveBeenCalledTimes(1);
    expect(draftOf()).toMatchObject({ status: "published", externalPostId: "id-one" });
  });

  it("fails a permanent error with the provider's detail", async () => {
    addDraft();
    const provider = fakeProvider("x", [new ProviderError({ kind: "permanent", status: 403, detail: "Duplicate content." })]);
    expect(await runPublishJob(job(), NOW, deps(provider))).toEqual({ kind: "done" });
    expect(draftOf()).toMatchObject({ status: "failed", error: "X said: Duplicate content." });
    expect(publication().status).toBe("failed");
  });

  it("uses the X credits message alone", async () => {
    addDraft();
    const credits = "Your X API credits ran out. Add credits in the X developer portal.";
    const provider = fakeProvider("x", [new ProviderError({ kind: "permanent", status: 402, detail: credits })]);
    expect(await runPublishJob(job(), NOW, deps(provider))).toEqual({ kind: "done" });
    expect(draftOf()).toMatchObject({ status: "failed", error: credits });
  });
});

describe("registration", () => {
  it("handles publish_post jobs", async () => {
    const { JOB_HANDLERS } = await import("@/lib/jobs/handlers");
    expect(JOB_HANDLERS.publish_post).toBeTypeOf("function");
  });
});
