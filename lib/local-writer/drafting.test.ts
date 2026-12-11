import { beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { briefFor, REVISION_STALE_MESSAGE, type DraftingPlan } from "@/lib/drafts/orchestrate";
import type { DraftRecord, IdeaRecord } from "@/lib/drafts/records";
import type { SaveGeneratedDraftInput } from "@/lib/drafts/store";
import { lintPost } from "@/lib/drafts/lint";
import {
  buildRepairMessage,
  buildRevisionMessage,
  buildWriterMessage,
  outputSchemaFor,
  type WriterBrief,
} from "@/lib/drafts/writer";
import { WRITER_INSTRUCTIONS } from "@/lib/drafts/writer-instructions";

const mocks = vi.hoisted(() => {
  class IdeaNotFoundError extends Error {}

  return {
    IdeaNotFoundError,
    clearIdeaRequested: vi.fn(),
    clearRevisionRequest: vi.fn(),
    completeRevision: vi.fn(),
    createIdea: vi.fn(),
    exemplarsFor: vi.fn(),
    generateBrandImage: vi.fn(),
    getDraft: vi.fn(),
    getIdea: vi.fn(),
    listDraftsForIdea: vi.fn(),
    listPiecesForIdea: vi.fn(),
    loadBriefContext: vi.fn(),
    requestRevision: vi.fn(),
    saveContentPiece: vi.fn(),
    saveGeneratedDraft: vi.fn(),
    setDraftMedia: vi.fn(),
    setPieceMedia: vi.fn(),
  };
});

// Nothing here may reach the shared production database.
vi.mock("@/lib/db/client", () => ({
  db: new Proxy(
    {},
    {
      get() {
        throw new Error("The database is not available in tests.");
      },
    },
  ),
}));
vi.mock("@/lib/mcp-context", () => ({ resolveBrandContext: vi.fn() }));
vi.mock("@/lib/rate-limit", () => ({ RateLimitError: class extends Error {}, enforceRateLimit: vi.fn() }));
vi.mock("@/lib/media/assets", () => ({ getMediaAsset: vi.fn() }));
vi.mock("@/lib/media/generate", () => ({ generateBrandImage: mocks.generateBrandImage }));
vi.mock("@/lib/drafts/brief-context", () => ({
  exemplarsFor: mocks.exemplarsFor,
  loadBriefContext: mocks.loadBriefContext,
}));
vi.mock("@/lib/drafts/store", () => ({
  clearIdeaRequested: mocks.clearIdeaRequested,
  createIdea: mocks.createIdea,
  getDraft: mocks.getDraft,
  getIdea: mocks.getIdea,
  IdeaNotFoundError: mocks.IdeaNotFoundError,
  listDraftsForIdea: mocks.listDraftsForIdea,
  listPiecesForIdea: mocks.listPiecesForIdea,
  saveContentPiece: mocks.saveContentPiece,
  saveGeneratedDraft: mocks.saveGeneratedDraft,
  setDraftMedia: mocks.setDraftMedia,
  setPieceMedia: mocks.setPieceMedia,
}));
vi.mock("@/lib/review", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/review")>()),
  clearRevisionRequest: mocks.clearRevisionRequest,
  completeRevision: mocks.completeRevision,
  requestRevision: mocks.requestRevision,
}));

const {
  abandonLocalRevision,
  LOCAL_OUTPUT_MAX_CHARS,
  prepareLocalDraft,
  prepareLocalRevision,
  submitLocalDraft,
  submitLocalRevision,
} = await import("@/lib/local-writer/drafting");

const NOW = "2026-12-11T10:00:00.000Z";
const WRONG_SHAPE = "The writer returned the wrong shape.";
const exemplars = [{ platform: "x" as const, text: "Shipped it." }];

