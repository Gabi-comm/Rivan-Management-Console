import { InfoBanner, RdsPage } from "@/components/rds/RdsStaticPages";
import { StaticTable } from "@/components/vpc/StaticTable";

export const metadata = { title: "Zero-ETL integrations" };

export default function ZeroEtlPage() {
  return (
    <RdsPage crumb="Zero-ETL integrations">
      <InfoBanner title="No analytics target yet">
        A zero-ETL integration copies data from a database into a data warehouse automatically. Rivan doesn&apos;t have a data warehouse service yet, so there&apos;s nothing to connect to.
      </InfoBanner>
      <StaticTable
        title="Zero-ETL integrations"
        columns={["Integration identifier", "Status", "Source", "Target", "Created"]}
        rows={[]}
        empty="No zero-ETL integrations"
        refresh
        externalCreate={{ label: "Create zero-ETL integration", why: "Needs a data warehouse service, which Rivan doesn't have yet." }}
      />
    </RdsPage>
  );
}
