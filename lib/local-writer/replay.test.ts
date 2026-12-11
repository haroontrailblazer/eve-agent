import { describe, expect, it } from "vitest";
import { replayConversation } from "@/lib/local-writer/replay";

const x = { kind: "post", platform: "x" } as const;

describe("replayConversation", () => {
  it("answers { ok: true, data } in order and records every asked message", async () => {
    const replay = replayConversation([{ n: 1 }, { n: 2 }]);
    expect(await replay.ask("first", x)).toEqual({ ok: true, data: { n: 1 } });
    expect(await replay.ask("second", x)).toEqual({ ok: true, data: { n: 2 } });
    expect(replay.asked).toEqual(["first", "second"]);
    expect(replay.exhausted).toBe(false);
  });

  it("returns { ok: false } past the end and sets exhausted", async () => {
    const replay = replayConversation([{ n: 1 }]);
    await replay.ask("first", x);
    expect(replay.exhausted).toBe(false);
    expect(await replay.ask("repair", x)).toMatchObject({ ok: false });
    expect(replay.exhausted).toBe(true);
    expect(replay.asked).toEqual(["first", "repair"]);
  });

  it("is exhausted at once with no outputs", async () => {
    const replay = replayConversation([]);
    expect(await replay.ask("first", x)).toMatchObject({ ok: false });
    expect(replay.exhausted).toBe(true);
  });
});
