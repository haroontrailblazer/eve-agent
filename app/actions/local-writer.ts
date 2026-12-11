"use server";

import { z } from "zod";
import { BrandAccessError, getBrandIdForUser } from "@/lib/brand-access";
import {
  abandonLocalRevision,
  LOCAL_TARGET_KEYS,
  prepareLocalDraft,
  prepareLocalRevision,
  submitLocalDraft,
  submitLocalRevision,
  type LocalSubmitResult,
  type LocalTargetKey,
  type LocalWriterJob,
} from "@/lib/local-writer/drafting";
import { getServerViewer } from "@/lib/session";

// The local writer's server side: the browser runs the model, and these build
// its prompts and check and save its answers. The logic is in
// lib/local-writer/drafting.ts.

type Failure = { readonly ok: false; readonly message: string };

const SIGN_IN_MESSAGE = "Sign in with Vercel to continue.";
const REVISION_MAX_CHARS = 2000;

const ideaIdInput = z.object({ ideaId: z.string().min(1).max(100) });
const draftIdInput = z.object({ draftId: z.string().min(1).max(100) });
// The count and size of the answers are checked by submitLocalDraft and
// submitLocalRevision, with the writer's own copy.
const outputsInput = z.array(z.unknown());
const submitDraftInput = ideaIdInput.extend({ targetKey: z.enum(LOCAL_TARGET_KEYS), outputs: outputsInput });
const revisionInput = draftIdInput.extend({
  expectedRevision: z.number().int().min(1),
  instruction: z.string().trim().min(1, "Say what to change.").max(REVISION_MAX_CHARS),
});
const submitRevisionInput = revisionInput.extend({ outputs: outputsInput });

function invalid(error: z.ZodError): Failure {
  return { ok: false, message: error.issues[0]?.message ?? "That request is not valid." };
}

// The signed-in viewer and their brand, or the message to show instead.
async function context() {
  const viewer = await getServerViewer();

  if (!viewer) {
    return { ok: false, message: SIGN_IN_MESSAGE } as const;
  }

  try {
    return { ok: true, viewer, brandId: await getBrandIdForUser(viewer) } as const;
  } catch (error) {
    if (error instanceof BrandAccessError) {
      return { ok: false, message: error.message } as const;
    }

    throw error;
  }
}

export async function prepareLocalDraftAction(input: {
  ideaId: string;
}): Promise<{ ok: true; system: string; jobs: readonly LocalWriterJob[] } | Failure> {
  const ctx = await context();
  if (!ctx.ok) return ctx;

  const parsed = ideaIdInput.safeParse(input);
  if (!parsed.success) return invalid(parsed.error);

  return prepareLocalDraft({ brandId: ctx.brandId, ideaId: parsed.data.ideaId });
}

export async function submitLocalDraftAction(input: {
  ideaId: string;
  targetKey: LocalTargetKey;
  outputs: readonly unknown[];
}): Promise<LocalSubmitResult> {
  const ctx = await context();
  if (!ctx.ok) return ctx;

  const parsed = submitDraftInput.safeParse(input);
  if (!parsed.success) return invalid(parsed.error);

  return submitLocalDraft({
    brandId: ctx.brandId,
    userId: ctx.viewer.id,
    ideaId: parsed.data.ideaId,
    targetKey: parsed.data.targetKey,
    outputs: parsed.data.outputs,
  });
}

export async function prepareLocalRevisionAction(input: {
  draftId: string;
  expectedRevision: number;
  instruction: string;
}): Promise<{ ok: true; system: string; job: LocalWriterJob } | Failure> {
  const ctx = await context();
  if (!ctx.ok) return ctx;

  const parsed = revisionInput.safeParse(input);
  if (!parsed.success) return invalid(parsed.error);

  return prepareLocalRevision({ ...parsed.data, brandId: ctx.brandId });
}

// expectedRevision is the one prepareLocalRevisionAction was called with.
export async function submitLocalRevisionAction(input: {
  draftId: string;
  expectedRevision: number;
  instruction: string;
  outputs: readonly unknown[];
}): Promise<LocalSubmitResult> {
  const ctx = await context();
  if (!ctx.ok) return ctx;

  const parsed = submitRevisionInput.safeParse(input);
  if (!parsed.success) return invalid(parsed.error);

  return submitLocalRevision({ ...parsed.data, brandId: ctx.brandId, userId: ctx.viewer.id });
}

// Called when the local model fails, or when harpy cloud refused to start the
// revision at the cap, so the draft stops showing as being revised.
export async function abandonLocalRevisionAction(input: { draftId: string }): Promise<{ ok: true } | Failure> {
  const ctx = await context();
  if (!ctx.ok) return ctx;

  const parsed = draftIdInput.safeParse(input);
  if (!parsed.success) return invalid(parsed.error);

  await abandonLocalRevision({ brandId: ctx.brandId, draftId: parsed.data.draftId });
  return { ok: true };
}
