"use client";

import { CheckIcon, CopyIcon } from "lucide-react";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Switch } from "@/components/ui/switch";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { LOCAL_MODELS } from "@/lib/local-writer/models";
import {
  checkLocalWriter,
  chatLocal,
  pullModel,
  statusLine,
  type LocalWriterStatus,
} from "@/lib/local-writer/ollama";
import { readPrefs, writePrefs, type LocalWriterPrefs } from "@/lib/local-writer/prefs";
import {
  checksOnLoad,
  detectOs,
  localNetworkPermission,
  originCommand,
  recommendModel,
  type ClientOs,
} from "@/lib/local-writer/setup";

const DEFAULT_PREFS: LocalWriterPrefs = { model: "gemma4:e4b", useLocal: null, ready: false };
const NOT_CHECKED = "Not checked yet.";

const TEST_FORMAT = {
  type: "object",
  properties: { post: { type: "string" } },
  required: ["post"],
};

const NEEDS = [
  "Windows 10 or 11, macOS 12 or later, or Linux.",
  "8 GB of RAM for the default model, or 16 GB for the better one.",
  "8 GB of free disk for the default model, or 10 GB for the better one.",
  "Chrome or Edge 142 or later, or Firefox. Not Safari.",
  "A graphics card isn't needed, but drafts are faster with one.",
];

