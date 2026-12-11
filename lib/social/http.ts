export type ProviderErrorKind = "auth" | "retryable" | "permanent" | "ambiguous";

const DETAIL_MAX = 140;

export class ProviderError extends Error {
  readonly kind: ProviderErrorKind;
  readonly status: number | null;
  readonly retryAfterMs: number | null;
  readonly detail: string;

  constructor(input: {
    readonly kind: ProviderErrorKind;
    readonly status: number | null;
    readonly detail: string;
    readonly retryAfterMs?: number | null;
  }) {
    const detail = input.detail.slice(0, DETAIL_MAX);
    super(`Provider ${input.kind} error${input.status === null ? "" : ` (${input.status})`}${detail ? `: ${detail}` : ""}`);
    this.name = "ProviderError";
    this.kind = input.kind;
    this.status = input.status;
    this.retryAfterMs = input.retryAfterMs ?? null;
    this.detail = detail;
  }
}

function asText(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function detailFrom(body: unknown): string {
  if (typeof body !== "object" || body === null) return "";
  const record = body as Record<string, unknown>;
  const error = record.error;
  const nested = typeof error === "object" && error !== null ? asText((error as Record<string, unknown>).message) : null;
  return (asText(record.detail) ?? nested ?? asText(error) ?? asText(record.message) ?? "").slice(0, DETAIL_MAX);
}

function retryAfterMs(headers: Headers): number | null {
  const raw = headers.get("retry-after");
  if (!raw) return null;
  const seconds = Number(raw);
  if (Number.isFinite(seconds) && seconds >= 0) return Math.round(seconds * 1000);
  const at = Date.parse(raw);
  return Number.isNaN(at) ? null : Math.max(0, at - Date.now());
}

// One JSON request. `write` marks a request that may have changed state at the
// provider, so a timeout or 5xx cannot be retried blindly ("ambiguous").
// `classify` lets a provider name the kind of an error response from its body
// (Meta's code 190, say); null falls through to the status rules below.
export async function requestJson(
  url: string,
  init: RequestInit & {
    readonly write?: boolean;
    readonly timeoutMs?: number;
    readonly fetch?: typeof fetch;
    readonly classify?: (status: number, body: unknown) => ProviderErrorKind | null;
  },
): Promise<{ readonly status: number; readonly headers: Headers; readonly body: unknown }> {
  const { write = false, timeoutMs, fetch: fetchImpl = fetch, classify, ...rest } = init;
  let response: Response;

  try {
    response = await fetchImpl(url, { ...rest, signal: AbortSignal.timeout(timeoutMs ?? 20_000) });
  } catch {
    throw new ProviderError({
      kind: write ? "ambiguous" : "retryable",
      status: null,
      detail: "The request timed out or the connection failed.",
    });
  }

  let body: unknown = null;
  try {
    const text = await response.text();
    body = text ? JSON.parse(text) : null;
  } catch {
    body = null;
  }

  if (response.status >= 200 && response.status < 300) {
    return { status: response.status, headers: response.headers, body };
  }

  const status = response.status;
  const detail = detailFrom(body);
  const retryAfter = retryAfterMs(response.headers);

  const classified = classify?.(status, body) ?? null;
  if (classified) throw new ProviderError({ kind: classified, status, detail, retryAfterMs: retryAfter });
  if (status === 401) throw new ProviderError({ kind: "auth", status, detail });
  if (status === 429 || status === 408) throw new ProviderError({ kind: "retryable", status, detail, retryAfterMs: retryAfter });
  if (status >= 500) {
    throw new ProviderError({ kind: write ? "ambiguous" : "retryable", status, detail, retryAfterMs: retryAfter });
  }
  throw new ProviderError({ kind: "permanent", status, detail });
}
