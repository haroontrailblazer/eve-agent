import { PgDialect } from "drizzle-orm/pg-core";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ execute: vi.fn() }));

vi.mock("@/lib/db/client", () => ({ db: { execute: mocks.execute } }));

const { claimSlackThread, findSlackThreadBrand } = await import("@/lib/db/slack-threads");

function render(query: unknown) {
  return new PgDialect().sqlToQuery(query as Parameters<PgDialect["sqlToQuery"]>[0]);
}

beforeEach(() => mocks.execute.mockReset());

describe("slack thread store", () => {
  it("finds no brand when there is no row", async () => {
    mocks.execute.mockResolvedValueOnce({ rows: [] });
    expect(await findSlackThreadBrand("C1:1.1")).toBeNull();
  });

  it("finds the stored brand", async () => {
    mocks.execute.mockResolvedValueOnce({ rows: [{ brand_id: "b1" }] });
    expect(await findSlackThreadBrand("C1:1.1")).toBe("b1");
    const { sql, params } = render(mocks.execute.mock.calls[0][0]);
    expect(sql).toContain('from "slack_thread"');
    expect(params).toContain("C1:1.1");
  });

  it("claims a new thread in one statement", async () => {
    mocks.execute.mockResolvedValueOnce({ rows: [{ brand_id: "b1" }] });
    expect(await claimSlackThread("C1:1.1", "b1")).toBe("b1");
    expect(mocks.execute).toHaveBeenCalledTimes(1);
    const { sql, params } = render(mocks.execute.mock.calls[0][0]);
    expect(sql).toContain('insert into "slack_thread"');
    expect(sql).toContain('on conflict ("thread_key") do nothing');
    expect(sql).toContain('returning "brand_id"');
    expect(params).toEqual(["C1:1.1", "b1"]);
  });

  it("reads the winning row when another turn claimed first", async () => {
    mocks.execute.mockResolvedValueOnce({ rows: [] }).mockResolvedValueOnce({ rows: [{ brand_id: "b-owner" }] });
    expect(await claimSlackThread("C1:1.1", "b1")).toBe("b-owner");
    expect(mocks.execute).toHaveBeenCalledTimes(2);
  });
});
