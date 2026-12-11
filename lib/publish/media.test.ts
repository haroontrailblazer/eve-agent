import { PgDialect } from "drizzle-orm/pg-core";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ execute: vi.fn() }));

vi.mock("@/lib/db/client", () => ({ db: { execute: mocks.execute } }));

const { checkImages, loadMediaAssets } = await import("@/lib/publish/media");

const MB = 1024 * 1024;

function asset(mediaType: string, byteSize = MB, blobUrl = "https://blob.example/a.png") {
  return { blobUrl, mediaType, byteSize };
}

function render(query: unknown) {
  return new PgDialect().sqlToQuery(query as Parameters<PgDialect["sqlToQuery"]>[0]);
}

beforeEach(() => {
  mocks.execute.mockReset();
  mocks.execute.mockResolvedValue({ rows: [] });
});

describe("checkImages", () => {
  it("refuses a WebP image for Threads, naming JPEG or PNG", () => {
    const result = checkImages("threads", [asset("image/webp")]);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.reason).toContain("JPEG or PNG");
  });

  it("refuses a 6 MB PNG for X", () => {
    const result = checkImages("x", [asset("image/png", 6 * MB)]);
    expect(result).toEqual({ ok: false, reason: "it's larger than 5 MB" });
  });

  it("uses the first four of five images for X", () => {
    const assets = [1, 2, 3, 4, 5].map((n) => asset("image/jpeg", MB, `https://blob.example/${n}.jpg`));
    const result = checkImages("x", assets);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.images.map((image) => image.url)).toEqual([1, 2, 3, 4].map((n) => `https://blob.example/${n}.jpg`));
    expect(result.images[0]).toEqual({ url: "https://blob.example/1.jpg", mediaType: "image/jpeg", byteSize: MB });
  });

  it("uses only the first image for Threads and LinkedIn and ignores the rest", () => {
    const assets = [asset("image/png", MB, "https://blob.example/1.png"), asset("image/webp", 50 * MB)];
    for (const platform of ["threads", "linkedin"] as const) {
      const result = checkImages(platform, assets);
      expect(result).toEqual({
        ok: true,
        images: [{ url: "https://blob.example/1.png", mediaType: "image/png", byteSize: MB }],
      });
    }
  });

  it("takes a GIF up to 36 MB for LinkedIn but not a WebP", () => {
    expect(checkImages("linkedin", [asset("image/gif", 36 * MB)]).ok).toBe(true);
    expect(checkImages("linkedin", [asset("image/gif", 36 * MB + 1)])).toEqual({
      ok: false,
      reason: "it's larger than 36 MB",
    });
    const webp = checkImages("linkedin", [asset("image/webp")]);
    expect(webp.ok).toBe(false);
    if (webp.ok) return;
    expect(webp.reason).toBe("LinkedIn only takes JPEG, PNG or GIF images");
  });

  it("allows a draft with no images", () => {
    expect(checkImages("x", [])).toEqual({ ok: true, images: [] });
  });
});

describe("loadMediaAssets", () => {
  it("loads brand-scoped assets in the draft's order and skips missing ones", async () => {
    mocks.execute.mockResolvedValue({
      rows: [
        { id: "m2", blob_url: "https://blob.example/2.png", media_type: "image/png", byte_size: "200" },
        { id: "m1", blob_url: "https://blob.example/1.png", media_type: "image/png", byte_size: 100 },
      ],
    });
    const assets = await loadMediaAssets("b1", ["m1", "gone", "m2"]);
    expect(assets).toEqual([
      { blobUrl: "https://blob.example/1.png", mediaType: "image/png", byteSize: 100 },
      { blobUrl: "https://blob.example/2.png", mediaType: "image/png", byteSize: 200 },
    ]);
    const q = render(mocks.execute.mock.calls[0]?.[0]);
    expect(q.sql).toContain('"brand_id" = $1');
    expect(q.params).toEqual(["b1", "m1", "gone", "m2"]);
  });

  it("skips the query when the draft has no media", async () => {
    expect(await loadMediaAssets("b1", [])).toEqual([]);
    expect(mocks.execute).not.toHaveBeenCalled();
  });
});
