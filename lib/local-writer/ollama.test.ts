import { afterEach, describe, expect, it, vi } from "vitest";
import { chatLocal, checkLocalWriter, pullModel, statusLine } from "./ollama";

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

const FAILURE = "Your local writer stopped responding. Check that Ollama is running, then try again.";

afterEach(() => vi.useRealTimers());

describe("checkLocalWriter", () => {
  it("is unreachable when /api/version rejects", async () => {
    const f = vi.fn().mockRejectedValue(new TypeError("fetch failed"));
    expect(await checkLocalWriter("gemma4:e4b", f)).toEqual({ state: "unreachable" });
  });
  it("is no_model when no tag matches", async () => {
    const f = vi.fn(async (url: string) =>
      url.endsWith("/api/version") ? json({ version: "0.9.0" }) : json({ models: [{ name: "gemma4:e4b-q4" }] }),
    );
    expect(await checkLocalWriter("gemma4:e4b", f as never)).toEqual({ state: "no_model", version: "0.9.0" });
  });
  it("is ready on an exact name match", async () => {
    const f = vi.fn(async (url: string) =>
      url.endsWith("/api/version") ? json({ version: "0.9.0" }) : json({ models: [{ name: "gemma4:e4b" }] }),
    );
    expect(await checkLocalWriter("gemma4:e4b", f as never)).toEqual({
      state: "ready",
      version: "0.9.0",
      model: "gemma4:e4b",
    });
    expect(f.mock.calls[0][0]).toBe("http://localhost:11434/api/version");
  });

  // Like fetch: settles only when its signal aborts.
  const hang = (_url: string, init?: RequestInit) =>
    new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")), { once: true });
    });

  it("gives each call 5 seconds, so a hung Ollama reads as unreachable", async () => {
    const timeout = new AbortController();
    const spy = vi.spyOn(AbortSignal, "timeout").mockReturnValue(timeout.signal);
    const f = vi.fn(hang);

    try {
      const check = checkLocalWriter("gemma4:e4b", f as never);
      await vi.waitFor(() => expect(f).toHaveBeenCalledTimes(1));
      timeout.abort();

      expect(await check).toEqual({ state: "unreachable" });
      expect(spy).toHaveBeenCalledWith(5000);
    } finally {
      spy.mockRestore();
    }
  });

  it("reads a hung model list as no_model", async () => {
    const timeout = new AbortController();
    const spy = vi.spyOn(AbortSignal, "timeout").mockReturnValue(timeout.signal);
    const f = vi.fn((url: string, init?: RequestInit) =>
      url.endsWith("/api/version") ? Promise.resolve(json({ version: "0.9.0" })) : hang(url, init),
    );

    try {
      const check = checkLocalWriter("gemma4:e4b", f as never);
      await vi.waitFor(() => expect(f).toHaveBeenCalledTimes(2));
      timeout.abort();

      expect(await check).toEqual({ state: "no_model", version: "0.9.0" });
    } finally {
      spy.mockRestore();
    }
  });

  it("stops when the caller's signal aborts", async () => {
    const caller = new AbortController();
    caller.abort();
    const f = vi.fn(async (_url: string, init?: RequestInit) => {
      if (init?.signal?.aborted) throw new DOMException("aborted", "AbortError");
      return json({ version: "0.9.0" });
    });

    expect(await checkLocalWriter("gemma4:e4b", f as never, caller.signal)).toEqual({ state: "unreachable" });
  });
});

describe("statusLine", () => {
  it("gives the three exact lines", () => {
    expect(statusLine({ state: "unreachable" })).toBe("Ollama isn't running, or harpy can't reach it.");
    expect(statusLine({ state: "no_model", version: "1" })).toBe("Connected. The model isn't downloaded yet.");
    expect(statusLine({ state: "ready", version: "1", model: "gemma4:e4b" })).toBe("Ready: Gemma 4 E4B.");
  });
});

function ndjson(chunks: string[]): Response {
  const enc = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    start(c) {
      for (const ch of chunks) c.enqueue(enc.encode(ch));
      c.close();
    },
  });
  return new Response(stream, { status: 200 });
}

describe("pullModel", () => {
  it("parses lines split across chunks and reports progress", async () => {
    const f = vi.fn(async () =>
      ndjson([
        '{"status":"pulling manifest"}\n{"status":"pulling abc","total":100,',
        '"completed":40}\n{"status":"pulling abc","total":100,"completed":100}\n',
        '{"status":"success"}',
      ]),
    );
    const seen: { status: string; completed: number; total: number }[] = [];
    await pullModel("gemma4:e4b", (p) => seen.push(p), { fetchImpl: f as never });
    expect(seen[0]).toEqual({ status: "pulling manifest", completed: 0, total: 0 });
    expect(seen[1]).toEqual({ status: "pulling abc", completed: 40, total: 100 });
    expect(seen.at(-1)?.status).toBe("success");
    const [url, init] = f.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("http://localhost:11434/api/pull");
    expect(JSON.parse(init.body as string)).toEqual({ model: "gemma4:e4b", stream: true });
  });
  it("rejects on an error line", async () => {
    const f = vi.fn(async () => ndjson(['{"status":"pulling manifest"}\n{"error":"pull model manifest: file does not exist"}\n']));
    await expect(pullModel("x", () => {}, { fetchImpl: f as never })).rejects.toThrow("file does not exist");
  });
  it("rejects when the stream ends without success", async () => {
    const f = vi.fn(async () => ndjson(['{"status":"pulling manifest"}\n']));
    await expect(pullModel("x", () => {}, { fetchImpl: f as never })).rejects.toThrow();
  });
});

describe("chatLocal", () => {
  const input = {
    model: "gemma4:e4b",
    messages: [{ role: "user" as const, content: "hi" }],
    format: { type: "object" },
  };
  it("posts the chat body and parses the content", async () => {
    const f = vi.fn(async () => json({ message: { role: "assistant", content: '{"a":1}' }, done: true }));
    const r = await chatLocal(input, f as never);
    expect(r).toEqual({ ok: true, data: { a: 1 }, raw: '{"a":1}' });
    const [url, init] = f.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("http://localhost:11434/api/chat");
    expect(JSON.parse(init.body as string)).toEqual({ ...input, stream: false });
  });
  it("returns the failure copy on a network error", async () => {
    const f = vi.fn().mockRejectedValue(new TypeError("fetch failed"));
    expect(await chatLocal(input, f)).toEqual({ ok: false, message: FAILURE });
  });
  it("returns the failure copy on a non-2xx answer", async () => {
    const f = vi.fn(async () => json({ error: "boom" }, 500));
    expect(await chatLocal(input, f as never)).toEqual({ ok: false, message: FAILURE });
  });
  it("returns the wrong-shape message on non-JSON content", async () => {
    const f = vi.fn(async () => json({ message: { role: "assistant", content: "not json" }, done: true }));
    expect(await chatLocal(input, f as never)).toEqual({ ok: false, message: "The writer returned the wrong shape." });
  });
  it("returns the failure copy after 180 seconds", async () => {
    vi.useFakeTimers();
    const f = vi.fn(
      (_url: string, init: RequestInit) =>
        new Promise((_res, rej) => {
          init.signal?.addEventListener("abort", () => rej(new DOMException("aborted", "AbortError")));
        }),
    );
    const p = chatLocal(input, f as never);
    await vi.advanceTimersByTimeAsync(180_000);
    expect(await p).toEqual({ ok: false, message: FAILURE });
  });
});