const idea = (overrides: Partial<IdeaRecord> = {}): IdeaRecord => ({
  id: "idea-1",
  brandId: "brand-1",
  text: "Small teams ship faster",
  sourceKind: "text",
  sourceChannel: "studio",
  sourceRef: null,
  requested: { platforms: ["x", "linkedin"], pieces: ["carousel_outline"] },
  draftRequestedAt: "2026-12-11T09:59:00.000Z",
  createdAt: "2026-12-11T09:59:00.000Z",
  ...overrides,
});

const draft = (overrides: Partial<DraftRecord> = {}): DraftRecord => ({
  id: "draft-1",
  ideaId: "idea-1",
  brandId: "brand-1",
  platform: "x",
  status: "pending_review",
  revision: 4,
  hook: "h",
  text: "Old post",
  posts: ["Old post"],
  mediaIds: [],
  imagePrompt: "old prompt",
  scheduledAt: null,
  approvedAt: null,
  approvedVia: null,
  notes: "",
  revisionRequestedAt: "2026-12-11T09:59:00.000Z",
  externalUrl: null,
  publishedAt: null,
  error: null,
  createdAt: "2026-12-11T09:00:00.000Z",
  updatedAt: "2026-12-11T09:00:00.000Z",
  ...overrides,
});

const post = (platform: string, posts: string[], extra: Record<string, unknown> = {}) => ({
  platform,
  hook: "h",
  posts,
  imagePrompt: null,
  suggestedTime: null,
  notes: "",
  ...extra,
});

const carousel = (extra: Record<string, unknown> = {}) => ({
  title: "T",
  slides: [
    { heading: "a", body: "b" },
    { heading: "c", body: "d" },
    { heading: "e", body: "f" },
  ],
  coverImagePrompt: "a cover",
  caption: "c",
  notes: "",
  ...extra,
});

// A post with a link on X: a lint error, so the writer gets a repair turn.
const LINKED = "Read https://example.com/a";

const submitX = (outputs: readonly unknown[]) =>
  submitLocalDraft({ brandId: "brand-1", userId: "user-1", ideaId: "idea-1", targetKey: "x", outputs });

beforeEach(() => {
  for (const mock of Object.values(mocks)) {
    if (typeof mock === "function" && "mockReset" in mock) mock.mockReset();
  }
  mocks.loadBriefContext.mockResolvedValue({
    now: NOW,
    timezone: "UTC",
    voiceGuide: "Write plainly.",
    preferences: ["No hashtags"],
    examples: [],
  });
  mocks.exemplarsFor.mockReturnValue(exemplars);
  mocks.getIdea.mockImplementation(async (brandId: string, ideaId: string) =>
    brandId === "brand-1" && ideaId === "idea-1" ? idea() : null,
  );
  mocks.listDraftsForIdea.mockResolvedValue([]);
  mocks.listPiecesForIdea.mockResolvedValue([]);
  mocks.saveGeneratedDraft.mockImplementation(async (input: SaveGeneratedDraftInput) => ({
    ok: true,
    created: true,
    draft: draft({ id: `draft-${input.platform}`, platform: input.platform, revision: 1, posts: input.posts }),
  }));
  mocks.saveContentPiece.mockImplementation(async (input: { kind: string; title: string }) => ({
    created: true,
    piece: { id: `piece-${input.kind}`, kind: input.kind, title: input.title },
  }));
  mocks.getDraft.mockImplementation(async (brandId: string, draftId: string) =>
    brandId === "brand-1" && draftId === "draft-1" ? draft() : null,
  );
  mocks.requestRevision.mockImplementation(async (input: { brandId: string; draftId: string }) =>
    input.brandId === "brand-1" && input.draftId === "draft-1"
      ? { ok: true, draft: draft() }
      : { ok: false, reason: "not_found", draft: null },
  );
  mocks.completeRevision.mockImplementation(async (input: { expectedRevision: number; posts: string[] }) => ({
    ok: true,
    draft: draft({ revision: input.expectedRevision + 1, posts: input.posts }),
  }));
});

