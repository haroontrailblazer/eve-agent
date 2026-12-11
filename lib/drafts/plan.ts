import { exemplarsFor, loadBriefContext } from "@/lib/drafts/brief-context";
import { resolveTargets, type DraftPostsInput } from "@/lib/drafts/input";
import { containsLink } from "@/lib/drafts/lint";
import type { DraftingPlan, RevisionPlan } from "@/lib/drafts/orchestrate";
import type { ContentPieceRecord, DraftRecord, IdeaRecord } from "@/lib/drafts/records";
import { canApply } from "@/lib/drafts/state";
import { createIdea, getDraft, getIdea, listDraftsForIdea, listPiecesForIdea } from "@/lib/drafts/store";
import type { DraftTarget, IdeaSourceChannel } from "@/lib/drafts/types";
import type { DraftSource } from "@/lib/drafts/writer";

// The plans for a drafting run and a revision, read from the database. The
// draft_posts and revise_draft workflows build them inside their prepare
// steps; the local writer's server actions build them directly.
//
// It reads the database, so a workflow calls it only from inside a "use step"
// body. It lives outside steps.ts because the workflow bundle keeps that
// module's non-step code, and this code would pull node:crypto into it.

type Failure = { readonly ok: false; readonly message: string };

function existingFor(
  target: DraftTarget,
  drafts: readonly DraftRecord[],
  pieces: readonly ContentPieceRecord[],
): DraftingPlan["targets"][number]["existing"] {
  if (target.kind === "post") {
    const found = drafts.find((draft) => draft.platform === target.platform);
    return found ? { draftId: found.id, revision: found.revision } : null;
  }
  const found = pieces.find((piece) => piece.kind === target.piece);
  return found ? { pieceId: found.id } : null;
}

// Reads what a run needs and builds its plan. The brand is the caller's
// session brand, so another brand's idea reads as gone. A saved idea
// (run.ideaId) is drafted as it is; otherwise newIdea says whose the new idea
// is and where it came from.
export async function buildDraftingPlan(input: {
  readonly brandId: string;
  readonly run: DraftPostsInput;
  readonly generateImages: boolean;
  readonly newIdea: { readonly userId: string; readonly sourceChannel: IdeaSourceChannel } | null;
}): Promise<{ readonly ok: true; readonly plan: DraftingPlan } | Failure> {
  const { brandId, run, newIdea } = input;
  const ideaId = run.ideaId?.trim() ?? "";
  const ownerMediaId = run.imageMediaId ?? null;

  const sources: DraftSource[] = (run.sources ?? []).map((source) => ({
    url: source.url?.trim() || null,
    title: source.title?.trim() || null,
    text: source.text,
  }));

  let saved: IdeaRecord | null = null;
  if (ideaId !== "") {
    saved = await getIdea(brandId, ideaId);
    if (!saved) return { ok: false, message: "That idea is gone." };
  }

  const [context, drafts, pieces] = await Promise.all([
    loadBriefContext(brandId),
    saved ? listDraftsForIdea(brandId, saved.id) : [],
    saved ? listPiecesForIdea(brandId, saved.id) : [],
  ]);
  const targets = resolveTargets(run, saved?.requested ?? null);

  // The idea is written last: a failed read retries the whole step, and must
  // not leave a second copy of the idea behind.
  const firstUrl = sources.find((source) => source.url !== null)?.url ?? null;
  const idea =
    saved ??
    (newIdea
      ? await createIdea({
          brandId,
          userId: newIdea.userId,
          text: run.idea?.trim() ?? "",
          sourceKind: run.sourceKind ?? (firstUrl ? "link" : "text"),
          sourceChannel: newIdea.sourceChannel,
          sourceRef: firstUrl ?? ownerMediaId,
          requested: {
            platforms: targets.flatMap((target) => (target.kind === "post" ? [target.platform] : [])),
            pieces: targets.flatMap((target) => (target.kind === "piece" ? [target.piece] : [])),
          },
        })
      : null);
  if (!idea) return { ok: false, message: "Give me an idea to draft." };

  return {
    ok: true,
    plan: {
      ideaId: idea.id,
      now: context.now,
      timezone: context.timezone,
      voiceGuide: context.voiceGuide,
      preferences: context.preferences,
      idea: idea.text,
      sources,
      allowLinksOnX: run.allowLinksOnX ?? false,
      redraft: run.redraft ?? false,
      ownerMediaId,
      generateImages: input.generateImages,
      targets: targets.map((target) => ({
        target,
        exemplars: exemplarsFor(context.examples, target, idea.text),
        existing: existingFor(target, drafts, pieces),
      })),
    },
  };
}

// Reads a draft and builds the plan to revise it. The brand is the caller's
// session brand, so another brand's draft reads as gone.
export async function buildRevisionPlan(input: {
  readonly brandId: string;
  readonly draftId: string;
  readonly instruction: string;
  readonly regenerateImage?: boolean;
  readonly allowLinksOnX?: boolean;
}): Promise<{ readonly ok: true; readonly plan: RevisionPlan } | Failure> {
  const { brandId } = input;
  const draft = await getDraft(brandId, input.draftId);
  if (!draft) return { ok: false, message: "That draft is gone." };
  if (!canApply("edit", draft.status)) return { ok: false, message: "That draft can't be changed now." };

  // A revision has no stored sources. If the idea is gone, the draft's own
  // text stands in for it.
  const idea = await getIdea(brandId, draft.ideaId);
  const ideaText = idea?.text ?? draft.text;
  const target: DraftTarget = { kind: "post", platform: draft.platform };
  const context = await loadBriefContext(brandId);

  return {
    ok: true,
    plan: {
      draftId: draft.id,
      revision: draft.revision,
      brief: {
        target,
        now: context.now,
        timezone: context.timezone,
        voiceGuide: context.voiceGuide,
        preferences: context.preferences,
        exemplars: exemplarsFor(context.examples, target, ideaText),
        idea: ideaText,
        sources: [],
        // Allowed when the owner asks for a link, and a link the owner
        // already accepted on X is not repaired away.
        allowLinksOnX: input.allowLinksOnX === true || (draft.platform === "x" && containsLink(draft.text)),
      },
      currentPosts: draft.posts,
      instruction: input.instruction,
      regenerateImage: input.regenerateImage ?? false,
      existingImagePrompt: draft.imagePrompt,
    },
  };
}
