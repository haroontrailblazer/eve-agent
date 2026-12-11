import { PageHeader } from "@/components/harpy/page-header";
import { ACCESS_COPY } from "@/lib/access/copy";
import { AccessView } from "./_components/access-view";

export const metadata = { title: "Access - harpy" };

export default function AccessPage() {
  return (
    <div className="mx-auto flex w-full max-w-3xl flex-col gap-6 px-4 py-6 md:px-6">
      <PageHeader description={ACCESS_COPY.pageDescription} title="Access" />
      <AccessView />
    </div>
  );
}
