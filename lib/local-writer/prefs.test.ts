import { describe, expect, it } from "vitest";
import { defaultWriter, LOCAL_WRITER_STORAGE_KEY, readPrefs, writePrefs } from "./prefs";

const base = { model: "gemma4:e4b", useLocal: null, ready: false };

describe("prefs storage", () => {
  it("round-trips", () => {
    const store = new Map<string, string>();
    const prefs = { model: "gemma4:12b", useLocal: true, ready: true };
    writePrefs({ setItem: (k, v) => void store.set(k, v) }, prefs);
    expect(store.has(LOCAL_WRITER_STORAGE_KEY)).toBe(true);
    expect(readPrefs({ getItem: (k) => store.get(k) ?? null })).toEqual(prefs);
  });
  it("falls back to defaults on nothing, junk or wrong types", () => {
    expect(readPrefs({ getItem: () => null })).toEqual(base);
    expect(readPrefs({ getItem: () => "{nope" })).toEqual(base);
    expect(readPrefs({ getItem: () => JSON.stringify({ model: 5, useLocal: "x", ready: 1 }) })).toEqual(base);
  });
  it("does not throw when storage throws", () => {
    expect(readPrefs({ getItem: () => { throw new Error("denied"); } })).toEqual(base);
    expect(() => writePrefs({ setItem: () => { throw new Error("full"); } }, base)).not.toThrow();
  });
});

describe("defaultWriter", () => {
  it("lets an explicit choice win", () => {
    expect(defaultWriter({ isOwner: true, prefs: { ...base, useLocal: true } })).toBe("local");
    expect(defaultWriter({ isOwner: false, prefs: { ...base, useLocal: false, ready: true } })).toBe("cloud");
  });
  it("gives the owner cloud", () => {
    expect(defaultWriter({ isOwner: true, prefs: { ...base, ready: true } })).toBe("cloud");
  });
  it("gives a non-owner local only when ready", () => {
    expect(defaultWriter({ isOwner: false, prefs: { ...base, ready: true } })).toBe("local");
    expect(defaultWriter({ isOwner: false, prefs: base })).toBe("cloud");
  });
});
