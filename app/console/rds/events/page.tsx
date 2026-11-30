import { RdsPage } from "@/components/rds/RdsStaticPages";
import { StaticTable } from "@/components/vpc/StaticTable";
import { list, syncInstances } from "@/lib/rds";
import { when } from "@/lib/rds-views";
import { requireAccount } from "@/lib/session";
import { parentRegion } from "@/lib/vpc-plan";

export const metadata = { title: "Events" };

export default async function EventsPage() {
  const account = await requireAccount();
  const region = parentRegion(account.region);
  await syncInstances(account, region);
  const events = list(account.id, region, "rds-event")
    .sort((a, b) => b.createdAt - a.createdAt)
    .slice(0, 500)
    .map((e) => ({
      id: e.id,
      cells: [e.name, String(e.data.sourceType), String(e.data.category), when(e.createdAt), String(e.data.message)],
      details: [["Source ID", String(e.data.sourceId)], ["Message", String(e.data.message)]] as [string, string][],
    }));
  return (
    <RdsPage crumb="Events">
      <StaticTable
        title="Events"
        description="What happened to your databases and snapshots in this Region, newest first. Event subscriptions can email you about them."
        columns={["Source", "Type", "Category", "Time", "Message"]}
        rows={events}
        empty="No events"
        emptyHint="Events appear when you create, change, back up or delete databases."
        refresh
      />
    </RdsPage>
  );
}
