import { isValidTimeZone } from "@/lib/time-zone";

function safeZone(timeZone: string): string {
  return isValidTimeZone(timeZone) ? timeZone : "UTC";
}

// The calendar day at `now` in `timeZone`, as YYYY-MM-DD. Invalid zones use UTC.
export function localDayKey(now: Date, timeZone: string): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: safeZone(timeZone),
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(now);
}

// Whole seconds from `now` to the next midnight in `timeZone`. Invalid zones use UTC.
export function secondsUntilLocalMidnight(now: Date, timeZone: string): number {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: safeZone(timeZone),
    hourCycle: "h23",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  }).formatToParts(now);
  const part = (type: string) => Number(parts.find((p) => p.type === type)?.value ?? 0);

  return 86_400 - (part("hour") * 3600 + part("minute") * 60 + part("second"));
}