describe("prepareLocalDraft", () => {
  it("prepare returns one job per requested target without a draft, with WRITER_INSTRUCTIONS as system, buildWriterMessage(briefFor(...)) as message and z.toJSONSchema(outputSchemaFor(target)) as schema", async () => {
    mocks.listDraftsForIdea.mockResolvedValue([draft({ id: "draft-li", platform: "linkedin", revision: 2 })]);

    const result = await prepareLocalDraft({ brandId: "brand-1", ideaId: "idea-1" });

    const x = { target: { kind: "post", platform: "x" }, exemplars, existing: null } as const;
    const outline = { target: { kind: "piece", piece: "carousel_outline" }, exemplars, existing: null } as const;
    const plan: DraftingPlan = {
      ideaId: "idea-1",
      now: NOW,
      timezone: "UTC",
      voiceGuide: "Write plainly.",
      preferences: ["No hashtags"],
      idea: "Small teams ship faster",
      sources: [],
      allowLinksOnX: false,
      redraft: false,
      ownerMediaId: null,
      generateImages: false,
      targets: [x, outline],
    };
    expect(result).toEqual({
      ok: true,
      system: WRITER_INSTRUCTIONS,
      jobs: [
        {
          targetKey: "x",
          label: "X post",
          message: buildWriterMessage(briefFor(plan, x)),
          schema: z.toJSONSchema(outputSchemaFor(x.target)),
        },
        {
          targetKey: "carousel_outline",
          label: "carousel outline",
          message: buildWriterMessage(briefFor(plan, outline)),
          schema: z.toJSONSchema(outputSchemaFor(outline.target)),
        },
      ],
    });
    expect(mocks.getIdea).toHaveBeenCalledWith("brand-1", "idea-1");
    expect(mocks.listDraftsForIdea).toHaveBeenCalledWith("brand-1", "idea-1");
    expect(mocks.loadBriefContext).toHaveBeenCalledWith("brand-1");
    expect(mocks.createIdea).not.toHaveBeenCalled();
  });

  it('prepare for an idea in another brand is "That idea is gone."', async () => {
    expect(await prepareLocalDraft({ brandId: "brand-2", ideaId: "idea-1" })).toEqual({
      ok: false,
      message: "That idea is gone.",
    });
    expect(mocks.getIdea).toHaveBeenCalledWith("brand-2", "idea-1");
    expect(mocks.createIdea).not.toHaveBeenCalled();
  });
});

