export const LOCAL_WRITER_STORAGE_KEY = "harpy:local-writer";

export type LocalWriterPrefs = { model: string; useLocal: boolean | null; ready: boolean };

const DEFAULTS: LocalWriterPrefs = { model: "gemma4:e4b", useLocal: null, ready: false };

export function readPrefs(storage: Pick<Storage, "getItem">): LocalWriterPrefs {
  try {
    const raw = storage.getItem(LOCAL_WRITER_STORAGE_KEY);
    if (!raw) return { ...DEFAULTS };
    const p = JSON.parse(raw) as Record<string, unknown>;
    return {
      model: typeof p.model === "string" && p.model ? p.model : DEFAULTS.model,
      useLocal: typeof p.useLocal === "boolean" ? p.useLocal : null,
      ready: p.ready === true,
    };
  } catch {
    return { ...DEFAULTS };
  }
}

export function writePrefs(storage: Pick<Storage, "setItem">, prefs: LocalWriterPrefs): void {
  try {
    storage.setItem(LOCAL_WRITER_STORAGE_KEY, JSON.stringify(prefs));
  } catch {
    // Storage can be full or blocked. The choice just won't persist.
  }
}

export function defaultWriter(input: { isOwner: boolean; prefs: LocalWriterPrefs }): "cloud" | "local" {
  if (input.prefs.useLocal !== null) return input.prefs.useLocal ? "local" : "cloud";
  if (input.isOwner) return "cloud";
  return input.prefs.ready ? "local" : "cloud";
}
