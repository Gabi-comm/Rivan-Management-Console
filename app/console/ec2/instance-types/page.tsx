import { InfoLink } from "@/components/console/InfoLink";
import { formatHourly } from "@/components/ec2/format";
import { ResourceTable, type TableRow } from "@/components/vpc/ResourceTable";
import { Breadcrumbs } from "@/components/vpc/ui";
import { INSTANCE_TYPES, computeRate } from "@/lib/ec2-catalog";
import { REGIONS } from "@/lib/regions";
import { requireAccount } from "@/lib/session";
import { parentRegion } from "@/lib/vpc-plan";

export const metadata = { title: "Instance types" };

export default async function InstanceTypesPage() {
  const account = await requireAccount();
  const region = parentRegion(account.region);
  const regionName = REGIONS.find((r) => r.code === region)?.name ?? region;

  const columns = [
    "Instance type",
    "Family",
    "vCPUs",
    "Memory (GiB)",
    "Network performance",
    "On-demand Linux price/hr",
    "Free tier eligible",
  ];

  const rows: TableRow[] = INSTANCE_TYPES.map((t) => {
    const rate = computeRate(t.name, undefined, region);
    return {
      id: t.name,
      search: `${t.name} ${t.family} ${t.vcpu} ${t.memoryGiB} ${t.network} ${t.freeTier ? "free tier" : ""}`,
      cells: [
        <span key="name" className="font-mono text-xs font-bold">{t.name}</span>,
        t.family,
        String(t.vcpu),
        `${t.memoryGiB} GiB`,
        t.network,
        formatHourly(rate),
        t.freeTier ? (
          <span key="ft" className="rounded bg-[#e6f4ea] px-2 py-0.5 text-xs font-bold text-[#00802f]">
            Yes
          </span>
        ) : (
          "No"
        ),
      ],
    };
  });

  return (
    <div>
      <Breadcrumbs items={[{ label: "EC2", href: "/console/ec2" }, { label: "Instance types" }]} />
      <div className="px-4 pb-10 pt-4 sm:px-6">
        <div className="mb-4">
          <h1 className="text-2xl font-bold">
            Instance types <InfoLink topic="instance-types" />
          </h1>
          <p className="mt-1 text-sm text-[#414d5c]">
            Showing on-demand Linux pricing for {regionName} ({region}). Windows AMIs add a per-vCPU license fee.
          </p>
        </div>

        <ResourceTable
          title="Available instance types"
          columns={columns}
          rows={rows}
          noun="instance types"
        />
      </div>
    </div>
  );
}
