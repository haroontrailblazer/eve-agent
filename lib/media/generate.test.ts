import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => {
  class RateLimitError extends Error {
    readonly retryAfter = 60;
  }

  return {
    RateLimitError,
    enforceRateLimit: vi.fn(),
    generateOrEditImage: vi.fn(),
    isMediaConfigured: vi.fn(),
    saveMediaAsset: vi.fn(),
    spendDailyCap: vi.fn(),
  };
});

vi.mock("@/lib/rate-limit", () => ({
  RateLimitError: mocks.RateLimitError,
  enforceRateLimit: mocks.enforceRateLimit,
}));
vi.mock("@/lib/image-gen", () => ({ generateOrEditImage: mocks.generateOrEditImage }));
vi.mock("@/lib/media/assets", () => ({ saveMediaAsset: mocks.saveMediaAsset }));
vi.mock("@/lib/caps/daily", () => ({ spendDailyCap: mocks.spendDailyCap }));
vi.mock("@/lib/setup", () => ({ isMediaConfigured: mocks.isMediaConfigured }));

const { generateBrandImage } = await import("@/lib/media/generate");

const input = { brandId: "brand-1", userId: "user-1", prompt: "a red kite" };

beforeEach(() => {
  mocks.isMediaConfigured.mockReset().mockReturnValue(true);
  mocks.enforceRateLimit.mockReset().mockResolvedValue(undefined);
  mocks.spendDailyCap.mockReset().mockResolvedValue({ ok: true });
  mocks.generateOrEditImage.mockReset().mockResolvedValue({ base64: "AQID", mediaType: "image/png" });
  mocks.saveMediaAsset.mockReset().mockResolvedValue({ id: "media-1", url: "https://blob.example/media-1.png" });
});

describe("generateBrandImage", () => {
  it("returns the saved media id and url", async () => {
    expect(await generateBrandImage(input)).toEqual({ ok: true, mediaId: "media-1", url: "https://blob.example/media-1.png" });
    expect(mocks.enforceRateLimit).toHaveBeenCalledWith({
      key: "brand-1",
      limit: 50,
      prefix: "image:generate",
      windowSeconds: 86_400,
    });
    expect(mocks.generateOrEditImage).toHaveBeenCalledWith({ prompt: "a red kite", sourceImage: undefined });
    expect(mocks.saveMediaAsset).toHaveBeenCalledWith({
      brandId: "brand-1",
      bytes: Buffer.from([1, 2, 3]),
      mediaType: "image/png",
      prompt: "a red kite",
      source: "generated",
      userId: "user-1",
    });
  });

  it("passes a source image through for edits", async () => {
    const sourceImage = { bytes: new Uint8Array([9]), mediaType: "image/jpeg" };
    await generateBrandImage({ ...input, sourceImage });
    expect(mocks.generateOrEditImage).toHaveBeenCalledWith({ prompt: "a red kite", sourceImage });
  });

  it("stops before the limit and the model when there is no Blob store", async () => {
    mocks.isMediaConfigured.mockReturnValue(false);
    expect(await generateBrandImage(input)).toEqual({
      ok: false,
      message: "Images need a Blob store. Connect one in Vercel to add images.",
    });
    expect(mocks.enforceRateLimit).not.toHaveBeenCalled();
    expect(mocks.generateOrEditImage).not.toHaveBeenCalled();
    expect(mocks.saveMediaAsset).not.toHaveBeenCalled();
  });

  it("a person at the image cap gets CAP_COPY.images and no image call", async () => {
    mocks.spendDailyCap.mockResolvedValue({ ok: false, message: "You've used today's 3 images. More tomorrow.", retryAfter: 60 });
    expect(await generateBrandImage(input)).toEqual({ ok: false, message: "You've used today's 3 images. More tomorrow." });
    expect(mocks.generateOrEditImage).not.toHaveBeenCalled();
    expect(mocks.saveMediaAsset).not.toHaveBeenCalled();
  });

  it("the per-person cap is spent before the per-brand cap", async () => {
    mocks.spendDailyCap.mockResolvedValue({ ok: false, message: "capped", retryAfter: 60 });
    await generateBrandImage(input);
    expect(mocks.enforceRateLimit).not.toHaveBeenCalled();

    const order: string[] = [];
    mocks.spendDailyCap.mockReset().mockImplementation(async () => {
      order.push("person");
      return { ok: true };
    });
    mocks.enforceRateLimit.mockReset().mockImplementation(async () => {
      order.push("brand");
    });
    await generateBrandImage(input);
    expect(order).toEqual(["person", "brand"]);
  });

  it('spendDailyCap gets kind "images", userId and brandId', async () => {
    await generateBrandImage(input);
    expect(mocks.spendDailyCap).toHaveBeenCalledWith({ kind: "images", userId: "user-1", brandId: "brand-1" });
  });

  it("does not spend the person cap without a Blob store", async () => {
    mocks.isMediaConfigured.mockReturnValue(false);
    await generateBrandImage(input);
    expect(mocks.spendDailyCap).not.toHaveBeenCalled();
  });

  it("stops at the daily image limit", async () => {
    mocks.enforceRateLimit.mockRejectedValue(new mocks.RateLimitError("Too many requests."));
    const result = await generateBrandImage(input);
    expect(result).toEqual({ ok: false, message: "Image limit reached for today (50). Try again tomorrow." });
    expect(result.ok || result.message).toContain("Image limit reached for today (50)");
    expect(mocks.generateOrEditImage).not.toHaveBeenCalled();
  });

  it("reports a limit check that could not run", async () => {
    mocks.enforceRateLimit.mockRejectedValue(new Error("redis down"));
    expect(await generateBrandImage(input)).toEqual({ ok: false, message: "Couldn't check the image limit: redis down" });
  });

  it("reports a person cap that could not be checked, without throwing", async () => {
    mocks.spendDailyCap.mockRejectedValue(new Error("redis down"));
    expect(await generateBrandImage(input)).toEqual({ ok: false, message: "Couldn't check the image limit: redis down" });
    expect(mocks.enforceRateLimit).not.toHaveBeenCalled();
    expect(mocks.generateOrEditImage).not.toHaveBeenCalled();
  });

  it("reports a failed generation", async () => {
    mocks.generateOrEditImage.mockRejectedValue(new Error("refused"));
    expect(await generateBrandImage(input)).toEqual({
      ok: false,
      message: "Image generation failed: refused. Make sure the AI Gateway has Google Gemini image models enabled.",
    });
    expect(mocks.saveMediaAsset).not.toHaveBeenCalled();
  });

  it("reports an image it made but could not save", async () => {
    mocks.saveMediaAsset.mockRejectedValue(new Error("blob down"));
    expect(await generateBrandImage(input)).toEqual({
      ok: false,
      message: "Generated the image but couldn't save it: blob down",
    });
  });
});
