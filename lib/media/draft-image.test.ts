import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  generateBrandImage: vi.fn(),
  getDraft: vi.fn(),
  setDraftMedia: vi.fn(),
}));

vi.mock("@/lib/media/generate", () => ({ generateBrandImage: mocks.generateBrandImage }));
vi.mock("@/lib/drafts/store", () => ({ getDraft: mocks.getDraft, setDraftMedia: mocks.setDraftMedia }));

const { generateImageForDraft } = await import("@/lib/media/draft-image");

const input = { brandId: "brand-1", userId: "user-1", draftId: "draft-1", expectedRevision: 2 };
const draft = { id: "draft-1", brandId: "brand-1", revision: 2, imagePrompt: "a red kite", mediaIds: [] as string[] };

beforeEach(() => {
  mocks.getDraft.mockReset().mockResolvedValue(draft);
  mocks.generateBrandImage.mockReset().mockResolvedValue({ ok: true, mediaId: "media-1", url: "https://blob.example/1.png" });
  mocks.setDraftMedia.mockReset().mockResolvedValue(true);
});

describe("generateImageForDraft", () => {
  it("generates from the draft's imagePrompt and attaches it at the expected revision", async () => {
    expect(await generateImageForDraft(input)).toEqual({ ok: true, url: "https://blob.example/1.png" });
    expect(mocks.getDraft).toHaveBeenCalledWith("brand-1", "draft-1");
    expect(mocks.generateBrandImage).toHaveBeenCalledWith({ brandId: "brand-1", userId: "user-1", prompt: "a red kite" });
    expect(mocks.setDraftMedia).toHaveBeenCalledWith({
      brandId: "brand-1",
      draftId: "draft-1",
      revision: 2,
      mediaIds: ["media-1"],
    });
  });

  it('a draft from another brand is "That draft is gone."', async () => {
    mocks.getDraft.mockResolvedValue(null);
    expect(await generateImageForDraft(input)).toEqual({ ok: false, message: "That draft is gone." });
    expect(mocks.generateBrandImage).not.toHaveBeenCalled();
  });

  it('a draft with no image prompt is "This draft has no image idea."', async () => {
    mocks.getDraft.mockResolvedValue({ ...draft, imagePrompt: "  " });
    expect(await generateImageForDraft(input)).toEqual({ ok: false, message: "This draft has no image idea." });
    expect(mocks.generateBrandImage).not.toHaveBeenCalled();
  });

  it('a draft that already has an image is "This draft already has an image."', async () => {
    mocks.getDraft.mockResolvedValue({ ...draft, mediaIds: ["media-0"] });
    expect(await generateImageForDraft(input)).toEqual({ ok: false, message: "This draft already has an image." });
    expect(mocks.generateBrandImage).not.toHaveBeenCalled();
  });

  it('a stale revision is "This draft changed. Refresh and try again."', async () => {
    mocks.getDraft.mockResolvedValue({ ...draft, revision: 3 });
    expect(await generateImageForDraft(input)).toEqual({ ok: false, message: "This draft changed. Refresh and try again." });
    expect(mocks.generateBrandImage).not.toHaveBeenCalled();
  });

  it("reports a revision that moved on while the image was made", async () => {
    mocks.setDraftMedia.mockResolvedValue(false);
    expect(await generateImageForDraft(input)).toEqual({ ok: false, message: "This draft changed. Refresh and try again." });
  });

  it("passes a generation failure through", async () => {
    mocks.generateBrandImage.mockResolvedValue({ ok: false, message: "You've used today's 3 images. More tomorrow." });
    expect(await generateImageForDraft(input)).toEqual({ ok: false, message: "You've used today's 3 images. More tomorrow." });
    expect(mocks.setDraftMedia).not.toHaveBeenCalled();
  });
});
