# Local writer

The local writer lets Studio draft and revise on your own computer. Ollama runs the model, your browser talks to it, and harpy's server still builds every prompt, checks every answer and saves every draft. Nothing about the model runs on harpy's servers.

## What your computer needs

- Windows 10 or 11, macOS 12 or later, or Linux.
- 8 GB of RAM for the default model, or 16 GB for the better one.
- 8 GB of free disk for the default model, or 10 GB for the better one.
- Chrome or Edge 142 or later, or Firefox. Safari isn't supported.
- A graphics card isn't needed, but drafts are faster with one.

| Model | Use | Download | RAM | Free disk |
| --- | --- | --- | --- | --- |
| `gemma4:e4b` (Gemma 4 E4B, the default) | Posts and threads | About 7 GB | 8 GB | 8 GB |
| `gemma4:12b` (Gemma 4 12B) | Long posts, UGC and reel scripts | About 8 GB | 16 GB | 10 GB |

## Set it up

Open Settings and find the Local writer card. It shows the same steps, and fills in the right command for your system.

1. **Install Ollama** from <https://ollama.com/download>.
2. **Let harpy reach it.** Ollama only accepts calls from sites it has been told about. Run the command for your system, with harpy's address as the origin.

   Windows (PowerShell or Command Prompt):

   ```
   setx OLLAMA_ORIGINS "https://eve-harpy.vercel.app"
   ```

   Then quit Ollama from the system tray and open it again.

   macOS (Terminal):

   ```
   launchctl setenv OLLAMA_ORIGINS "https://eve-harpy.vercel.app"
   ```

   Then quit Ollama and open it again. Run this again after you restart your Mac.

   Linux (this restarts Ollama with the new setting):

   ```
   sudo mkdir -p /etc/systemd/system/ollama.service.d && printf '[Service]\nEnvironment="OLLAMA_ORIGINS=https://eve-harpy.vercel.app"\n' | sudo tee /etc/systemd/system/ollama.service.d/harpy.conf && sudo systemctl daemon-reload && sudo systemctl restart ollama
   ```

3. **Allow the local connection.** Your browser asks before a site talks to programs on your computer. Press Check connection. If the permission was denied, open the site's settings from the icon next to the address bar, allow local network access, then press Check again.
4. **Download the model.** Pick a model and press Download. A progress bar shows the download, and Cancel stops it.
5. **Test.** Press Write a test post. It should return a short post and say how many seconds it took.

The card's status line reads one of:

- `Ollama isn't running, or harpy can't reach it.`
- `Connected. The model isn't downloaded yet.`
- `Ready: <model label>.`

The last switch on the card, "Use the local writer for Studio drafts", saves your choice in this browser.

## Using it in Studio

- **The writer switch.** The idea box in Studio has a switch between the cloud writer and the local one. Your choice is saved in this browser. With no choice saved, the owner starts on the cloud writer and everyone else starts on the local writer once it is ready.
- **Not ready yet.** If you pick the local writer before it is ready, the draft button becomes a link to the setup in Settings. harpy never falls back to the cloud writer on its own.
- **Progress per target.** An idea can have several targets, such as an X post and a LinkedIn post. The local writer writes them one at a time, and each target shows its own line: waiting, writing, checking, fixing, then saved.
- **Retry.** If a target fails, its line says so and the idea shows Retry. Retry uses the writer the switch shows. Targets that already saved stay saved. If Ollama stops answering, the failure reads: `Your local writer stopped responding. Check that Ollama is running, then try again.` Each call to Ollama has 3 minutes before it counts as stopped.
- **Revisions.** Asking for a change to a draft also runs on the local writer when it is chosen. If the draft changed while the local writer was working, the result is refused instead of overwriting it.
- **One job at a time per tab.** A tab runs its local jobs one after another, so Ollama answers one call at a time. Leaving Studio stops the runs in that tab. When you come back, the idea card says "Drafting stopped when you left Studio." and offers Retry, which writes only the targets that didn't save.
- **Links.** The local writer writes from your idea's text. It can't open links, so a draft from a link needs the cloud writer. Studio says so under the idea box when you paste a link with the local writer chosen.

## Troubleshooting

**The card says Ollama isn't running, or harpy can't reach it.**

- Start Ollama. On Windows and macOS it lives in the system tray or menu bar.
- Check the origin setting from step 2. After you run it, quit Ollama completely and open it again.
- On Windows, `setx` replaces any existing `OLLAMA_ORIGINS` value. If you already had origins set, run `setx` once with all of them separated by commas, for example `setx OLLAMA_ORIGINS "http://localhost:3000,https://eve-harpy.vercel.app"`.
- On macOS, `launchctl setenv` is forgotten when you restart the Mac. Run the command again, then restart Ollama.

**The browser permission.** Chrome 142 and later asks for "local network access" the first time harpy calls Ollama. If you chose Block, open the site's settings from the icon next to the address bar, allow it, and press Check again. Safari blocks a page on https from calling `http://localhost`, so the local writer doesn't work there. Use Chrome, Edge or Firefox.

**Drafts are slow.** On a laptop without a graphics card, a post takes about 10 seconds and a 300-word script about 45. The better model takes about twice as long. Close other heavy programs, or use the smaller model.

**The download fails or the disk is full.** The default model needs about 8 GB free and the better one about 10 GB. Free some space and press Download again. It carries on from where it stopped. To remove a model you no longer use, run `ollama rm <tag>`.

**A draft stopped partway.** Press Retry on the idea. Targets that already saved are kept.

## What stays on the server

The browser only runs the model. For every local draft or revision, the server builds the prompt, and it checks the answer against the same rules as the cloud writer before it saves anything. An answer that is not valid, or is for the wrong platform, is not saved, and the idea stays requested so Retry works. An idea or draft from another brand is refused. No env vars and no migration are involved.

## Daily caps

The local writer is not limited by the daily caps, which is why the cap message points to it. Caps are per person per day and reset at midnight in the brand's time zone (UTC if the zone is missing or invalid):

| Cap | Limit | Message |
| --- | --- | --- |
| Cloud turns | 20 | `You've used today's 20 harpy messages. Studio can keep drafting with the local writer on your computer. More messages tomorrow.` |
| Images | 3 | `You've used today's 3 images. More tomorrow.` |
| Voice notes | 10 | `You've used today's 10 voice notes. Type your message instead, or try tomorrow.` |

The owner is never capped. If Redis isn't configured, caps allow everything. A refused web or Studio message is a 403 with the code `daily_cap`. See [How the chatbot works](how-the-chatbot-works.md#local-writer-and-daily-caps) for where each cap is counted.
