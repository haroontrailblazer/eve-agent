import { describe, expect, it } from "vitest";
import { LOCAL_MODELS } from "./models";

describe("LOCAL_MODELS", () => {
  it("has one default, gemma4:e4b", () => {
    const defaults = LOCAL_MODELS.filter((m) => m.isDefault);
    expect(defaults.map((m) => m.tag)).toEqual(["gemma4:e4b"]);
    expect(LOCAL_MODELS.map((m) => m.tag)).toEqual(["gemma4:e4b", "gemma4:12b"]);
  });
});
