import { PgDialect } from "drizzle-orm/pg-core";
import { beforeEach, describe, expect, it, vi } from "vitest";

const execute = vi.hoisted(() => vi.fn());
vi.mock("@/lib/db/client", () => ({ db: { execute } }));

const { listCalendarDrafts, listWaitingDrafts } = await import("@/lib/calendar/query");

function rendered(query: unknown) {
  return new PgDialect().sqlToQuery(query as Parameters<PgDialect["sqlToQuery"]>[0]);
}

beforeEach(() => execute.mockReset().mockResolvedValue({ rows: [] }));

describe("listCalendarDrafts", () => {
  it("filters on brand, the four statuses and the coalesced time", async () => {
    await listCalendarDrafts("brand-1", { from: new Date("2026-12-14T00:00:00Z"), to: new Date("2026-12-21T00:00:00Z") });
    const { sql, params } = rendered(execute.mock.calls[0][0]);
    expect(sql).toContain('"brand_id"');
    expect(sql).toContain("'scheduled', 'publishing', 'published', 'failed'");
    expect(sql).toContain('coalesce("published_at", "scheduled_at")');
    expect(params).toContain("brand-1");
  });
});

describe("listWaitingDrafts", () => {
  it("reads approved drafts of the brand", async () => {
    await listWaitingDrafts("brand-1");
    const { sql, params } = rendered(execute.mock.calls[0][0]);
    expect(sql).toContain('"status" = \'approved\'');
    expect(sql).toContain('"brand_id"');
    expect(params).toContain("brand-1");
  });
});
