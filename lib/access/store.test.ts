import { PgDialect } from "drizzle-orm/pg-core";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ execute: vi.fn() }));

vi.mock("@/lib/db/client", () => ({ db: { execute: mocks.execute } }));

const { countWaitingRequests, createAccessRow, findAccessStatus, listAccessRequests, setAccessStatus } =
  await import("@/lib/access/store");

function render(query: unknown) {
  return new PgDialect().sqlToQuery(query as Parameters<PgDialect["sqlToQuery"]>[0]);
}

beforeEach(() => mocks.execute.mockReset());

describe("access store", () => {
  it("finds no status when there is no row", async () => {
    mocks.execute.mockResolvedValueOnce({ rows: [] });
    expect(await findAccessStatus("u1")).toBeNull();
  });

  it("finds the stored status", async () => {
    mocks.execute.mockResolvedValueOnce({ rows: [{ status: "rejected" }] });
    expect(await findAccessStatus("u1")).toBe("rejected");
    const { sql, params } = render(mocks.execute.mock.calls[0][0]);
    expect(sql).toContain('from "user_access"');
    expect(sql).toContain('"user_id" = $');
    expect(params).toContain("u1");
  });

  it("creates a row and returns the stored status", async () => {
    mocks.execute.mockResolvedValueOnce({ rows: [{ status: "pending" }] });
    expect(await createAccessRow("u1", "pending")).toBe("pending");
    expect(mocks.execute).toHaveBeenCalledTimes(1);
    const { sql } = render(mocks.execute.mock.calls[0][0]);
    expect(sql).toContain('on conflict ("user_id") do nothing');
    expect(sql).toContain('returning "status"');
  });

  it("reads the winning row when two tabs insert at once", async () => {
    mocks.execute.mockResolvedValueOnce({ rows: [] }).mockResolvedValueOnce({ rows: [{ status: "rejected" }] });
    expect(await createAccessRow("u1", "pending")).toBe("rejected");
    expect(mocks.execute).toHaveBeenCalledTimes(2);
  });

  it("sets a status in one guarded update", async () => {
    mocks.execute.mockResolvedValueOnce({ rows: [{ user_id: "u2" }] });
    const ok = await setAccessStatus({
      userId: "u2",
      from: ["pending", "rejected"],
      to: "approved",
      decidedByUserId: "owner",
    });
    expect(ok).toBe(true);
    expect(mocks.execute).toHaveBeenCalledTimes(1);
    const { sql, params } = render(mocks.execute.mock.calls[0][0]);
    expect(sql).toContain('update "user_access"');
    expect(sql).toContain('"decided_at" = now()');
    expect(sql).toContain('"status" in (');
    expect(params).toEqual(expect.arrayContaining(["pending", "rejected", "approved", "owner", "u2"]));
  });

  it("returns false when the guard matches no row", async () => {
    mocks.execute.mockResolvedValueOnce({ rows: [] });
    expect(
      await setAccessStatus({ userId: "u2", from: ["pending"], to: "approved", decidedByUserId: "owner" }),
    ).toBe(false);
  });

  it("lists requests joined to the user", async () => {
    mocks.execute.mockResolvedValueOnce({
      rows: [
        {
          user_id: "u1",
          name: "Ada",
          email: "a@example.com",
          image: null,
          status: "pending",
          requested_at: new Date("2026-12-11T10:00:00Z"),
          decided_at: null,
        },
      ],
    });
    expect(await listAccessRequests()).toEqual([
      {
        userId: "u1",
        name: "Ada",
        email: "a@example.com",
        image: null,
        status: "pending",
        requestedAt: "2026-12-11T10:00:00.000Z",
        decidedAt: null,
      },
    ]);
    expect(render(mocks.execute.mock.calls[0][0]).sql).toContain('join "user"');
  });

  it("counts waiting requests excluding one user", async () => {
    mocks.execute.mockResolvedValueOnce({ rows: [{ count: "3" }] });
    expect(await countWaitingRequests("owner")).toBe(3);
    const { sql, params } = render(mocks.execute.mock.calls[0][0]);
    expect(sql).toContain("'pending'");
    expect(sql).toContain('"user_id" <> $');
    expect(params).toContain("owner");
  });
});
