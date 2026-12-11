import { z } from "zod";
import {
  briefFor,
  REVISION_STALE_MESSAGE,
  runDrafting,
  runRevision,
  writeTarget,
  type DraftingDeps,
  type DraftingPlan,
  type DraftPostsResult,
  type RevisionDeps,
  type RevisionPlan,
} from "@/lib/drafts/orchestrate";
import { buildDraftingPlan, buildRevisionPlan } from "@/lib/drafts/plan";
import {
  abandonRevisionStep,
  attachDraftImageStep,
  attachPieceImageStep,
  clearIdeaRequestStep,
  completeRevisionStep,
  generateImageStep,
  saveDraftStep,
  savePieceStep,
} from "@/lib/drafts/steps";
import { PIECE_KINDS, SOCIAL_PLATFORM_KEYS, type DraftTarget, type PieceKind, type SocialPlatform } from "@/lib/drafts/types";
import { buildRevisionMessage, buildWriterMessage, outputSchemaFor } from "@/lib/drafts/writer";
import { WRITER_INSTRUCTIONS } from "@/lib/drafts/writer-instructions";
import { replayConversation } from "@/lib/local-writer/replay";
import { PLATFORMS } from "@/lib/platforms";
import { clearRevisionRequest, requestRevision, reviewFailureMessage } from "@/lib/review";

// The server half of the local writer. The browser runs the model on the
// person's computer; the server builds every prompt, then checks and saves
// every answer with the code the cloud writer uses: the browser's answers are
// replayed through writeTarget, runDrafting and runRevision. The brand and
// user always come from the caller's session.
//
// The browser imports the types below as types only.

export type LocalTargetKey = SocialPlatform | PieceKind;

export const LOCAL_TARGET_KEYS = [...SOCIAL_PLATFORM_KEYS, ...PIECE_KINDS] as const;

export type LocalWriterJob = {
  readonly targetKey: LocalTargetKey;
  readonly label: string;
  readonly message: string;
  // The JSON schema the answer must follow, for Ollama's `format`.
  readonly schema: Record<string, unknown>;
};

export type LocalSubmitResult =
  | { readonly ok: true; readonly kind: "saved" }
  // The answer has lint errors: run this repair turn, then send both answers.
  | { readonly ok: true; readonly kind: "repair"; readonly message: string }
  | { readonly ok: false; readonly message: string };

// The most one answer may hold, as JSON. A long LinkedIn post or a 12-slide
// outline is a small fraction of it.
export const LOCAL_OUTPUT_MAX_CHARS = 60_000;

// The first answer and at most one repair, as writeTarget asks for.
const MAX_OUTPUTS = 2;

const WRONG_SHAPE_MESSAGE = "The writer returned the wrong shape.";
const TOO_LONG_MESSAGE = "The writer returned too much text.";
const NOT_REQUESTED_MESSAGE = "That idea didn't ask for this.";
const SAVED: LocalSubmitResult = { ok: true, kind: "saved" };

type Failure = { readonly ok: false; readonly message: string };

function localKey(target: DraftTarget): LocalTargetKey {
  return target.kind === "post" ? target.platform : target.piece;
}

function labelFor(target: DraftTarget): string {
  if (target.kind === "post") return `${PLATFORMS[target.platform].label} post`;
  return target.piece === "reel_script" ? "reel script" : "carousel outline";
}

function jobFor(target: DraftTarget, message: string): LocalWriterJob {
  return {
    targetKey: localKey(target),
    label: labelFor(target),
    message,
    schema: z.toJSONSchema(outputSchemaFor(target)),
  };
}

// Refuses a submit by its size and count, before anything parses it.
function refuseOutputs(outputs: readonly unknown[]): Failure | null {
  if (outputs.length === 0 || outputs.length > MAX_OUTPUTS) return { ok: false, message: WRONG_SHAPE_MESSAGE };
  for (const output of outputs) {
    let json: string | undefined;
    try {
      json = JSON.stringify(output);
    } catch {
      return { ok: false, message: WRONG_SHAPE_MESSAGE };
    }
    if ((json?.length ?? 0) > LOCAL_OUTPUT_MAX_CHARS) return { ok: false, message: TOO_LONG_MESSAGE };
  }
  return null;
}

export async function prepareLocalDraft(input: {
  readonly brandId: string;
  readonly ideaId: string;
}): Promise<{ ok: true; system: string; jobs: readonly LocalWriterJob[] } | { ok: false; message: string }> {
  const built = await buildDraftingPlan({
    brandId: input.brandId,
    run: { ideaId: input.ideaId },
    generateImages: false,
    newIdea: null,
  });
  if (!built.ok) return built;
  const { plan } = built;

  // A target that already has a draft or piece is skipped, as runDrafting
  // skips it, so Retry writes only what is missing.
  const jobs = plan.targets
    .filter((entry) => entry.existing === null)
    .map((entry) => jobFor(entry.target, buildWriterMessage(briefFor(plan, entry))));
  return { ok: true, system: WRITER_INSTRUCTIONS, jobs };
}

function draftingDeps(
  input: { readonly brandId: string; readonly userId: string; readonly outputs: readonly unknown[] },
  plan: DraftingPlan,
): DraftingDeps {
  const { brandId, userId } = input;
  return {
    openWriter: () => replayConversation(input.outputs),
    saveDraft: (draft) => saveDraftStep({ ...draft, brandId }),
    savePiece: (piece) => savePieceStep({ ...piece, brandId }),
    generateImage: (prompt) => generateImageStep({ brandId, userId, prompt }),
    attachDraftImage: (image) => attachDraftImageStep({ ...image, brandId }),
    attachPieceImage: (image) => attachPieceImageStep({ ...image, brandId }),
    clearIdeaRequest: () => clearIdeaRequestStep({ brandId, ideaId: plan.ideaId }),
  };
}

