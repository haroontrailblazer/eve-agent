import { Client } from "@upstash/qstash";

const token = process.env.QSTASH_TOKEN;
const baseUrl = process.env.QSTASH_URL || "https://qstash.upstash.io";
const production = process.env.VERCEL_PROJECT_PRODUCTION_URL;
const flagIndex = process.argv.indexOf("--origin");
const flagValue = flagIndex === -1 ? "" : (process.argv[flagIndex + 1] ?? "");
const rawOrigin = flagValue || process.env.BETTER_AUTH_URL || (production ? `https://${production}` : "");

if (!token || !rawOrigin) {
  console.error(
    "jobs:setup needs QSTASH_TOKEN and an origin: pass --origin https://your-app.example, or set BETTER_AUTH_URL or VERCEL_PROJECT_PRODUCTION_URL.",
  );
  process.exit(1);
}

let origin;
try {
  origin = new URL(rawOrigin).origin;
} catch {
  console.error(`jobs:setup got an origin that is not a URL: ${rawOrigin}`);
  process.exit(1);
}

const destination = `${origin}/jobs/tick`;
await new Client({ token, baseUrl }).schedules.create({
  scheduleId: "harpy-heartbeat",
  destination,
  cron: "*/5 * * * *",
  body: "{}",
  headers: { "Content-Type": "application/json" },
});
console.log(`Heartbeat schedule harpy-heartbeat -> ${destination}`);
