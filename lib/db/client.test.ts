import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";

const query = vi.hoisted(() => vi.fn());

vi.mock("@neondatabase/serverless", () => ({ neon: () => ({ query }) }));

import { isDatabaseSchemaReady, REQUIRED_TABLES } from "@/lib/db/client";

const MIGRATIONS_DIR = join(process.cwd(), "lib", "db", "migrations");

// The harpy-v2 migrations start at 0006. The deploy runs the new build first
// and migrates right after, so the build must refuse to run until all of them
// have been applied (docs/setup-and-deploy.md).
const FIRST_HARPY_V2_MIGRATION = 6;

function tablesCreatedFrom(firstMigration: number): string[] {
  return readdirSync(MIGRATIONS_DIR)
    .filter((file) => /^\d{4}_.*\.sql$/.test(file))
    .filter((file) => Number(file.slice(0, 4)) >= firstMigration)
    .flatMap((file) =>
      [...readFileSync(join(MIGRATIONS_DIR, file), "utf8").matchAll(/CREATE TABLE "([^"]+)"/g)].map(
        (match) => match[1]!,
      ),
    );
}

describe("REQUIRED_TABLES", () => {
  it("gates on every table the harpy-v2 migrations create", () => {
    const created = tablesCreatedFrom(FIRST_HARPY_V2_MIGRATION);

    expect(created).toContain("media_asset");
    expect([...REQUIRED_TABLES]).toEqual(expect.arrayContaining(created));
  });

  it("includes the tables chat cannot run without", () => {
    expect(REQUIRED_TABLES).toEqual(expect.arrayContaining(["chat", "chat_event", "user"]));
  });

  it("checks the publishing tables with to_regclass", async () => {
    vi.stubEnv("DATABASE_URL", "postgres://test");
    query.mockResolvedValue([{ ready: true }]);

    await expect(isDatabaseSchemaReady()).resolves.toBe(true);

    const text = query.mock.calls[0]![0] as string;
    for (const table of ["scheduled_job", "social_account", "post_publication"]) {
      expect(text).toContain(`to_regclass('public."${table}"')`);
    }
    vi.unstubAllEnvs();
  });
});
