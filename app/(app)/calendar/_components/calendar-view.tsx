"use client";

import { CalendarDaysIcon, ChevronLeftIcon, ChevronRightIcon } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { getCalendarWeekAction } from "@/app/actions/calendar";
import { useChatShell } from "@/app/_components/chat-shell-context";
import { EmptyState } from "@/components/harpy/empty-state";
import { TimelineItem } from "@/components/harpy/timeline-item";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { formatClock, type CalendarDay, type CalendarItem } from "@/lib/calendar/view-model";
import { toDisplayStatus } from "@/lib/drafts/state";
import { PLATFORMS } from "@/lib/platforms";
import { PostDialog } from "./post-dialog";

type Week = Extract<Awaited<ReturnType<typeof getCalendarWeekAction>>, { ok: true }>;
type Mode = "week" | "list";

const SCHEDULER_WARNING =
  "Scheduling isn't set up yet, so posts won't go out on their own. See docs/social-setup.md.";
const LOAD_FAILED_MESSAGE = "Couldn't load the calendar.";

function shiftWeek(weekStart: string, days: number): string {
  const [year, month, day] = weekStart.split("-").map(Number);
  return new Date(Date.UTC(year, month - 1, day + days)).toISOString().slice(0, 10);
}

function dateLabel(date: string): string {
  const [year, month, day] = date.split("-").map(Number);
  return new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", timeZone: "UTC" }).format(
    new Date(Date.UTC(year, month - 1, day)),
  );
}

export function CalendarView() {
  const { viewer } = useChatShell();
  const viewerId = viewer?.id ?? null;
  const [weekStart, setWeekStart] = useState<string | undefined>(undefined);
  const [week, setWeek] = useState<Week | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [mode, setMode] = useState<Mode>("week");
  const [selected, setSelected] = useState<CalendarItem | null>(null);

  const load = useCallback(async () => {
    try {
      const result = await getCalendarWeekAction({ weekStart });
      if (result.ok) {
        setWeek(result);
        setFailed(null);
      } else {
        setFailed(result.message);
      }
    } catch {
      setFailed(LOAD_FAILED_MESSAGE);
    }
  }, [weekStart]);

  useEffect(() => {
    if (!viewerId) return;
    let cancelled = false;
    void Promise.resolve().then(async () => {
      if (!cancelled) await load();
    });
    return () => {
      cancelled = true;
    };
  }, [load, viewerId]);

  if (!viewerId) {
    return (
      <Card className="p-4">
        <p className="text-small text-muted-foreground">Sign in to see your calendar.</p>
      </Card>
    );
  }

  if (failed) {
    return (
      <Card className="flex-row items-center justify-between gap-3 p-4" role="alert">
        <p className="text-small text-muted-foreground">{failed}</p>
        <Button
          onClick={() => {
            setFailed(null);
            void load();
          }}
          size="sm"
          type="button"
          variant="outline"
        >
          Try again
        </Button>
      </Card>
    );
  }

  if (!week) return <Skeleton className="h-64 w-full" />;

  const current = week.weekStart;
  const last = week.days[6]?.date ?? current;
  const hasItems = week.days.some((day) => day.items.length > 0);
  const open = (item: CalendarItem) => setSelected(item);

  return (
    <div className="flex flex-col gap-4">
      {!week.jobsConfigured ? (
        <p className="rounded-md border border-border bg-muted px-3 py-2 text-small text-muted-foreground">
          {SCHEDULER_WARNING}
        </p>
      ) : null}

      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Button
            aria-label="Previous week"
            onClick={() => setWeekStart(shiftWeek(current, -7))}
            size="icon"
            type="button"
            variant="outline"
          >
            <ChevronLeftIcon />
          </Button>
          <h2 className="text-heading text-foreground">
            {dateLabel(current)} to {dateLabel(last)}
          </h2>
          <Button
            aria-label="Next week"
            onClick={() => setWeekStart(shiftWeek(current, 7))}
            size="icon"
            type="button"
            variant="outline"
          >
            <ChevronRightIcon />
          </Button>
        </div>
        <div className="flex items-center gap-1">
          {(["week", "list"] as const).map((value) => (
            <Button
              aria-pressed={mode === value}
              key={value}
              onClick={() => setMode(value)}
              size="sm"
              type="button"
              variant={mode === value ? "secondary" : "ghost"}
            >
              {value === "week" ? "Week" : "List"}
            </Button>
          ))}
        </div>
      </div>

      {week.waiting.length > 0 ? (
        <Card className="gap-1 p-4">
          <h2 className="text-heading text-foreground">Waiting for an account</h2>
          <p className="text-small text-muted-foreground">
            These are approved. Connect the account on the Channels page and harpy schedules them. Ones approved
            over a week ago wait for you to Reschedule or Skip them. So do ones approved over a day ago whose
            time passed more than a day ago.
          </p>
          <div className="flex flex-col">
            {week.waiting.map((item) => (
              <ItemButton item={item} key={item.draftId} onOpen={open} timeLabel="Approved" />
            ))}
          </div>
        </Card>
      ) : null}

      {!hasItems && week.waiting.length === 0 ? (
        <EmptyState
          description="Scheduled and published posts will show up here."
          icon={CalendarDaysIcon}
          title="Nothing scheduled yet"
        />
      ) : mode === "week" ? (
        <div className="grid gap-3 md:grid-cols-7">
          {week.days.map((day) => (
            <DayColumn day={day} key={day.date} onOpen={open} timezone={week.timezone} />
          ))}
        </div>
      ) : (
        <div className="flex flex-col gap-4">
          {week.days
            .filter((day) => day.items.length > 0)
            .map((day) => (
              <DayColumn day={day} key={day.date} onOpen={open} timezone={week.timezone} />
            ))}
        </div>
      )}

      <PostDialog item={selected} onChanged={load} onClose={() => setSelected(null)} timezone={week.timezone} />
    </div>
  );
}

function DayColumn({
  day,
  onOpen,
  timezone,
}: {
  readonly day: CalendarDay;
  readonly timezone: string;
  readonly onOpen: (item: CalendarItem) => void;
}) {
  return (
    <section className="flex min-w-0 flex-col gap-1">
      <h3 className="text-meta text-muted-foreground">{day.label}</h3>
      {day.items.length === 0 ? (
        <p className="text-small text-muted-foreground">Nothing</p>
      ) : (
        day.items.map((item) => (
          <ItemButton item={item} key={item.draftId} onOpen={onOpen} timeLabel={formatClock(item.time, timezone)} />
        ))
      )}
    </section>
  );
}

function ItemButton({
  item,
  onOpen,
  timeLabel,
}: {
  readonly item: CalendarItem;
  readonly timeLabel: string;
  readonly onOpen: (item: CalendarItem) => void;
}) {
  return (
    <button
      aria-label={`Open ${PLATFORMS[item.platform].label} post: ${item.title}`}
      className="rounded-md text-left outline-none hover:bg-muted focus-visible:ring-[3px] focus-visible:ring-ring/50"
      onClick={() => onOpen(item)}
      type="button"
    >
      <TimelineItem
        platform={item.platform}
        status={toDisplayStatus(item.status)}
        time={timeLabel}
        title={item.title}
      />
    </button>
  );
}