export function LocalWriterCard() {
  const [prefs, setPrefs] = useState<LocalWriterPrefs>(DEFAULT_PREFS);
  const [os, setOs] = useState<ClientOs | null>(null);
  const [origin, setOrigin] = useState("");
  const [status, setStatus] = useState<LocalWriterStatus | null>(null);
  // True from the start: the card asks the browser before it checks.
  const [checking, setChecking] = useState(true);
  const [permission, setPermission] = useState<string>("unknown");
  const [recommendNote, setRecommendNote] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [progress, setProgress] = useState<{ completed: number; total: number } | null>(null);
  const [pulling, setPulling] = useState(false);
  const pullAbort = useRef<AbortController | null>(null);
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<{ post: string; seconds: number } | null>(null);
  const prefsRef = useRef(prefs);
  const mounted = useRef(false);
  const checkSeq = useRef(0);
  const testAbort = useRef<AbortController | null>(null);
  const copyTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const savePrefs = useCallback((next: LocalWriterPrefs) => {
    prefsRef.current = next;
    setPrefs(next);
    writePrefs(window.localStorage, next);
  }, []);

  const refresh = useCallback(
    async (model?: string) => {
      const seq = ++checkSeq.current;
      const tag = model ?? prefsRef.current.model;
      setChecking(true);
      const next = await checkLocalWriter(tag);
      const nextPermission = await localNetworkPermission();
      // Drop the result if the card is gone, a newer check started, or the
      // person switched models while this one was out.
      if (!mounted.current || seq !== checkSeq.current || tag !== prefsRef.current.model) return;
      setStatus(next);
      setPermission(nextPermission);
      const ready = next.state === "ready";
      if (prefsRef.current.ready !== ready) savePrefs({ ...prefsRef.current, ready });
      setChecking(false);
    },
    [savePrefs],
  );

  useEffect(() => {
    mounted.current = true;
    const stored = readPrefs(window.localStorage);
    prefsRef.current = stored;
    setPrefs(stored);
    setOs(detectOs(navigator.userAgent));
    setOrigin(window.location.origin);
    const memory = (navigator as Navigator & { deviceMemory?: number }).deviceMemory;
    setRecommendNote(recommendModel(memory).note);
    // Calling Ollama raises the browser's local network prompt when the
    // permission isn't granted yet. Step 3 explains it, so the card waits for
    // a button then.
    void (async () => {
      const seq = checkSeq.current;
      const initial = await localNetworkPermission();
      if (!mounted.current || seq !== checkSeq.current) return;
      setPermission(initial);
      if (checksOnLoad(initial)) void refresh(stored.model);
      else setChecking(false);
    })();
    return () => {
      mounted.current = false;
      pullAbort.current?.abort();
      testAbort.current?.abort();
      if (copyTimer.current) clearTimeout(copyTimer.current);
    };
  }, [refresh]);

  const command = os && origin ? originCommand(os, origin) : null;

  async function copyCommand() {
    if (!command) return;
    try {
      await navigator.clipboard.writeText(command.command);
      setCopied(true);
      if (copyTimer.current) clearTimeout(copyTimer.current);
      copyTimer.current = setTimeout(() => setCopied(false), 2000);
    } catch {
      toast.error("Could not copy. Select the command and copy it.");
    }
  }

  async function download() {
    if (pulling) return;
    const controller = new AbortController();
    pullAbort.current = controller;
    setPulling(true);
    setProgress({ completed: 0, total: 0 });
    try {
      await pullModel(
        prefs.model,
        (p) => {
          if (mounted.current) setProgress({ completed: p.completed, total: p.total });
        },
        { signal: controller.signal },
      );
      if (mounted.current) toast.success("Model downloaded");
    } catch (err) {
      if (!controller.signal.aborted && mounted.current) {
        toast.error(err instanceof Error ? err.message : "The download failed.");
      }
    } finally {
      pullAbort.current = null;
      if (mounted.current) {
        setPulling(false);
        setProgress(null);
        await refresh();
      }
    }
  }

  async function runTest() {
    if (testing) return;
    const controller = new AbortController();
    testAbort.current = controller;
    setTesting(true);
    setTestResult(null);
    const started = Date.now();
    const result = await chatLocal({
      model: prefs.model,
      messages: [
        { role: "user", content: "Write one short, friendly social media post about a coffee shop opening on Monday." },
      ],
      format: TEST_FORMAT,
      signal: controller.signal,
    });
    testAbort.current = null;
    if (!mounted.current) return;
    setTesting(false);
    if (!result.ok) {
      toast.error(result.message);
      return;
    }
    const post = (result.data as { post?: unknown } | null)?.post;
    if (typeof post !== "string") {
      toast.error("The writer returned the wrong shape.");
      return;
    }
    setTestResult({ post, seconds: Math.round((Date.now() - started) / 100) / 10 });
  }

  function chooseModel(tag: string) {
    if (!tag || tag === prefs.model) return;
    savePrefs({ ...prefsRef.current, model: tag, ready: false });
    void refresh(tag);
  }

  const percent =
    progress && progress.total > 0 ? Math.min(100, Math.round((progress.completed / progress.total) * 100)) : 0;
  const ready = status?.state === "ready";

  return (
    <Card className="flex-col gap-5 p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-small text-foreground">
          {status ? statusLine(status) : checking ? "Checking..." : NOT_CHECKED}
        </p>
        <Badge variant={ready ? "default" : "secondary"}>{ready ? "ready" : "not ready"}</Badge>
      </div>
      {status?.state === "unreachable" ? (
        <p className="-mt-3 text-meta text-muted-foreground">
          Start Ollama, and check step 2 if you&apos;ve just installed it.
        </p>
      ) : null}

      <div className="flex flex-col gap-1">
        <h3 className="text-small font-medium text-foreground">What your computer needs</h3>
        <ul className="list-disc pl-5 text-meta text-muted-foreground">
          {NEEDS.map((line) => (
            <li key={line}>{line}</li>
          ))}
        </ul>
      </div>

      <Step title="Step 1. Install Ollama">
        <Button asChild size="sm" variant="outline" className="w-fit">
          <a href="https://ollama.com/download" rel="noreferrer" target="_blank">
            Download Ollama
          </a>
        </Button>
      </Step>

      <Step title="Step 2. Let harpy reach it">
        {os === "other" ? (
          <p className="text-meta text-muted-foreground">
            The local writer needs a Windows, Mac or Linux computer.
          </p>
        ) : command ? (
          <>
            <p className="text-meta text-muted-foreground">Run this in a terminal.</p>
            <div className="flex items-start gap-2">
              <code className="min-w-0 flex-1 break-all rounded-md bg-muted p-2 font-mono text-meta text-foreground">
                {command.command}
              </code>
              <Button
                aria-label="Copy command"
                onClick={() => void copyCommand()}
                size="icon-sm"
                type="button"
                variant="outline"
              >
                {copied ? <CheckIcon /> : <CopyIcon />}
              </Button>
            </div>
            <p className="text-meta text-muted-foreground">{command.after}</p>
          </>
        ) : null}
      </Step>

      <Step title="Step 3. Allow the local connection">
        <p className="text-meta text-muted-foreground">
          Your browser asks before a site talks to programs on your computer. harpy only talks to Ollama.
        </p>
        <Button
          className="w-fit"
          disabled={checking}
          onClick={() => void refresh()}
          size="sm"
          type="button"
          variant="outline"
        >
          {checking ? "Checking..." : permission === "denied" ? "Check again" : "Check connection"}
        </Button>
        {permission === "denied" ? (
          <p className="text-meta text-muted-foreground">
            Open this site&apos;s settings from the icon next to the address bar and allow local network
            access, then press Check again.
          </p>
        ) : null}
      </Step>

      <Step title="Step 4. Download the model">
        <ToggleGroup
          aria-label="Model"
          className="w-fit flex-wrap"
          disabled={pulling}
          onValueChange={chooseModel}
          type="single"
          value={prefs.model}
          variant="outline"
        >
          {LOCAL_MODELS.map((m) => (
            <ToggleGroupItem key={m.tag} value={m.tag}>
              {m.label}
            </ToggleGroupItem>
          ))}
        </ToggleGroup>
        {LOCAL_MODELS.filter((m) => m.tag === prefs.model).map((m) => (
          <p className="text-meta text-muted-foreground" key={m.tag}>
            {m.use}. {m.download}, needs {m.ramGb} GB RAM and {m.diskGb} GB free disk.
            {m.isDefault ? " This is the default." : ""}
          </p>
        ))}
        {recommendNote ? <p className="text-meta text-muted-foreground">{recommendNote}</p> : null}
        <div className="flex flex-wrap gap-2">
          <Button disabled={pulling || checking} onClick={() => void download()} size="sm" type="button">
            {pulling ? "Downloading..." : "Download"}
          </Button>
          {pulling ? (
            <Button onClick={() => pullAbort.current?.abort()} size="sm" type="button" variant="outline">
              Cancel
            </Button>
          ) : null}
        </div>
        {progress ? (
          <div className="flex flex-col gap-1">
            <div
              aria-valuemax={100}
              aria-valuemin={0}
              aria-valuenow={percent}
              className="h-2 w-full overflow-hidden rounded-full bg-muted"
              role="progressbar"
            >
              <div className="h-full bg-primary transition-all" style={{ width: `${percent}%` }} />
            </div>
            <p className="text-meta text-muted-foreground">
              {progress.total > 0
                ? `${formatGb(progress.completed)} of ${formatGb(progress.total)} GB`
                : "Starting..."}
            </p>
          </div>
        ) : null}
        <p className="text-meta text-muted-foreground">
          On a laptop without a graphics card, a post takes about 10 seconds and a 300-word script about 45.
          The better model takes about twice as long.
        </p>
      </Step>

      <Step title="Step 5. Test">
        <Button
          className="w-fit"
          disabled={!ready || testing}
          onClick={() => void runTest()}
          size="sm"
          type="button"
          variant="outline"
        >
          {testing ? "Writing..." : "Write a test post"}
        </Button>
        {testResult ? (
          <div className="flex flex-col gap-1 rounded-md bg-muted p-2">
            <p className="whitespace-pre-wrap text-small text-foreground">{testResult.post}</p>
            <p className="text-meta text-muted-foreground">{testResult.seconds} seconds</p>
          </div>
        ) : null}
      </Step>

      <div className="flex items-center justify-between gap-3">
        <label className="text-small font-medium text-foreground" htmlFor="use-local-writer">
          Use the local writer for Studio drafts
        </label>
        <Switch
          checked={prefs.useLocal === true}
          id="use-local-writer"
          onCheckedChange={(checked) => savePrefs({ ...prefsRef.current, useLocal: checked })}
        />
      </div>
    </Card>
  );
}

function Step({ children, title }: { readonly title: string; readonly children: ReactNode }) {
  return (
    <div className="flex flex-col gap-2">
      <h3 className="text-small font-medium text-foreground">{title}</h3>
      {children}
    </div>
  );
}

function formatGb(bytes: number): string {
  return (bytes / 1e9).toFixed(1);
}
