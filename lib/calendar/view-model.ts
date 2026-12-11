import type { DraftRecord } from "@/lib/drafts/records";
import type { DraftState, SocialPlatform } from "@/lib/drafts/types";

// Time zone maths with Intl only. A "local" value is a wall-clock time read in
// the brand's zone; an instant is an ISO string.

const TITLE_MAX_CHARS = 60;
const DAY_MS = 86_400_000;
const LOCAL_INPUT = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/;

export type CalendarItem = {
  readonly draftId: string;
  readonly revision: number;
  readonly platform: SocialPlatform;
  readonly status: DraftState;
  readonly time: string;
  readonly title: string;
  // The full post, for the dialog; title is its first line.
  readonly text: string;
  readonly url: string | null;
  readonly error: string | null;
};

export type CalendarDay = { date: string; label: string; items: CalendarItem[] };

type Parts = { year: number; month: number; day: number; hour: number; minute: number; second: number };

function formatter(timezone: string): Intl.DateTimeFormat {
  return new Intl.DateTimeFormat("en-US", {
    timeZone: timezone,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
}

function partsAt(instant: Date, timezone: string): Parts {
  const found: Record<string, number> = {};
  for (const part of formatter(timezone).formatToParts(instant)) {
    if (part.type !== "literal") found[part.type] = Number(part.value);
  }
  return {
    year: found.year,
    month: found.month,
    day: found.day,
    hour: found.hour % 24,
    minute: found.minute,
    second: found.second,
  };
}

function pad(value: number, width = 2): string {
  return String(value).padStart(width, "0");
}

function dateKey(parts: Pick<Parts, "year" | "month" | "day">): string {
  return `${pad(parts.year, 4)}-${pad(parts.month)}-${pad(parts.day)}`;
}

// The zone's offset from UTC at an instant, in ms.
function offsetAt(instant: number, timezone: string): number {
  const p = partsAt(new Date(instant), timezone);
  const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  return asUtc - Math.floor(instant / 1000) * 1000;
}

// A datetime-local value read in the zone, as an ISO instant. The offset is
// found by formatting the candidate in the zone, then corrected once so a
// value on the far side of a daylight-saving change still lands right.
export function localInputToIso(value: string, timezone: string): string | null {
  const match = LOCAL_INPUT.exec(value);
  if (!match) return null;
  const [year, month, day, hour, minute] = match.slice(1).map(Number);
  const guess = Date.UTC(year, month - 1, day, hour, minute);
  const check = new Date(guess);
  if (
    check.getUTCFullYear() !== year ||
    check.getUTCMonth() !== month - 1 ||
    check.getUTCDate() !== day ||
    hour > 23 ||
    minute > 59
  ) {
    return null;
  }

  try {
    let instant = guess - offsetAt(guess, timezone);
    const corrected = guess - offsetAt(instant, timezone);
    if (corrected !== instant) instant = corrected;
    return new Date(instant).toISOString();
  } catch {
    return null;
  }
}

export function isoToLocalInput(iso: string, timezone: string): string {
  const p = partsAt(new Date(iso), timezone);
  return `${dateKey(p)}T${pad(p.hour)}:${pad(p.minute)}`;
}

function addDays(date: string, days: number): string {
  const [year, month, day] = date.split("-").map(Number);
  const moved = new Date(Date.UTC(year, month - 1, day) + days * DAY_MS);
  return dateKey({ year: moved.getUTCFullYear(), month: moved.getUTCMonth() + 1, day: moved.getUTCDate() });
}

// The local Monday of the week holding `now`, as YYYY-MM-DD.
export function weekStartFor(now: Date, timezone: string): string {
  const p = partsAt(now, timezone);
  const weekday = new Date(Date.UTC(p.year, p.month - 1, p.day)).getUTCDay();
  return addDays(dateKey(p), -((weekday + 6) % 7));
}

// Local Monday 00:00 up to, not including, the next Monday 00:00.
export function weekRange(weekStart: string, timezone: string): { from: Date; to: Date } {
  const from = localInputToIso(`${weekStart}T00:00`, timezone);
  const to = localInputToIso(`${addDays(weekStart, 7)}T00:00`, timezone);
  if (!from || !to) throw new Error("Invalid week start");
  return { from: new Date(from), to: new Date(to) };
}

function firstLine(text: string): string {
  const line = text.split("\n").find((part) => part.trim() !== "") ?? "";
  return line.trim().slice(0, TITLE_MAX_CHARS);
}

export function toCalendarItem(draft: DraftRecord): CalendarItem | null {
  const time = draft.publishedAt ?? draft.scheduledAt;
  if (!time) return null;
  return {
    draftId: draft.id,
    revision: draft.revision,
    platform: draft.platform,
    status: draft.status,
    time,
    title: firstLine(draft.text),
    text: draft.text,
    url: draft.externalUrl,
    error: draft.error,
  };
}

function dayLabel(date: string): string {
  const [year, month, day] = date.split("-").map(Number);
  const weekday = new Intl.DateTimeFormat("en-US", { weekday: "short", timeZone: "UTC" }).format(
    new Date(Date.UTC(year, month - 1, day)),
  );
  return `${weekday} ${day}`;
}

export function buildWeek(input: {
  weekStart: string;
  timezone: string;
  drafts: readonly DraftRecord[];
}): { days: CalendarDay[] } {
  const days: CalendarDay[] = Array.from({ length: 7 }, (_, index) => {
    const date = addDays(input.weekStart, index);
    return { date, label: dayLabel(date), items: [] };
  });
  const byDate = new Map(days.map((day) => [day.date, day]));

  for (const draft of input.drafts) {
    const item = toCalendarItem(draft);
    if (!item) continue;
    byDate.get(dateKey(partsAt(new Date(item.time), input.timezone)))?.items.push(item);
  }

  for (const day of days) day.items.sort((a, b) => Date.parse(a.time) - Date.parse(b.time));
  return { days };
}

// An approved draft has no time yet, so it shows when it was approved.
export function toWaitingItem(draft: DraftRecord): CalendarItem {
  return {
    draftId: draft.id,
    revision: draft.revision,
    platform: draft.platform,
    status: draft.status,
    time: draft.approvedAt ?? draft.updatedAt,
    title: firstLine(draft.text),
    text: draft.text,
    url: null,
    error: null,
  };
}

// "9:30 AM" in the zone, for a day column where the day is already known.
export function formatClock(iso: string, timezone: string): string {
  return new Intl.DateTimeFormat("en-US", { hour: "numeric", minute: "2-digit", timeZone: timezone })
    .format(new Date(iso))
    .replace(/[\u202f\u00a0]/g, " ");
}
