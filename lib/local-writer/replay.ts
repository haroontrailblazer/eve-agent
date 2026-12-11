import type { WriterConversation, WriterReply } from "@/lib/drafts/orchestrate";

// A writer conversation that answers with outputs the browser already got
// from the local model, in order. It records every message the server's
// drafting code asked, so a repair turn the browser hasn't run yet can be sent
// back to it. Asking past the last output fails and marks it exhausted.
export function replayConversation(
  outputs: readonly unknown[],
): WriterConversation & { readonly asked: readonly string[]; readonly exhausted: boolean } {
  const asked: string[] = [];
  let exhausted = false;

  return {
    asked,
    get exhausted() {
      return exhausted;
    },
    async ask(message): Promise<WriterReply> {
      const turn = asked.length;
      asked.push(message);
      if (turn >= outputs.length) {
        exhausted = true;
        return { ok: false, message: "The writer stopped before finishing." };
      }
      return { ok: true, data: outputs[turn] };
    },
  };
}
