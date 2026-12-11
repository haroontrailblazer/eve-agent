import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

describe("auth config", () => {
  it("disables Better Auth's update-user endpoint", () => {
    const source = readFileSync(new URL("./auth.ts", import.meta.url), "utf8");

    expect(source).toMatch(/disabledPaths:\s*\[[^\]]*"\/update-user"/);
  });
});
