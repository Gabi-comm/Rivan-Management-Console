import { InfoBanner, RdsPage } from "@/components/rds/RdsStaticPages";
import { StaticTable } from "@/components/vpc/StaticTable";

export const metadata = { title: "Exports in Amazon S3" };

export default function ExportsPage() {
  return (
    <RdsPage crumb="Exports in Amazon S3">
      <InfoBanner title="Exports need Rivan S3">Snapshot exports write Parquet files to an S3 bucket. They become available when Rivan S3 is released.</InfoBanner>
      <StaticTable
        title="Exports in Amazon S3"
        columns={["Name", "Source type", "Status", "S3 bucket", "Source"]}
        rows={[]}
        empty="No exports created, create an export from a specific snapshot"
        refresh
      />
    </RdsPage>
  );
}
