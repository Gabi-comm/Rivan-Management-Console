import { InfoBanner, LinkButton, RdsPage } from "@/components/rds/RdsStaticPages";
import { StaticTable } from "@/components/vpc/StaticTable";

export const metadata = { title: "Reserved instances" };

export default function ReservedInstancesPage() {
  return (
    <RdsPage crumb="Reserved instances">
      <InfoBanner title="Lab accounts pay on demand only" action={<LinkButton href="/console/billing">View billing</LinkButton>}>
        Rivan lab accounts can&apos;t buy reserved DB instances. Every database is charged per hour while it runs; see Billing for your costs.
      </InfoBanner>
      <StaticTable
        title="Reserved instances"
        columns={["Reservation ID", "Lease ID", "Product", "Region", "Class", "Offering Type", "Status", "Multi AZ", "Start date", "Remaining Days", "Quantity"]}
        rows={[]}
        empty="No reserved instance found"
        refresh
        externalCreate={{ label: "Purchase Reserved DB Instance", why: "Reserved instances aren't available for lab accounts." }}
      />
    </RdsPage>
  );
}