describe("submitLocalDraft", () => {
  it("submit with one output that lints clean saves it through saveGeneratedDraft with the session brandId and returns saved", async () => {
    expect(await submitX([post("x", ["Ship small."])])).toEqual({ ok: true, kind: "saved" });
    expect(mocks.saveGeneratedDraft).toHaveBeenCalledTimes(1);
    expect(mocks.saveGeneratedDraft).toHaveBeenCalledWith(
      expect.objectContaining({ brandId: "brand-1", ideaId: "idea-1", platform: "x", posts: ["Ship small."], mode: "create" }),
    );
    expect(mocks.getIdea).toHaveBeenCalledWith("brand-1", "idea-1");
  });

  it("submit with one output that has lint errors returns repair with buildRepairMessage(errors) and saves nothing", async () => {
    const errors = lintPost({ platform: "x", posts: [LINKED], allowLinks: false }).filter((i) => i.severity === "error");
    expect(errors.length).toBeGreaterThan(0);

    expect(await submitX([post("x", [LINKED])])).toEqual({ ok: true, kind: "repair", message: buildRepairMessage(errors) });
    expect(mocks.saveGeneratedDraft).not.toHaveBeenCalled();
    expect(mocks.clearIdeaRequested).not.toHaveBeenCalled();
  });

  it("submit with two outputs saves the repaired output, or the first when the repair does not parse", async () => {
    expect(await submitX([post("x", [LINKED]), post("x", ["Read it on my site."])])).toEqual({ ok: true, kind: "saved" });
    expect(mocks.saveGeneratedDraft).toHaveBeenLastCalledWith(expect.objectContaining({ posts: ["Read it on my site."] }));

    expect(await submitX([post("x", [LINKED]), { nope: true }])).toEqual({ ok: true, kind: "saved" });
    expect(mocks.saveGeneratedDraft).toHaveBeenLastCalledWith(expect.objectContaining({ posts: [LINKED] }));
    expect(mocks.saveGeneratedDraft).toHaveBeenCalledTimes(2);
  });

  it.each([
    ["the wrong shape", { posts: "not a list" }],
    ["the wrong platform", post("threads", ["Ship small."])],
  ])("submit with %s returns { ok: false, message: \"The writer returned the wrong shape.\" } and saves nothing", async (_label, output) => {
    expect(await submitX([output])).toEqual({ ok: false, message: WRONG_SHAPE });
    expect(mocks.saveGeneratedDraft).not.toHaveBeenCalled();
  });

  it("a wrong-shape submit leaves the idea requested", async () => {
    await submitX([{ posts: "not a list" }]);
    await submitX([post("threads", ["Ship small."])]);
    expect(mocks.clearIdeaRequested).not.toHaveBeenCalled();
  });

  it("submit with an output over LOCAL_OUTPUT_MAX_CHARS is refused before parsing", async () => {
    const huge = { junk: "a".repeat(LOCAL_OUTPUT_MAX_CHARS) };
    expect(await submitX([huge])).toEqual({ ok: false, message: "The writer returned too much text." });
    expect(await submitX([post("x", [LINKED]), huge])).toEqual({ ok: false, message: "The writer returned too much text." });
    expect(mocks.getIdea).not.toHaveBeenCalled();
    expect(mocks.saveGeneratedDraft).not.toHaveBeenCalled();
    expect(mocks.clearIdeaRequested).not.toHaveBeenCalled();
  });

  it.each([
    ["no outputs", []],
    ["more than a first answer and a repair", [post("x", ["a"]), post("x", ["b"]), post("x", ["c"])]],
  ])("submit with %s is refused", async (_label, outputs) => {
    expect(await submitX(outputs)).toEqual({ ok: false, message: WRONG_SHAPE });
    expect(mocks.saveGeneratedDraft).not.toHaveBeenCalled();
  });

  it("submit for a target the idea did not request is refused", async () => {
    const result = await submitLocalDraft({
      brandId: "brand-1",
      userId: "user-1",
      ideaId: "idea-1",
      targetKey: "threads",
      outputs: [post("threads", ["Ship small."])],
    });
    expect(result).toEqual({ ok: false, message: "That idea didn't ask for this." });
    expect(mocks.saveGeneratedDraft).not.toHaveBeenCalled();
  });

  it('submit naming an idea in another brand is "That idea is gone." and saves nothing', async () => {
    const result = await submitLocalDraft({
      brandId: "brand-2",
      userId: "user-2",
      ideaId: "idea-1",
      targetKey: "x",
      outputs: [post("x", ["Ship small."])],
    });
    expect(result).toEqual({ ok: false, message: "That idea is gone." });
    expect(mocks.getIdea).toHaveBeenCalledWith("brand-2", "idea-1");
    expect(mocks.saveGeneratedDraft).not.toHaveBeenCalled();
  });

  it("local drafts never generate an image", async () => {
    expect(await submitX([post("x", ["Ship small."], { imagePrompt: "a desk" })])).toEqual({ ok: true, kind: "saved" });
    expect(mocks.saveGeneratedDraft).toHaveBeenCalledWith(expect.objectContaining({ imagePrompt: "a desk" }));

    const piece = await submitLocalDraft({
      brandId: "brand-1",
      userId: "user-1",
      ideaId: "idea-1",
      targetKey: "carousel_outline",
      outputs: [carousel()],
    });
    expect(piece).toEqual({ ok: true, kind: "saved" });
    expect(mocks.saveContentPiece).toHaveBeenCalledWith(
      expect.objectContaining({ brandId: "brand-1", ideaId: "idea-1", kind: "carousel_outline", mode: "create" }),
    );

    expect(mocks.generateBrandImage).not.toHaveBeenCalled();
    expect(mocks.setDraftMedia).not.toHaveBeenCalled();
    expect(mocks.setPieceMedia).not.toHaveBeenCalled();
  });

  it.each([
    ["keeps a time inside the window", "2026-12-12T09:00:00+05:30", "2026-12-12T03:30:00.000Z"],
    ["drops a time too soon", "2026-12-11T10:05:00Z", null],
    ["drops a time that isn't one", "tomorrow morning", null],
  ])("submit normalizes suggestedTime like the cloud writer (%s)", async (_label, suggestedTime, scheduledAt) => {
    await submitX([post("x", ["Ship small."], { suggestedTime })]);
    expect(mocks.saveGeneratedDraft).toHaveBeenCalledWith(expect.objectContaining({ scheduledAt }));
  });

  it("submit reports a failed save like the cloud writer and ends the idea's request", async () => {
    mocks.saveGeneratedDraft.mockRejectedValue(new Error("connection reset"));
    expect(await submitX([post("x", ["Ship small."])])).toEqual({ ok: false, message: "Couldn't save this draft. Try again." });
    expect(mocks.clearIdeaRequested).toHaveBeenCalledWith("brand-1", "idea-1");
  });

  it("submit for a target that is already drafted writes nothing", async () => {
    mocks.listDraftsForIdea.mockResolvedValue([draft({ id: "draft-x", platform: "x", revision: 2 })]);
    expect(await submitX([post("x", ["Ship small."])])).toEqual({ ok: true, kind: "saved" });
    expect(mocks.saveGeneratedDraft).not.toHaveBeenCalled();
  });
});

