import { PageHeader } from "@/components/harpy/page-header";
import { CalendarView } from "./_components/calendar-view";

export default function CalendarPage() {
  return (
    <div className="mx-auto flex w-full max-w-5xl flex-col gap-6 px-4 py-6 md:px-6">
      <PageHeader title="Calendar" />
      <CalendarView />
    </div>
  );
}
