# harpy

harpy is a private social media control room built on [eve](https://beta.eve.dev) (0.82) and Next.js 16. It has an agent chat, a studio for drafts and images, and a sidebar shell for the planning pages around them. It uses shadcn/ui, Tailwind CSS, Streamdown, Better Auth, Drizzle, Neon, Upstash Redis and Vercel Blob.

harpy is a fork of the eve chat template. Anyone can sign in with Vercel to ask for access; the owner approves people inside harpy.

## Phase 1 status: foundation

Done on the `harpy-v2` branch:

- **Chat.** The web chat runs on eve 0.82 `useEveAgent` with resume. Events persist by eve's `meta.id` and load in `event_index` order. Chats from before the upgrade are legacy and read-only.
- **Auth and brands.** Access requests the owner approves, plus `brand`, `brand_member` and `channel_identity` tables. Every web principal carries a verified `brandId`.
- **Media.** Images live on public Vercel Blob, with SSRF-safe source loading and direct browser uploads.
- **Secrets.** MCP tokens and OAuth state are encrypted at rest with `SOCIAL_TOKEN_ENCRYPTION_KEY`.
- **Design system.** Silver tokens, a type scale, status and platform glyph colors, a system/light/dark theme setting, shadcn primitives and harpy components, all shown on `/design`.
- **Shell and pages.** A sidebar shell with Studio, Calendar, Inbox, Brief, Brand voice, Channels, Chat and Settings. `/profile` redirects to `/settings`.

Phase 1 shipped to production with migrations 0006 to 0009 applied. The owner checklist is in [Setup and Deployment](docs/setup-and-deploy.md#owner-verification-checklist). Publishing, scheduling and the real content pages come in later phases.

## Stage 2 status: Studio and drafting

- **Studio.** Type an idea, pick platforms (and optionally a reel script or carousel outline), and harpy writes drafts in your voice. Review them with Approve, Skip, Restore, hand edits or "Ask harpy for a change", or with keyboard shortcuts (J, K, A, E, S, ?). Approve, Skip and Restore are plain server actions, not model turns.
- **Drafting from chat.** Ask in Chat, for example "Draft a LinkedIn post about our hiring mistakes", and the draft shows in Studio as "via chat". Drafting uses the `draft_posts`, `revise_draft`, `propose_schedule` and `list_drafts` tools and a writer subagent.
- **Brand voice.** A versioned voice guide, example posts and lasting preferences, used in every draft and every turn.
- **Evals.** `pnpm evals` runs the drafting evals. Run them only against a non-production database (see [Running the evals](docs/setup-and-deploy.md#running-the-evals)).

Not in stage 2: nothing publishes (Approve marks a draft approved and it waits in Studio), WhatsApp review cards come in stage 3, and learning from edits comes in stage 5. Migration 0010 only adds tables. See the [stage 2 notes and owner checklist](docs/setup-and-deploy.md#stage-2-studio-and-drafting).

## Stage 3 status: WhatsApp

- **WhatsApp.** Message harpy with text, voice notes and photos. Drafts come back as review cards with Approve, Edit and Skip buttons, and an idea in Studio can be sent to WhatsApp. Outside the 24-hour window harpy sends a message template instead. Setup is in the [WhatsApp setup runbook](docs/whatsapp-setup.md).
- **Slack identity.** A linked Slack user acts as themselves, with their own brand (teammates who joined the owner's brand earlier keep it), and drafts show as "via Slack".

Migration 0011 only adds tables. See the [stage 3 notes and owner checklist](docs/setup-and-deploy.md#stage-3-whatsapp-and-slack).

## Stage 4 status: Publishing

- **Publishing.** Approved drafts post to X, Threads and LinkedIn at the time you set. A QStash job queue runs them, with retries and a daily cap. Setup is in the [social setup runbook](docs/social-setup.md).
- **Calendar.** A week view and a list view show what is scheduled, with reschedule and retry.
- **WhatsApp notices.** harpy tells you when a post is live, when it fails (with a Retry button) and when a LinkedIn connection needs renewing.

Migration 0012 only adds tables and one column. See the [stage 4 notes and owner checklist](docs/setup-and-deploy.md#stage-4-publishing).

## Setup

Requirements: Node.js 24 or newer, pnpm 10.12.4 (through Corepack), a Vercel account.

```bash
corepack enable
pnpm install
vercel link
vercel env pull .env.local --yes
```

Then set the harpy variables from `.env.example`:

```bash
HARPY_OWNER_EMAIL=
HARPY_ALLOWED_EMAILS=
SOCIAL_TOKEN_ENCRYPTION_KEY=   # openssl rand -base64 32
BLOB_READ_WRITE_TOKEN=         # a public Vercel Blob store; needed for images and uploads, chat works without it
AI_GATEWAY_API_KEY=            # local only, or use VERCEL_OIDC_TOKEN from vercel env pull
```

`scripts/setup.sh` still provisions Neon, Upstash and the Sign in with Vercel app, but it does not set the harpy variables above. Set them yourself.

Back up the database first (a Neon branch), then apply the migrations and start the app:

```bash
pnpm db:migrate
pnpm dev
```

In production, deploy harpy-v2 first and then run `pnpm db:migrate:production` right away (see [deploy first, then migrate](docs/setup-and-deploy.md#production-deploy-first-then-migrate)). The full guide, including Vercel Blob, the encryption key warning, Vercel Hobby limits and the local eve build, is in [docs/setup-and-deploy.md](docs/setup-and-deploy.md).

## Checks

```bash
pnpm test
pnpm typecheck
pnpm build
pnpm eve:build
```

Without Docker, `pnpm eve:build` uses the `just-bash` sandbox provider, which is a devDependency, so it works after `pnpm install`.

## Documentation

- [How the chatbot works](docs/how-the-chatbot-works.md): chat hook, persistence, legacy chats, access requests, media, secrets, shell.
- [Setup and deployment](docs/setup-and-deploy.md): env vars, migrations, Blob, Hobby notes, owner checklist.
- [WhatsApp setup](docs/whatsapp-setup.md): the Meta runbook and the seven message templates.
- [Local writer](docs/local-writer.md): draft in Studio on your own computer with Ollama, setup, troubleshooting and daily caps.

## Agent code

Edit the agent in `agent/agent.ts`. Its behavior is defined in `agent/instructions.md`, and tools live in `agent/tools/`. The writer subagent is in `agent/subagents/writer/`. Tools never take a brand id as input. They read the brand from the verified `auth.attributes`. Read the guides in `node_modules/eve/docs/` before changing eve code.
