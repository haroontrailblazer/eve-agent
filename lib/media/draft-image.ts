import { getDraft, setDraftMedia } from "@/lib/drafts/store";
import { generateBrandImage } from "@/lib/media/generate";

const STALE_MESSAGE = "This draft changed. Refresh and try again.";

// Server only. Generates the image for a draft's saved image prompt and
// attaches it at the revision the person was looking at. Never throws on
// expected misses; they come back as messages.
export async function generateImageForDraft(input: {
  readonly brandId: string;
  readonly userId: string;
  readonly draftId: string;
  readonly expectedRevision: number;
}): Promise<{ readonly ok: true; readonly url: string } | { readonly ok: false; readonly message: string }> {
  const draft = await getDraft(input.brandId, input.draftId);
  if (!draft) return { ok: false, message: "That draft is gone." };
  if (draft.revision !== input.expectedRevision) return { ok: false, message: STALE_MESSAGE };

  const prompt = draft.imagePrompt?.trim();
  if (!prompt) return { ok: false, message: "This draft has no image idea." };
  if (draft.mediaIds.length > 0) return { ok: false, message: "This draft already has an image." };

  const generated = await generateBrandImage({ brandId: input.brandId, userId: input.userId, prompt });
  if (!generated.ok) return generated;

  const attached = await setDraftMedia({
    brandId: input.brandId,
    draftId: input.draftId,
    revision: input.expectedRevision,
    mediaIds: [generated.mediaId],
  });
  if (!attached) return { ok: false, message: STALE_MESSAGE };

  return { ok: true, url: generated.url };
}
