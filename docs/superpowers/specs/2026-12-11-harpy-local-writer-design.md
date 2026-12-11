# harpy local writer: design

Date: 2026-12-11. Status: approach chosen by the owner on 2026-12-11 ("do what to do no problem go ahead" in reply to the three options). Builds after access requests, on top of that branch.

## Intent

Once access requests ship, anyone the owner approves can use harpy, and every draft, chat turn, voice note and image they make is paid from the owner's AI Gateway account. The owner wants other people's writing to run on their own computers instead: a small open model, downloaded and set up from harpy's own page, reached through a local port.

## Goals

- A person can write Studio drafts with a model running on their own computer, at no cost to the owner.
- harpy's page shows what a computer needs, and walks the person through installing, downloading and connecting the model. The model download itself starts from the page.
- Everything that still runs on the owner's account has a daily cap for anyone who isn't the owner. The owner is never capped.
- The owner keeps today's cloud writer by default and can switch to the local one.

## Non-goals

- A helper app that runs in the background (it would let WhatsApp use the local model; the owner didn't pick it).
- People bringing their own AI keys.
- Running Inkling models. The smallest, Inkling-2-Mini, needs about 8 to 20 GB for the model alone, too big for most laptops.
- Fine-tuning a model for harpy.
- Local models on phones, or in Safari (see "Browsers").
- Local voice notes, chat or images. Those stay in the cloud, under the caps.

## Anti-goals (a failure even if everything else works)

- A non-owner spends the owner's credits past the daily caps.
- A local draft is saved into a brand that isn't the person's own, or skips the checks a cloud draft gets (schema, length, lint).
- Studio breaks or hangs for someone without the local model. They get a clear message and a way forward.
- The page asks someone to run a command that isn't needed, or that changes more than the one setting described.

## Approaches

1. **Local writer in Studio, with daily caps on the rest (picked).** The browser talks to Ollama on `localhost`, and the server still builds the prompt and saves the result. Smallest build, and the owner's costs have a hard ceiling.
2. **Everyone brings their own AI key.** Dropped. Every person must create and pay for an account, and harpy has to store their keys.
3. **A helper app on each computer.** Dropped. It means signed installers for Windows and macOS. It's the only way WhatsApp drafts could run locally, but the owner didn't pick it.

## The models

Pick list, shown on the setup page. Both tags were checked against the Ollama library on 2026-12-11 (`gemma4:e4b` 6.6 GB, `gemma4:12b` 7.7 to 8.0 GB), and keep the list in one constant so it can change without a redesign.

| Use | Model (Ollama tag) | Download | Needs |
|---|---|---|---|
| Posts and threads (default) | Gemma 4 E4B (`gemma4:e4b`) | about 7 GB | 8 GB RAM |
| Long posts, UGC and reel scripts (better quality) | Gemma 4 12B (`gemma4:12b`) | about 8 GB | 16 GB RAM |

- Both are general instruction models under the Apache 2.0 licence, and both can return JSON that matches a schema (Ollama's `format`). harpy's writer needs that, because it returns a hook, the posts, an image prompt and a suggested time.
- A tweet-only fine-tune exists (`distil-labs/distil-qwen3.5-4b-tweet-writer`, about 3 GB). It isn't in the list: it was trained on bare tweets, not harpy's structured output, and a blind test rated it below the base models. Revisit it if the default model's X posts read poorly.
- Expected speed on a laptop without a graphics card: about 10 seconds for a post, and about 45 seconds for a 300-word script on the default model. The 12B model takes about twice as long. The page says this so nobody thinks it's stuck.

## What the computer needs (shown on the page)

- Windows 10 or 11, macOS 12 or later, or Linux.
- 8 GB of RAM for the default model, or 16 GB for the better one.
- About 8 GB of free disk for the default model, or 10 GB for the better one.
- Chrome or Edge (version 142 or later), or Firefox. Not Safari.
- A graphics card isn't needed. With one, drafts are faster.

## Setup, from the page

A new "Local writer" section on the Settings page (a card, following the Settings layout). It shows a status line and the next step.

1. **Install Ollama.** Link to ollama.com/download. harpy can't install programs.
2. **Let harpy reach it.** Ollama only accepts calls from sites named in its `OLLAMA_ORIGINS` setting. The page shows one command for the person's system, with a copy button:
   - Windows (PowerShell): `setx OLLAMA_ORIGINS "<app origin>"`, then quit Ollama from the tray and open it again.
   - macOS: `launchctl setenv OLLAMA_ORIGINS "<app origin>"`, then quit and reopen Ollama. The page notes that this lasts until the next restart, and repeats the command after one.
   - Linux: a systemd override that sets `Environment="OLLAMA_ORIGINS=<app origin>"`, then `sudo systemctl restart ollama`.
   - `<app origin>` is the origin the page is served from, so previews work too.
3. **Allow the local connection in the browser.** Chrome and Edge ask for permission to reach local devices (`loopback-network`). The page asks from a button click, says why first, and shows how to allow it if it was blocked.
4. **Download the model.** A button calls Ollama's pull API and shows a progress bar. The person picks the default or the better model; the page recommends the default model and warns when `navigator.deviceMemory` reports less than 8 GB (Chrome never reports more than 8, so it can't detect 16).
5. **Test.** "Write a test post" runs one short prompt and shows the result and the time it took.

**Status check.** It runs on load and after each step, and calls `http://localhost:11434/api/version` and then `/api/tags`. Status lines:
- "Ollama isn't running, or harpy can't reach it": the browser can't tell these two apart, so the line points to steps 1 and 2.
- "Connected. The model isn't downloaded yet."
- "Ready: <model>."

The status is stored only in the browser, along with the chosen model and "use the local writer" (localStorage). Nothing about the person's computer goes to the server.

## Writing a draft locally

- **Switch.** Studio has a writer switch: "harpy cloud" or "This computer". It defaults to "This computer" for non-owners once the local writer is ready, and to "harpy cloud" for the owner.
- **The server builds the prompt, and the browser runs the model.** Drafting with the local writer:
  1. A server action checks the viewer and brand, then builds the same writer input the cloud writer gets: `WRITER_INSTRUCTIONS`, `buildWriterMessage` with the brand's voice guide, preferences, examples and sources, and the output JSON schema. It returns these per target platform. No model call happens on the server.
  2. The browser sends each one to Ollama's chat API with `format` set to the schema, and shows progress per platform.
  3. A second server action receives the output and checks it:
     - it checks the viewer and brand again;
     - it validates the output against the writer's zod schema and caps its length;
     - it runs the same lint.
     - If the lint fails, it returns the repair message the cloud writer would get. The browser runs one repair turn and sends the result back.
  4. The action then saves through `saveGeneratedDraft`, just as the cloud writer does, and clears the idea's requested flag.
- **Revisions** work the same way: `buildRevisionMessage` is built on the server, the model runs in the browser, and the result saves through `completeRevision` with every check described above.
- **Images.** A local draft doesn't generate an image automatically. The image prompt is kept, and the person can press Generate, which counts against their image cap.
- **Failures.** If Ollama stops responding mid-draft (a 3-minute limit per call), Studio says "Your local writer stopped responding. Check that Ollama is running, then try again." The idea stays requested, so Retry works. The cloud writer is never used silently as a fallback.
- **Drafts started from WhatsApp, Slack or chat** still use the cloud writer: the server can't reach a person's computer. They count against the caps below.

## Daily caps for everyone except the owner

- Caps are per person, per day, and reset at midnight in the brand's time zone.
  - harpy cloud turns: 20 a day. This covers web chat, WhatsApp, Slack, and Studio drafts and revisions run on harpy cloud.
  - Images: 3 a day.
  - Voice notes: 10 a day.
- The owner (`HARPY_OWNER_EMAIL`) is never capped. The hourly limits and the $5 per-session budget still apply to everyone.
- The counts use the existing Redis limiter, keyed by user. A cloud turn is counted once, where it starts: the web chat send, the Studio cloud run, and the WhatsApp and Slack inbound turn. The builder finds the one place each channel can count it, including Studio runs started from the browser through eve's sessions API.
- Web counts are enforced on the server, in the eve auth function (`betterAuthEveAuth` in `lib/eve-auth.ts`) for requests that send a message, not only in the browser. Today the hourly `chat:send` limit is checked by a server action the browser calls first, so anyone who calls eve's session API directly skips it (access-requests final review, Important 1). When the server refuses a message for the cap, it answers with eve's documented 403 (`ForbiddenError`, code `daily_cap`) and the cap copy. The browser checks the cap first without spending it and shows the copy, so only direct API callers see the 403. Moving the hourly limit to the same place, so it isn't counted twice, is part of this work.
- When a cap is reached:
  - harpy cloud turns: "You've used today's 20 harpy messages. Studio can keep drafting with the local writer on your computer. More messages tomorrow."
  - Images: "You've used today's 3 images. More tomorrow."
  - Voice notes: "You've used today's 10 voice notes. Type your message instead, or try tomorrow."
  - On WhatsApp the same text is sent as a plain reply. It doesn't start a turn.
- The values are constants in one file, so the owner can ask for them to change.

## Constraints

- Production, preview and `.env.local` share one Neon database, so tests must not write to it.
- No new server dependency. The browser calls Ollama with `fetch`.
- The server actions follow the existing gating: viewer, brand, and owner checks where they apply.
- Copy uses no em dashes, en dashes or curly quotes. "harpy" and "eve" are lowercase.
- The prompt and schema code (`lib/drafts/writer.ts`, `writer-instructions.ts`, `lint.ts`) is reused, never copied into the browser bundle by hand. If something is server-only, the server action returns built strings.

## Docs

- `docs/local-writer.md`: the person-facing guide. The same requirements and steps as the page, plus troubleshooting: the origin setting, the browser permission, slow drafts, and disk space.
- `docs/setup-and-deploy.md`: a checklist for this stage. The checks:
  - Set up the local writer on a Windows laptop.
  - Draft an X thread and a LinkedIn post locally.
  - Check a non-owner hits the 20-turn cap and sees the message.
  - Check the owner is never capped.
- `docs/how-the-chatbot-works.md`: a paragraph on the local writer and the caps.

## Left to the builder

- The exact Ollama tags and sizes, checked against the Ollama library at build time.
- Where the switch sits in Studio, and how the Settings card looks (following the existing tokens).
- How a Studio cloud run started from the browser is counted, provided it is counted once and can't be skipped.
- Tests:
  - the cap decision, with the owner exempt and the time-zone midnight;
  - the save action's checks (schema, length, lint, brand);
  - the prepare action returning only the viewer's own brand context;
  - the status check's states, with a mocked `fetch`.
