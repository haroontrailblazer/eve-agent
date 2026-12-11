import { describe, expect, it, vi } from "vitest";
import type { LocalSubmitResult, LocalWriterJob } from "./drafting";
import { runLocalJobs, type LocalJobState } from "./run";

const FAILURE = "Your local writer stopped responding. Check that Ollama is running, then try again.";
const job = (k: string): LocalWriterJob => ({ targetKey: k, label: k, message: `write ${k}`, schema: { type: "object" } }) as LocalWriterJob;

function setup(ask: never, submit: never, jobs: LocalWriterJob[]) {
  const updates: [string, LocalJobState][] = [];
  const run = runLocalJobs({
    system: "SYS",
    jobs,
    model: "m",
    ask,
    submit,
    onUpdate: (k, s) => updates.push([k, s]),
  });
  return { run, updates };
}
const phases = (u: [string, LocalJobState][], k: string) => u.filter(([t]) => t === k).map(([, s]) => s.phase);

describe("runLocalJobs", () => {
  it("runs one at a time and saves clean output", async () => {
    let active = 0;
    let max = 0;
    const ask = vi.fn(async (_input: { model: string; messages: unknown[]; format: unknown }) => {
      active++;
      max = Math.max(max, active);
      await Promise.resolve();
      active--;
      return { ok: true, data: { t: 1 }, raw: '{"t":1}' };
    });
    const submit = vi.fn(async (): Promise<LocalSubmitResult> => ({ ok: true, kind: "saved" }));
    const { run, updates } = setup(ask as never, submit as never, [job("a"), job("b")]);
    await run;
    expect(max).toBe(1);
    expect(phases(updates, "a")).toEqual(["waiting", "writing", "checking", "saved"]);
    expect(phases(updates, "b").at(-1)).toBe("saved");
    expect(ask.mock.calls[0][0]).toMatchObject({
      model: "m",
      messages: [{ role: "system", content: "SYS" }, { role: "user", content: "write a" }],
      format: { type: "object" },
    });
    expect(submit).toHaveBeenCalledWith(expect.objectContaining({ targetKey: "a" }), [{ t: 1 }]);
  });

  it("repairs once and submits both outputs", async () => {
    const ask = vi
      .fn()
      .mockResolvedValueOnce({ ok: true, data: { n: 1 }, raw: "RAW1" })
      .mockResolvedValueOnce({ ok: true, data: { n: 2 }, raw: "RAW2" });
    const submit = vi
      .fn()
      .mockResolvedValueOnce({ ok: true, kind: "repair", message: "FIX IT" })
      .mockResolvedValueOnce({ ok: true, kind: "saved" });
    const { run, updates } = setup(ask as never, submit as never, [job("a")]);
    await run;
    expect(ask.mock.calls[1][0].messages).toEqual([
      { role: "system", content: "SYS" },
      { role: "user", content: "write a" },
      { role: "assistant", content: "RAW1" },
      { role: "user", content: "FIX IT" },
    ]);
    expect(submit.mock.calls[1][1]).toEqual([{ n: 1 }, { n: 2 }]);
    expect(phases(updates, "a")).toEqual(["waiting", "writing", "checking", "repairing", "checking", "saved"]);
  });

  it("fails only the job whose Ollama call fails, with no submit, and continues", async () => {
    const ask = vi
      .fn()
      .mockResolvedValueOnce({ ok: false, message: FAILURE })
      .mockResolvedValueOnce({ ok: true, data: {}, raw: "{}" });
    const submit = vi.fn(async (): Promise<LocalSubmitResult> => ({ ok: true, kind: "saved" }));
    const { run, updates } = setup(ask as never, submit as never, [job("a"), job("b")]);
    await run;
    expect(updates.filter(([k]) => k === "a").at(-1)?.[1]).toEqual({ phase: "failed", message: FAILURE });
    expect(submit).toHaveBeenCalledTimes(1);
    expect(phases(updates, "b").at(-1)).toBe("saved");
  });

  it("shows the server's message on a refusal and continues", async () => {
    const ask = vi.fn(async () => ({ ok: true, data: {}, raw: "{}" }));
    const submit = vi
      .fn()
      .mockResolvedValueOnce({ ok: false, message: "That idea is gone." })
      .mockResolvedValueOnce({ ok: true, kind: "saved" });
    const { run, updates } = setup(ask as never, submit as never, [job("a"), job("b")]);
    await run;
    expect(updates.filter(([k]) => k === "a").at(-1)?.[1]).toEqual({ phase: "failed", message: "That idea is gone." });
    expect(phases(updates, "b").at(-1)).toBe("saved");
  });

  it("fails the job when the repair attempt is itself refused for repair again", async () => {
    const ask = vi.fn(async () => ({ ok: true, data: {}, raw: "{}" }));
    const submit = vi.fn(async (): Promise<LocalSubmitResult> => ({ ok: true, kind: "repair", message: "again" }));
    const { run, updates } = setup(ask as never, submit as never, [job("a")]);
    await run;
    expect(submit).toHaveBeenCalledTimes(2);
    expect(updates.at(-1)?.[1].phase).toBe("failed");
  });
});
