import { RdsPage } from "@/components/rds/RdsStaticPages";
import { StaticTable } from "@/components/vpc/StaticTable";
import { list } from "@/lib/rds";
import { RDS_CA } from "@/lib/rds-catalog";
import { requireAccount } from "@/lib/session";
import { parentRegion } from "@/lib/vpc-plan";

export const metadata = { title: "Certificate update" };

export default async function CertificateUpdatePage() {
  const account = await requireAccount();
  const rows = list(account.id, parentRegion(account.region), "rds-instance").map((r) => ({
    id: r.id,
    cells: [r.name, String(r.data.ca ?? RDS_CA.current), RDS_CA.expires, "Up to date"],
    details: [["Note", "This certificate authority is valid until 2061, so no update is needed."]] as [string, string][],
  }));
  return (
    <RdsPage crumb="Certificate update">
      <StaticTable
        title="Databases requiring certificate update"
        description={`All DB instances use ${RDS_CA.current}, valid until ${RDS_CA.expires}. Nothing needs to be rotated.`}
        columns={["DB identifier", "Certificate authority", "CA expiry date", "Status"]}
        rows={rows}
        empty="No databases"
        refresh
      />
    </RdsPage>
  );
}
