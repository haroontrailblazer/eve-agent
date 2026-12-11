import { LOCAL_MODELS } from "./models";

export const OLLAMA_ORIGIN = "http://localhost:11434";
export const LOCAL_CALL_TIMEOUT_MS = 180_000;
export const LOCAL_FAILURE_MESSAGE =
  "Your local writer stopped responding. Check that Ollama is running, then try again.";
const WRONG_SHAPE_MESSAGE = "The writer returned the wrong shape.";

export type LocalWriterStatus =
  | { state: "unreachable" }
  | { state: "no_model"; version: string }
  | { state: "ready"; version: string; model: string };

export const LOCAL_CHECK_TIMEOUT_MS = 5_000;

// Each status call gets 5 seconds, so an Ollama that accepts the connection
// and never answers reads as unreachable instead of checking for good.
function checkSignal(signal: AbortSignal | undefined): AbortSignal {
  const timeout = AbortSignal.timeout(LOCAL_CHECK_TIMEOUT_MS);
  return signal ? AbortSignal.any([signal, timeout]) : timeout;
}

export async function checkLocalWriter(
  model: string,
  fetchImpl: typeof fetch = fetch,
  signal?: AbortSignal,
): Promise<LocalWriterStatus> {
  let version: string;
  try {
    const res = await fetchImpl(`${OLLAMA_ORIGIN}/api/version`, { signal: checkSignal(signal) });
    if (!res.ok) return { state: "unreachable" };
    const body = (await res.json()) as { version?: unknown };
    if (typeof body.version !== "string") return { state: "unreachable" };
    version = body.version;
  } catch {
    return { state: "unreachable" };
  }
  try {
    const res = await fetchImpl(`${OLLAMA_ORIGIN}/api/tags`, { signal: checkSignal(signal) });
    if (!res.ok) return { state: "no_model", version };
    const body = (await res.json()) as { models?: { name?: unknown }[] };
    const found = (body.models ?? []).some((m) => m.name === model);
    return found ? { state: "ready", version, model } : { state: "no_model", version };
  } catch {
    return { state: "no_model", version };
  }
}

export function statusLine(status: LocalWriterStatus): string {
  if (status.state === "unreachable") return "Ollama isn't running, or harpy can't reach it.";
  if (status.state === "no_model") return "Connected. The model isn't downloaded yet.";
  const label = LOCAL_MODELS.find((m) => m.tag === status.model)?.label ?? status.model;
  return `Ready: ${label}.`;
}

export async function pullModel(
  model: string,
  onProgress: (p: { status: string; completed: number; total: number }) => void,
  options: { signal?: AbortSignal; fetchImpl?: typeof fetch } = {},
): Promise<void> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const res = await fetchImpl(`${OLLAMA_ORIGIN}/api/pull`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ model, stream: true }),
    signal: options.signal,
  });
  if (!res.ok || !res.body) throw new Error(`Ollama could not start the download (${res.status}).`);

  let succeeded = false;
  const handle = (line: string) => {
    if (!line.trim()) return;
    const msg = JSON.parse(line) as { status?: string; error?: string; completed?: number; total?: number };
    if (msg.error) throw new Error(msg.error);
    const status = msg.status ?? "";
    if (status === "success") succeeded = true;
    onProgress({ status, completed: msg.completed ?? 0, total: msg.total ?? 0 });
  };

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let nl = buffer.indexOf("\n");
    while (nl >= 0) {
      handle(buffer.slice(0, nl));
      buffer = buffer.slice(nl + 1);
      nl = buffer.indexOf("\n");
    }
  }
  buffer += decoder.decode();
  handle(buffer);
  if (!succeeded) throw new Error("The download stopped before it finished.");
}

export type LocalMessage = { role: "system" | "user" | "assistant"; content: string };

export async function chatLocal(
  input: {
    model: string;
    messages: readonly LocalMessage[];
    format: Record<string, unknown>;
    signal?: AbortSignal;
  },
  fetchImpl: typeof fetch = fetch,
): Promise<{ ok: true; data: unknown; raw: string } | { ok: false; message: string }> {
  const failure = { ok: false as const, message: LOCAL_FAILURE_MESSAGE };
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), LOCAL_CALL_TIMEOUT_MS);
  const onOuterAbort = () => controller.abort();
  if (input.signal?.aborted) controller.abort();
  else input.signal?.addEventListener("abort", onOuterAbort);
  try {
    const res = await fetchImpl(`${OLLAMA_ORIGIN}/api/chat`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        model: input.model,
        messages: input.messages,
        format: input.format,
        stream: false,
      }),
      signal: controller.signal,
    });
    if (!res.ok) return failure;
    const body = (await res.json()) as { message?: { content?: unknown } };
    const raw = body.message?.content;
    if (typeof raw !== "string") return { ok: false, message: WRONG_SHAPE_MESSAGE };
    try {
      return { ok: true, data: JSON.parse(raw) as unknown, raw };
    } catch {
      return { ok: false, message: WRONG_SHAPE_MESSAGE };
    }
  } catch {
    return failure;
  } finally {
    clearTimeout(timer);
    input.signal?.removeEventListener("abort", onOuterAbort);
  }
}