describe("local revisions", () => {
  const brief: WriterBrief = {
    target: { kind: "post", platform: "x" },
    now: NOW,
    timezone: "UTC",
    voiceGuide: "Write plainly.",
    preferences: ["No hashtags"],
    exemplars,
    idea: "Small teams ship faster",
    sources: [],
    allowLinksOnX: false,
  };
  const submitRevision = (outputs: readonly unknown[], overrides: Partial<{ brandId: string; expectedRevision: number }> = {}) =>
    submitLocalRevision({
      brandId: "brand-1",
      userId: "user-1",
      draftId: "draft-1",
      expectedRevision: 4,
      instruction: "Shorter",
      outputs,
      ...overrides,
    });

  it("prepareLocalRevision marks the revision and returns buildRevisionMessage", async () => {
    const result = await prepareLocalRevision({ brandId: "brand-1", draftId: "draft-1", expectedRevision: 4, instruction: "Shorter" });
    expect(mocks.requestRevision).toHaveBeenCalledWith({ brandId: "brand-1", draftId: "draft-1", expectedRevision: 4 });
    expect(result).toEqual({
      ok: true,
      system: WRITER_INSTRUCTIONS,
      job: {
        targetKey: "x",
        label: "X post",
        message: buildRevisionMessage({ brief, currentPosts: ["Old post"], instruction: "Shorter" }),
        schema: z.toJSONSchema(outputSchemaFor(brief.target)),
      },
    });
    expect(mocks.clearRevisionRequest).not.toHaveBeenCalled();
  });

  it('prepareLocalRevision for a draft in another brand is "That draft is gone."', async () => {
    const result = await prepareLocalRevision({ brandId: "brand-2", draftId: "draft-1", expectedRevision: 4, instruction: "Shorter" });
    expect(result).toEqual({ ok: false, message: "That draft is gone." });
    expect(mocks.requestRevision).toHaveBeenCalledWith({ brandId: "brand-2", draftId: "draft-1", expectedRevision: 4 });
    expect(mocks.getDraft).not.toHaveBeenCalled();
  });

  it("prepareLocalRevision clears the mark when the draft can't be revised", async () => {
    mocks.getDraft.mockResolvedValue(draft({ status: "published" }));
    const result = await prepareLocalRevision({ brandId: "brand-1", draftId: "draft-1", expectedRevision: 4, instruction: "Shorter" });
    expect(result).toEqual({ ok: false, message: "That draft can't be changed now." });
    expect(mocks.clearRevisionRequest).toHaveBeenCalledWith("brand-1", "draft-1");
  });

  it("submitLocalRevision completes through completeRevision at the expected revision", async () => {
    expect(await submitRevision([post("x", ["Shorter."])])).toEqual({ ok: true, kind: "saved" });
    expect(mocks.completeRevision).toHaveBeenCalledWith({
      brandId: "brand-1",
      draftId: "draft-1",
      expectedRevision: 4,
      hook: "h",
      posts: ["Shorter."],
      imagePrompt: "old prompt",
      instruction: "Shorter",
      userId: "user-1",
    });
    expect(mocks.generateBrandImage).not.toHaveBeenCalled();
  });

  it("submitLocalRevision refuses a draft that moved on since prepare, and clears the mark", async () => {
    mocks.getDraft.mockResolvedValue(draft({ revision: 5 }));
    expect(await submitRevision([post("x", ["Shorter."])])).toEqual({ ok: false, message: REVISION_STALE_MESSAGE });
    expect(mocks.completeRevision).not.toHaveBeenCalled();
    expect(mocks.clearRevisionRequest).toHaveBeenCalledWith("brand-1", "draft-1");
  });

  it("submitLocalRevision with lint errors returns repair and keeps the revision marked", async () => {
    const errors = lintPost({ platform: "x", posts: [LINKED], allowLinks: false });
    expect(await submitRevision([post("x", [LINKED])])).toEqual({ ok: true, kind: "repair", message: buildRepairMessage(errors) });
    expect(mocks.completeRevision).not.toHaveBeenCalled();
    expect(mocks.clearRevisionRequest).not.toHaveBeenCalled();
  });

  it("submitLocalRevision with two outputs completes with the repaired one", async () => {
    expect(await submitRevision([post("x", [LINKED]), post("x", ["Read it on my site."])])).toEqual({ ok: true, kind: "saved" });
    expect(mocks.completeRevision).toHaveBeenCalledWith(expect.objectContaining({ posts: ["Read it on my site."] }));
  });

  it.each([
    ["the wrong shape", [{ posts: "not a list" }]],
    ["the wrong platform", [post("linkedin", ["Shorter."])]],
    ["too much text", [{ junk: "a".repeat(LOCAL_OUTPUT_MAX_CHARS) }]],
  ])("submitLocalRevision with %s saves nothing and clears the mark", async (_label, outputs) => {
    const result = await submitRevision(outputs);
    expect(result).toMatchObject({ ok: false });
    expect(mocks.completeRevision).not.toHaveBeenCalled();
    expect(mocks.clearRevisionRequest).toHaveBeenCalledWith("brand-1", "draft-1");
  });

  it('submitLocalRevision naming a draft in another brand is "That draft is gone." and saves nothing', async () => {
    expect(await submitRevision([post("x", ["Shorter."])], { brandId: "brand-2" })).toEqual({
      ok: false,
      message: "That draft is gone.",
    });
    expect(mocks.getDraft).toHaveBeenCalledWith("brand-2", "draft-1");
    expect(mocks.completeRevision).not.toHaveBeenCalled();
  });

  it("abandonLocalRevision clears the request", async () => {
    await abandonLocalRevision({ brandId: "brand-1", draftId: "draft-1" });
    expect(mocks.clearRevisionRequest).toHaveBeenCalledWith("brand-1", "draft-1");
  });
});
