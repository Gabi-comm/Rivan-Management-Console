import { CevSteps, InfoBanner, LinkButton, RdsPage } from "@/components/rds/RdsStaticPages";
import { StaticTable } from "@/components/vpc/StaticTable";

export const metadata = { title: "Custom engine versions" };

export default function CevPage() {
  return (
    <RdsPage crumb="Custom engine versions">
      <InfoBanner title="Lab accounts use the standard engines" action={<LinkButton href="/console/rds/databases/create">Create database</LinkButton>}>
        Custom engine versions need licensed media like SQL Server or Oracle installers. Rivan RDS runs the open-source MySQL, MariaDB and PostgreSQL engines.
      </InfoBanner>
      <section className="rounded-2xl border border-line bg-white px-5 py-4 shadow-sm">
        <h2 className="text-xl font-bold">Custom engine versions for RDS Custom</h2>
        <CevSteps />
      </section>
      <StaticTable
        title="Custom engine versions"
        columns={["Name", "Engine", "Engine version", "Status", "Created"]}
        rows={[]}
        empty="No custom engine versions"
        refresh
        externalCreate={{ label: "Create custom engine version", why: "Custom engine versions aren't available in Rivan RDS." }}
      />
    </RdsPage>
  );
}
