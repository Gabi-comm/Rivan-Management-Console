import Link from "next/link";
import { CheckCircle2, ExternalLink } from "lucide-react";
import type { ReactNode } from "react";
import { Breadcrumbs } from "@/components/vpc/ui";
import { btn, btnPrimary } from "@/components/vpc/styles";
import { RegionCards, type RegionCard } from "@/components/vpc/RegionCards";
import { REGIONS } from "@/lib/regions";
import { requireAccount } from "@/lib/session";
import { DASHBOARD_LEFT, DASHBOARD_RIGHT, type DashboardCard } from "@/lib/vpc-catalog";
import { parentRegion } from "@/lib/vpc-plan";
import { countsByRegion, runningInstancesByRegion } from "@/lib/vpc-store";

export const metadata = { title: "VPC dashboard" };

export default async function VpcDashboard() {
  const account = await requireAccount();
  const region = parentRegion(account.region);
  const regionName = REGIONS.find((r) => r.code === region)?.name ?? region;
  const counts = countsByRegion(account.id);
  counts.instance = runningInstancesByRegion(account.id);

  const toCard = (c: DashboardCard): RegionCard => ({
    label: c.label,
    href: c.href,
    count: counts[c.type]?.[region] ?? 0,
    byRegion: REGIONS.map((r) => ({ code: r.code, name: r.name, count: counts[c.type]?.[r.code] ?? 0 })),
  });

  return (
    <div>
      <Breadcrumbs items={[{ label: "VPC", href: "/console/vpc" }, { label: "VPC dashboard" }]} />
      <div className="grid gap-6 px-4 py-4 sm:px-6 xl:grid-cols-[1fr_300px]">
        <div className="min-w-0 space-y-5">
          <div className="flex flex-wrap items-center gap-3">
            <Link href="/console/vpc/vpcs/create" className={`${btnPrimary} py-1.5`}>
              Create VPC
            </Link>
            <Link href="/console/ec2/instances/launch" className={`${btn} py-1.5`}>
              Launch EC2 Instances
            </Link>
          </div>
          <p className="text-sm text-[#414d5c]">
            Note: Your Instances will launch in the {regionName} region.
          </p>
          <RegionCards
            regionName={regionName}
            left={DASHBOARD_LEFT.map(toCard)}
            right={DASHBOARD_RIGHT.map(toCard)}
          />
        </div>

        <aside className="space-y-4">
          <RailCard title="Service Health">
            <p className="text-sm font-bold">Current Status</p>
            <p className="mt-1 flex items-start gap-1.5 text-sm">
              <CheckCircle2 size={16} className="mt-0.5 shrink-0 text-[#00802f]" />
              Rivan VPC - {regionName}: Service is operating normally
            </p>
            <span className="mt-3 inline-flex items-center gap-1 text-sm font-bold text-link">
              View complete service health details <ExternalLink size={13} />
            </span>
          </RailCard>
          <RailCard title="Settings">
            <ul className="space-y-1.5 text-sm">
              <li><Link href="/console/vpc/vpcs" className="text-link hover:underline">Zones</Link></li>
              <li><Link href="/console/vpc/vpcs?tab=encryption" className="text-link hover:underline">VPC encryption controls</Link></li>
              <li><Link href="/console/vpc/dhcp-option-sets" className="text-link hover:underline">DHCP option sets</Link></li>
            </ul>
          </RailCard>
          <RailCard title="Additional Information">
            <ul className="space-y-1.5 text-sm">
              {["VPC Documentation", "All VPC Resources", "Forums", "Report an Issue"].map((l) => (
                <li key={l} className="inline-flex w-full items-center gap-1 text-link">
                  {l} <ExternalLink size={12} />
                </li>
              ))}
            </ul>
          </RailCard>
          <RailCard title="Network Manager">
            <p className="text-sm text-[#414d5c]">
              Network Manager lets you manage and monitor your network across Rivan regions and on-premises locations.
            </p>
            <span className={`${btn} mt-3`}>Get started with Network Manager</span>
          </RailCard>
        </aside>
      </div>
    </div>
  );
}

function RailCard({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="rounded-2xl border border-line bg-white p-4 shadow-sm">
      <h2 className="mb-2 text-base font-bold">{title}</h2>
      {children}
    </section>
  );
}
