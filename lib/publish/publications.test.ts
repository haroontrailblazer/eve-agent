import { PgDialect } from "drizzle-orm/pg-core";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ execute: vi.fn() }));

vi.mock("@/lib/db/client", () => ({ db: { execute: mocks.execute } }));

const { beginAttempt, countSentSince, finishPublication, openPublication, recordPart, setPendingRef } = await import(
  "@/lib/publish/publications"
);

const STARTED = "2026-12-11T09:58:00.000Z";

function render(query: unknown) {
  return new PgDialect().sqlToQuery(query as Parameters<PgDialect["sqlToQuery"]>[0]);
}

function query(index: number) {
  return render(mocks.execute.mock.calls[index]?.[0]);
}

function lastQuery() {
  return render(mocks.execute.mock.calls.at(-1)?.[0]);
}

beforeEach(() => {
  mocks.execute.mockReset();
  mocks.execute.mockResolvedValue({ rows: [] });
});

describe("openPublication", () => {
  it("inserts on conflict do nothing, keyed by draft and revision, then selects the row", async () => {
    mocks.execute.mockResolvedValueOnce({ rows: [] }).mockResolvedValueOnce({
      rows: [
        {
          id: "p1",
          status: "sending",
          parts: JSON.stringify([
            { index: 1, postId: "t1", url: null },
            { index: 0, postId: "t0", url: "https://x.com/me/status/t0" },
          ]),
          pending_ref: null,
          attempts: "0",
          started_at: STARTED,
        },
      ],
    });
    const record = await openPublication({ brandId: "b1", draftId: "d1", revision: 3, platform: "x" });

    const insert = query(0);
    expect(insert.sql).toContain('insert into "post_publication"');
    expect(insert.sql).toContain('on conflict ("idempotency_key") do nothing');
    expect(insert.params).toContain("d1:3");
    expect(insert.params).toContain("b1");

    const select = query(1);
    expect(select.sql).toContain('"idempotency_key" = $1');
    expect(select.sql).toContain('"brand_id" = $2');
    expect(select.params).toEqual(["d1:3", "b1"]);

    expect(record).toEqual({
      id: "p1",
      status: "sending",
      parts: [
        { index: 0, postId: "t0", url: "https://x.com/me/status/t0" },
        { index: 1, postId: "t1", url: null },
      ],
      pendingRef: null,
      attempts: 0,
      startedAt: new Date(STARTED),
    });
  });

  it("throws when the row can't be read back", async () => {
    await expect(openPublication({ brandId: "b1", draftId: "d1", revision: 3, platform: "x" })).rejects.toThrow();
  });
});

describe("beginAttempt", () => {
  it("marks the row sending, counts the attempt and returns the count", async () => {
    mocks.execute.mockResolvedValue({ rows: [{ attempts: 2 }] });
    expect(await beginAttempt("p1")).toBe(2);
    const q = lastQuery();
    expect(q.sql).toContain(`"status" = 'sending'`);
    expect(q.sql).toContain('"attempts" = "attempts" + 1');
    expect(q.sql).toContain(`"status" <> 'sent'`);
  });

  it("refuses to begin a send on a publication that is already sent", async () => {
    await expect(beginAttempt("p1")).rejects.toThrow();
  });
});

describe("setPendingRef", () => {
  it("stores the provider's reference", async () => {
    await setPendingRef("p1", "c1");
    const q = lastQuery();
    expect(q.sql).toContain('"pending_ref" = $1');
    expect(q.params).toEqual(["c1", "p1"]);
  });
});

describe("recordPart", () => {
  it("appends the part only when its index isn't there, clears pending_ref and resets attempts", async () => {
    await recordPart("p1", { index: 1, postId: "t1", url: "https://x.com/me/status/t1" });
    const q = lastQuery();
    expect(q.sql).toContain('"parts" = "parts" || $1::jsonb');
    expect(q.sql).toContain('where "id" = $2 and not ("parts" @> $3::jsonb)');
    expect(q.sql).toContain('"pending_ref" = null');
    expect(q.sql).toContain('"attempts" = 0');
    expect(q.params[0]).toBe(JSON.stringify([{ index: 1, postId: "t1", url: "https://x.com/me/status/t1" }]));
    expect(q.params[1]).toBe("p1");
    expect(q.params[2]).toBe(JSON.stringify([{ index: 1 }]));
  });
});

describe("finishPublication", () => {
  it("sets the final status and error but never overwrites a sent row", async () => {
    await finishPublication("p1", "ambiguous", "timed out");
    const q = lastQuery();
    expect(q.sql).toContain('"status" = $1');
    expect(q.sql).toContain('"finished_at" = now()');
    expect(q.sql).toContain(`"status" <> 'sent'`);
    expect(q.params).toEqual(["ambiguous", "timed out", false, "p1"]);
  });

  it("can reset the attempt count, so a Retry gets a fresh budget", async () => {
    await finishPublication("p1", "failed", "X said: no", { resetAttempts: true });
    const q = lastQuery();
    expect(q.sql).toContain('"attempts" = case when $3 then 0 else "attempts" end');
    expect(q.params).toEqual(["failed", "X said: no", true, "p1"]);
  });
});

describe("countSentSince", () => {
  it("counts the brand's sent publications since a time", async () => {
    mocks.execute.mockResolvedValue({ rows: [{ count: "25" }] });
    const since = new Date("2026-12-10T10:00:00.000Z");
    expect(await countSentSince("b1", since)).toBe(25);
    const q = lastQuery();
    expect(q.sql).toContain('"brand_id" = $1');
    expect(q.sql).toContain(`"status" = 'sent'`);
    expect(q.params).toEqual(["b1", since.toISOString()]);
  });
});
