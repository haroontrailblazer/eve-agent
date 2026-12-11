import { Client } from "@upstash/qstash";

const token = process.env.QSTASH_TOKEN;
const baseUrl = process.env.QSTASH_URL || "https://qstash.upstash.io";
const production = process.env.VERCEL_PROJECT_PRODUCTION_URL;
const origin = process.env.BETTER_AUTH_URL || (production ? `https://${production}` : "");

if (!token || !origin) {
  console.error("jobs:setup needs QSTASH_TOKEN and BETTER_AUTH_URL (or VERCEL_PROJECT_PRODUCTION_URL).");
  process.exit(1);
}

const destination = `${origin.replace(/\/+$/, "")}/jobs/tick`;
await new Client({ token, baseUrl }).schedules.create({
  scheduleId: "harpy-heartbeat",
  destination,
  cron: "*/5 * * * *",
  body: "{}",
  headers: { "Content-Type": "application/json" },
});
console.log(`Heartbeat schedule harpy-heartbeat -> ${destination}`);
