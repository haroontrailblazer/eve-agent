export type ClientOs = "windows" | "mac" | "linux" | "other";

export function detectOs(userAgent: string): ClientOs {
  if (/android|iphone|ipad|ipod/i.test(userAgent)) return "other";
  if (/windows/i.test(userAgent)) return "windows";
  if (/macintosh|mac os x/i.test(userAgent)) return "mac";
  if (/linux|x11/i.test(userAgent)) return "linux";
  return "other";
}

export function originCommand(os: ClientOs, origin: string): { command: string; after: string } | null {
  if (os === "windows") {
    return {
      command: `setx OLLAMA_ORIGINS "${origin}"`,
      after: "Then quit Ollama from the system tray and open it again.",
    };
  }
  if (os === "mac") {
    return {
      command: `launchctl setenv OLLAMA_ORIGINS "${origin}"`,
      after: "Then quit Ollama and open it again. Run this again after you restart your Mac.",
    };
  }
  if (os === "linux") {
    return {
      command:
        "sudo mkdir -p /etc/systemd/system/ollama.service.d && " +
        `printf '[Service]\\nEnvironment="OLLAMA_ORIGINS=${origin}"\\n' | ` +
        "sudo tee /etc/systemd/system/ollama.service.d/harpy.conf && " +
        "sudo systemctl daemon-reload && sudo systemctl restart ollama",
      after: "This restarts Ollama with the new setting.",
    };
  }
  return null;
}

// Chrome's Local Network Access prompt (Chrome 142+). The permission name has
// changed between releases, so try both and treat a TypeError as unsupported.
export async function localNetworkPermission(): Promise<"granted" | "prompt" | "denied" | "unknown"> {
  const permissions = typeof navigator === "undefined" ? undefined : navigator.permissions;
  if (!permissions?.query) return "unknown";
  for (const name of ["loopback-network", "local-network-access"]) {
    try {
      const result = await permissions.query({ name } as unknown as PermissionDescriptor);
      const state = result.state as string;
      if (state === "granted" || state === "prompt" || state === "denied") return state;
      return "unknown";
    } catch (err) {
      if (err instanceof TypeError) continue;
      return "unknown";
    }
  }
  return "unknown";
}

export type LocalNetworkPermission = Awaited<ReturnType<typeof localNetworkPermission>>;

// Whether the Settings card may call Ollama when it opens. A call raises the
// browser's local network prompt when the permission isn't granted yet, and
// step 3 explains that prompt, so the card then waits for a button. When the
// browser can't say, the call goes ahead: there is no prompt to wait for.
export function checksOnLoad(permission: LocalNetworkPermission): boolean {
  return permission === "granted" || permission === "unknown";
}

const DEFAULT_MODEL_TAG = "gemma4:e4b";

export function recommendModel(deviceMemory: number | undefined): { tag: string; note: string | null } {
  if (deviceMemory !== undefined && deviceMemory < 8) {
    return {
      tag: DEFAULT_MODEL_TAG,
      note: "Your browser reports less than 8 GB of memory. The default model may not run on this computer.",
    };
  }
  return { tag: DEFAULT_MODEL_TAG, note: null };
}
