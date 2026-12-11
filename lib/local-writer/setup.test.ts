import { afterEach, describe, expect, it, vi } from "vitest";
import { checksOnLoad, detectOs, localNetworkPermission, originCommand, recommendModel } from "./setup";

const O = "https://eve-harpy.vercel.app";

describe("detectOs", () => {
  it("reads common user agents", () => {
    expect(detectOs("Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/142")).toBe("windows");
    expect(detectOs("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Chrome/142")).toBe("mac");
    expect(detectOs("Mozilla/5.0 (X11; Linux x86_64) Chrome/142")).toBe("linux");
    expect(detectOs("Mozilla/5.0 (Linux; Android 14; Pixel 8) Chrome/142 Mobile")).toBe("other");
    expect(detectOs("Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Safari")).toBe("other");
    expect(detectOs("Mozilla/5.0 (iPad; CPU OS 18_0 like Mac OS X) Safari")).toBe("other");
  });
});

describe("originCommand", () => {
  it("gives the exact commands", () => {
    expect(originCommand("windows", O)).toEqual({
      command: `setx OLLAMA_ORIGINS "${O}"`,
      after: "Then quit Ollama from the system tray and open it again.",
    });
    expect(originCommand("mac", O)).toEqual({
      command: `launchctl setenv OLLAMA_ORIGINS "${O}"`,
      after: "Then quit Ollama and open it again. Run this again after you restart your Mac.",
    });
    expect(originCommand("linux", O)).toEqual({
      command:
        "sudo mkdir -p /etc/systemd/system/ollama.service.d && printf '[Service]\\nEnvironment=\"OLLAMA_ORIGINS=" +
        O +
        "\"\\n' | sudo tee /etc/systemd/system/ollama.service.d/harpy.conf && sudo systemctl daemon-reload && sudo systemctl restart ollama",
      after: "This restarts Ollama with the new setting.",
    });
    expect(originCommand("other", O)).toBeNull();
  });
});

describe("recommendModel", () => {
  it("recommends the default", () => {
    expect(recommendModel(8)).toEqual({ tag: "gemma4:e4b", note: null });
    expect(recommendModel(undefined)).toEqual({ tag: "gemma4:e4b", note: null });
    expect(recommendModel(4)).toEqual({
      tag: "gemma4:e4b",
      note: "Your browser reports less than 8 GB of memory. The default model may not run on this computer.",
    });
  });
});

describe("localNetworkPermission", () => {
  afterEach(() => vi.unstubAllGlobals());
  it("is unknown without a permissions API", async () => {
    vi.stubGlobal("navigator", {});
    expect(await localNetworkPermission()).toBe("unknown");
  });
  it("tries loopback-network first", async () => {
    const query = vi.fn(async () => ({ state: "prompt" }));
    vi.stubGlobal("navigator", { permissions: { query } });
    expect(await localNetworkPermission()).toBe("prompt");
    expect(query).toHaveBeenCalledWith({ name: "loopback-network" });
  });
  it("falls back to local-network-access on a TypeError", async () => {
    const query = vi.fn(async ({ name }: { name: string }) => {
      if (name === "loopback-network") throw new TypeError("bad name");
      return { state: "granted" };
    });
    vi.stubGlobal("navigator", { permissions: { query } });
    expect(await localNetworkPermission()).toBe("granted");
  });
  it("is unknown when both names are unsupported", async () => {
    const query = vi.fn(async () => {
      throw new TypeError("bad name");
    });
    vi.stubGlobal("navigator", { permissions: { query } });
    expect(await localNetworkPermission()).toBe("unknown");
  });
});

describe("checksOnLoad", () => {
  it("checks on load only when the browser won't ask, so its prompt follows step 3", () => {
    expect(checksOnLoad("granted")).toBe(true);
    expect(checksOnLoad("unknown")).toBe(true);
    expect(checksOnLoad("prompt")).toBe(false);
    expect(checksOnLoad("denied")).toBe(false);
  });
});