function draftingResult(result: DraftPostsResult): LocalSubmitResult {
  if (!result.ok) return result;
  const failure = result.failed[0];
  if (failure) return { ok: false, message: failure.message };
  // Saved, or already drafted by another run.
  return SAVED;
}

export async function submitLocalDraft(input: {
  readonly brandId: string;
  readonly userId: string;
  readonly ideaId: string;
  readonly targetKey: LocalTargetKey;
  readonly outputs: readonly unknown[];
}): Promise<LocalSubmitResult> {
  const refused = refuseOutputs(input.outputs);
  if (refused) return refused;

  const built = await buildDraftingPlan({
    brandId: input.brandId,
    run: { ideaId: input.ideaId },
    generateImages: false,
    newIdea: null,
  });
  if (!built.ok) return built;
  const entry = built.plan.targets.find((candidate) => localKey(candidate.target) === input.targetKey);
  if (!entry) return { ok: false, message: NOT_REQUESTED_MESSAGE };
  const plan: DraftingPlan = { ...built.plan, targets: [entry] };

  // The cloud writer's checks, run first so a refusal returns before
  // runDrafting: its failure path would end the idea's request, and a failed
  // local target keeps it, so Retry works.
  const replay = replayConversation(input.outputs);
  const checked = await writeTarget(replay, briefFor(plan, entry), { kind: "draft" });
  if (!checked.ok) return { ok: false, message: checked.message };
  // writeTarget asked for a repair turn the browser hasn't run yet.
  if (replay.exhausted && input.outputs.length === 1) return { ok: true, kind: "repair", message: replay.asked[1] };

  return draftingResult(await runDrafting(draftingDeps(input, plan), plan));
}

export async function prepareLocalRevision(input: {
  readonly brandId: string;
  readonly draftId: string;
  readonly expectedRevision: number;
  readonly instruction: string;
}): Promise<{ ok: true; system: string; job: LocalWriterJob } | { ok: false; message: string }> {
  const { brandId, draftId } = input;
  const marked = await requestRevision({ brandId, draftId, expectedRevision: input.expectedRevision });
  if (!marked.ok) return { ok: false, message: reviewFailureMessage(marked.reason) };

  const built = await buildRevisionPlan({ brandId, draftId, instruction: input.instruction });
  if (!built.ok) {
    await abandonLocalRevision({ brandId, draftId });
    return built;
  }
  const { plan } = built;
  const message = buildRevisionMessage({
    brief: plan.brief,
    currentPosts: plan.currentPosts,
    instruction: plan.instruction,
  });
  return { ok: true, system: WRITER_INSTRUCTIONS, job: jobFor(plan.brief.target, message) };
}

function revisionDeps(
  input: { readonly brandId: string; readonly userId: string; readonly outputs: readonly unknown[] },
  plan: RevisionPlan,
): RevisionDeps {
  const { brandId, userId } = input;
  return {
    openWriter: () => replayConversation(input.outputs),
    complete: (revision) =>
      completeRevisionStep({
        ...revision,
        brandId,
        draftId: plan.draftId,
        expectedRevision: plan.revision,
        instruction: plan.instruction,
        userId,
      }),
    abandon: () => abandonRevisionStep({ brandId, draftId: plan.draftId }),
    generateImage: (prompt) => generateImageStep({ brandId, userId, prompt }),
    attachDraftImage: (image) => attachDraftImageStep({ ...image, brandId }),
  };
}

// expectedRevision is the revision the browser prepared from. A draft that
// moved on since then is refused, so a revision written from old text never
// lands on top of a newer edit.
export async function submitLocalRevision(input: {
  readonly brandId: string;
  readonly userId: string;
  readonly draftId: string;
  readonly expectedRevision: number;
  readonly instruction: string;
  readonly outputs: readonly unknown[];
}): Promise<LocalSubmitResult> {
  const { brandId, draftId } = input;
  // Any refusal ends the revision, as runRevision's does, so the draft's
  // card stops showing it as being revised. A repair keeps it going.
  const refuse = async (failure: Failure): Promise<LocalSubmitResult> => {
    await abandonLocalRevision({ brandId, draftId });
    return failure;
  };

  const refused = refuseOutputs(input.outputs);
  if (refused) return refuse(refused);

  const built = await buildRevisionPlan({ brandId, draftId, instruction: input.instruction });
  if (!built.ok) return refuse(built);
  const { plan } = built;
  if (plan.revision !== input.expectedRevision) return refuse({ ok: false, message: REVISION_STALE_MESSAGE });

  const replay = replayConversation(input.outputs);
  const checked = await writeTarget(replay, plan.brief, {
    kind: "revise",
    currentPosts: plan.currentPosts,
    instruction: plan.instruction,
  });
  if (!checked.ok) return refuse({ ok: false, message: checked.message });
  // A repair keeps the revision marked: the browser runs it and submits again.
  if (replay.exhausted && input.outputs.length === 1) return { ok: true, kind: "repair", message: replay.asked[1] };

  const result = await runRevision(revisionDeps(input, plan), plan);
  return result.ok ? SAVED : result;
}

// Clears the draft's revision request. Best effort: what the person is told
// matters more than the clear.
export async function abandonLocalRevision(input: { readonly brandId: string; readonly draftId: string }): Promise<void> {
  try {
    await clearRevisionRequest(input.brandId, input.draftId);
  } catch {
    // The draft shows as revised until the request goes stale.
  }
}
