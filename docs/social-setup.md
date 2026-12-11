# Social setup

This runbook connects harpy to X, Threads and LinkedIn so approved drafts can publish, and to QStash so scheduled posts go out on time. Do each app you want. A platform without its credentials shows "Not set up yet" on the Channels page. Allow about an hour per app.

Every app needs a callback URL. harpy uses the same pattern for all three:

- Production: `https://eve-harpy.vercel.app/api/social/<platform>/callback`
- Local: `http://localhost:3000/api/social/<platform>/callback`

`<platform>` is `x`, `threads` or `linkedin`. The URL must match exactly, including the scheme and no trailing slash.

Set each variable in Vercel for production and preview, then redeploy:

```bash
printf '%s' "<value>" | vercel env add NAME production preview
```

Repeat for every variable. Connecting an account stores a short-lived `social:oauth:<state>` key in Redis, which production already has.

## X

1. Go to developer.x.com and create a project and an app.
2. Open the app's User authentication settings and turn on OAuth 2.0. Choose the type "Web App, Automated App or Bot". This makes a confidential client, which has a client secret.
3. Set App permissions to Read and write.
4. Add the callback URLs:
   - `https://eve-harpy.vercel.app/api/social/x/callback`
   - `http://localhost:3000/api/social/x/callback`
5. Copy the OAuth 2.0 Client ID and Client Secret.
6. Buy pay-per-use credits in the developer portal. Without credits, publishing fails with a message to add credits.
7. Set the variables:

   ```bash
   printf '%s' "<client-id>" | vercel env add X_CLIENT_ID production preview
   printf '%s' "<client-secret>" | vercel env add X_CLIENT_SECRET production preview
   ```

harpy asks for these scopes: `tweet.read`, `tweet.write`, `users.read`, `media` and `offline.access`.

Costs on pay-per-use, at the time of writing:

- $0.015 for each post.
- $0.20 for a post that has a link.
- $0.005 for each post read. harpy reads a post back only when a publish timed out and it needs to check whether the post went up.

## Threads

1. Go to developers.facebook.com and create a Meta app. Choose the "Access the Threads API" use case.
2. In the Threads use case, add these permissions: `threads_basic`, `threads_content_publish` and `threads_manage_replies`.
3. In the Threads settings, add the redirect callback URLs:
   - `https://eve-harpy.vercel.app/api/social/threads/callback`
   - `http://localhost:3000/api/social/threads/callback`
4. Add your Threads account as a Threads Tester. In the app, go to App roles, Roles, add the account as a **Threads Tester**. Then open Threads, go to Settings, Account, Website permissions, and accept the invite.
5. Copy the Threads app ID and the Threads app secret from the Threads use case settings. They are not the same as the Meta app ID and secret.
6. Set the variables:

   ```bash
   printf '%s' "<threads-app-id>" | vercel env add THREADS_APP_ID production preview
   printf '%s' "<threads-app-secret>" | vercel env add THREADS_APP_SECRET production preview
   ```

Without App Review, only accounts added as testers can connect. That is enough for your own account.

## LinkedIn

1. Go to linkedin.com/developers and create an app. Link it to a LinkedIn Page that you admin.
2. On the Products tab, add "Sign In with LinkedIn using OpenID Connect" and "Share on LinkedIn".
3. On the Auth tab, add the redirect URLs:
   - `https://eve-harpy.vercel.app/api/social/linkedin/callback`
   - `http://localhost:3000/api/social/linkedin/callback`
4. Copy the Client ID and Client Secret from the Auth tab.
5. Set the variables:

   ```bash
   printf '%s' "<client-id>" | vercel env add LINKEDIN_CLIENT_ID production preview
   printf '%s' "<client-secret>" | vercel env add LINKEDIN_CLIENT_SECRET production preview
   ```

harpy asks for these scopes: `openid`, `profile`, `email` and `w_member_social`.

Two dates to know:

- The API version harpy pins is `202611`. It is `LINKEDIN_VERSION` in `lib/social/providers/linkedin.ts`. That version sunsets on 2027-11-16, so change it before then.
- LinkedIn tokens last 60 days. harpy sends a WhatsApp reminder about 10 days before yours expires. Reconnecting from the Channels page resets the 60 days.

## QStash

QStash is the clock that wakes harpy. harpy stores jobs in Postgres and asks QStash to call `/jobs/tick` when one is due. A heartbeat every 5 minutes is the safety net. The tick is a Next.js route at `app/jobs/tick/route.ts`, not an eve channel, because eve publishes only `/eve/v1/**` on Vercel.

1. Create an Upstash account at upstash.com and open QStash. The free tier allows 1,000 messages a day.
   The Vercel integration works too, and sets all four variables for you: `vercel integration add upstash/upstash-qstash --name harpy-qstash --plan free -e production -e preview`.
2. From the QStash page, copy `QSTASH_URL` (it depends on your region), `QSTASH_TOKEN`, `QSTASH_CURRENT_SIGNING_KEY` and `QSTASH_NEXT_SIGNING_KEY`.
3. Set all four:

   ```bash
   printf '%s' "<url>" | vercel env add QSTASH_URL production preview
   printf '%s' "<token>" | vercel env add QSTASH_TOKEN production preview
   printf '%s' "<current-key>" | vercel env add QSTASH_CURRENT_SIGNING_KEY production preview
   printf '%s' "<next-key>" | vercel env add QSTASH_NEXT_SIGNING_KEY production preview
   ```

4. Redeploy, so the tick route can verify QStash signatures.
5. Create the heartbeat schedule, once:

   ```bash
   pnpm jobs:setup --origin https://eve-harpy.vercel.app
   ```

   This runs `vercel env run -e production -- node scripts/jobs-setup.mjs`. It creates the `harpy-heartbeat` schedule, which calls `https://eve-harpy.vercel.app/jobs/tick` every 5 minutes. That is about 288 messages a day. A scheduled post adds one more message when it is due.

Without the QStash variables, nothing publishes on its own. For local work, `pnpm jobs:tick` posts one tick to `http://localhost:3000/jobs/tick`.

## If something doesn't work

- "Not set up yet" on a platform: both variables of its pair must be set, and the deployment must have them. Redeploy after setting them.
- The provider says the redirect URL is invalid: the callback URL in the provider's app settings must match the one above character for character.
- Threads refuses to connect: the account must be a Threads Tester and have accepted the invite.
- X says credits ran out: add credits in the developer portal.
- Posts never go out: check the four `QSTASH_*` variables, then check that the `harpy-heartbeat` schedule exists in the QStash console.
