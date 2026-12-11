import type { LocalSubmitResult, LocalWriterJob } from "./drafting";
import type { chatLocal, LocalMessage } from "./ollama";

export type LocalJobState =
  | { phase: "waiting" | "writing" | "checking" | "repairing" | "saved" }
  | { phase: "failed"; message: string };

export async function runLocalJobs(input: {
  system: string;
  jobs: readonly LocalWriterJob[];
  model: string;
  ask: typeof chatLocal;
  submit: (job: LocalWriterJob, outputs: readonly unknown[]) => Promise<LocalSubmitResult>;
  onUpdate: (targetKey: string, state: LocalJobState) => void;
}): Promise<void> {
  const { system, jobs, model, ask, submit, onUpdate } = input;
  for (const job of jobs) onUpdate(job.targetKey, { phase: "waiting" });

  for (const job of jobs) {
    const fail = (message: string) => onUpdate(job.targetKey, { phase: "failed", message });
    try {
      const messages: LocalMessage[] = [
        { role: "system", content: system },
        { role: "user", content: job.message },
      ];
      onUpdate(job.targetKey, { phase: "writing" });
      const first = await ask({ model, messages, format: job.schema });
      if (!first.ok) {
        fail(first.message);
        continue;
      }

      onUpdate(job.targetKey, { phase: "checking" });
      const checked = await submit(job, [first.data]);
      if (!checked.ok) {
        fail(checked.message);
        continue;
      }
      if (checked.kind === "saved") {
        onUpdate(job.targetKey, { phase: "saved" });
        continue;
      }

      onUpdate(job.targetKey, { phase: "repairing" });
      const second = await ask({
        model,
        messages: [
          ...messages,
          { role: "assistant", content: first.raw },
          { role: "user", content: checked.message },
        ],
        format: job.schema,
      });
      if (!second.ok) {
        fail(second.message);
        continue;
      }

      onUpdate(job.targetKey, { phase: "checking" });
      const rechecked = await submit(job, [first.data, second.data]);
      if (!rechecked.ok || rechecked.kind === "repair") fail(rechecked.message);
      else onUpdate(job.targetKey, { phase: "saved" });
    } catch {
      fail("Something went wrong saving this draft. Try again.");
    }
  }
}
