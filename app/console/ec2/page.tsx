import Link from "next/link";
import { AlertTriangle, CheckCircle2, ExternalLink } from "lucide-react";
import type { ReactNode } from "react";
import { Breadcrumbs, Panel } from "@/components/vpc/ui";
import { btn, btnPrimary } from "@/components/vpc/styles";
import { RefreshButton } from "@/components/vpc/VpcList";
import { ec2Counts, launchOptions } from "@/lib/ec2-store";
import { REGIONS } from "@/lib/regions";
import { requireAccount } from "@/lib/session";
import { parentRegion } from "@/lib/vpc-plan";

export const metadata = { title: "EC2 Dashboard" };

export default async function Ec2DashboardPage() {
  const account = await requireAccount();
  const region = parentRegion(account.region);
  const regionName = REGIONS.find((r) => r.code === region)?.name ?? region;
  const counts = ec2Counts(account, region);
  const options = launchOptions(account, region);

  const tiles = [
    { label: "Instances (running)", count: counts.instancesRunning, href: "/console/ec2/instances" },
    { label: "Instances", count: counts.instances, href: "/console/ec2/instances" },
    { label: "Key pairs", count: counts.keyPairs, href: "/console/ec2/key-pairs" },
    { label: "Volumes", count: counts.volumes, href: "/console/ec2/volumes" },
    { label: "Security groups", count: counts.securityGroups, href: "/console/vpc/security-groups" },
    { label: "Elastic IPs", count: counts.elasticIps, href: "/console/vpc/elastic-ips" },
  ];

  return (
    <div>
      <Breadcrumbs items={[{ label: "EC2", href: "/console/ec2" }, { label: "Dashboard" }]} />
      <div className="grid gap-6 px-4 py-4 sm:px-6 xl:grid-cols-[1fr_300px]">
        <div className="min-w-0 space-y-5">
          <h1 className="text-2xl font-bold">EC2 Dashboard</h1>

          <Panel
            title="Resources"
            actions={<RefreshButton />}
          >
            <p className="text-sm text-muted">
              You are using the following Rivan EC2 resources in the {regionName} ({region}) region:
            </p>
            <div className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {tiles.map((t) => (
                <Link
                  key={t.label}
                  href={t.href}
                  className="group rounded-xl border border-[#c6c6cd] bg-white px-4 py-3.5 transition hover:border-link hover:bg-[#f0f7ff]"
                >
                  <div className="text-sm font-bold text-link group-hover:underline">{t.label}</div>
                  <div className="mt-1.5 text-2xl font-bold text-[#0f141a]">{t.count}</div>
                </Link>
              ))}
            </div>
          </Panel>

          <Panel title="Launch instance">
            <p className="text-sm text-[#414d5c]">
              To get started, launch a Rivan EC2 instance, which is a virtual server in your lab VPC.
            </p>
            <div className="mt-4 flex flex-wrap items-center gap-3">
              <Link href="/console/ec2/instances/launch" className={`${btnPrimary} py-1.5`}>
                Launch instance
              </Link>
              <Link href="/console/ec2/ami-catalog" className={`${btn} py-1.5`}>
                Browse AMI Catalog
              </Link>
            </div>
            <p className="mt-3 text-xs text-muted">
              Note: Your instances will launch in the {regionName} region.
            </p>
          </Panel>
        </div>

        <aside className="space-y-4">
          <RailCard title="Service health">
            <p className="text-sm font-bold">Current status</p>
            <p className="mt-1 flex items-start gap-1.5 text-sm">
              <CheckCircle2 size={16} className="mt-0.5 shrink-0 text-[#00802f]" aria-hidden />
              Rivan EC2 - {regionName}: Service is operating normally
            </p>
            <span className="mt-3 inline-flex items-center gap-1 text-sm font-bold text-link">
              View complete service health details <ExternalLink size={13} aria-hidden />
            </span>
          </RailCard>

          <RailCard title="Account attributes">
            <dl className="space-y-2 text-sm">
              <div>
                <dt className="text-xs font-bold text-[#414d5c]">Region</dt>
                <dd>{regionName} ({region})</dd>
              </div>
              <div>
                <dt className="text-xs font-bold text-[#414d5c]">Account ID</dt>
                <dd className="font-mono text-xs">{account.accountId}</dd>
              </div>
              <div>
                <dt className="text-xs font-bold text-[#414d5c]">VPCs in region</dt>
                <dd>{options.vpcs.length}</dd>
              </div>
            </dl>
            {options.vpcs.length === 0 && (
              <div className="mt-3 rounded-lg border border-[#d4a017] bg-[#fffce9] p-2.5 text-xs text-[#7a5b00]">
                <p className="flex items-start gap-1.5 font-bold">
                  <AlertTriangle size={14} className="mt-0.5 shrink-0" aria-hidden />
                  No VPC found in {regionName}
                </p>
                <p className="mt-1">Create a VPC with subnets before launching EC2 instances.</p>
                <Link
                  href="/console/vpc/vpcs/create"
                  className="mt-2 inline-block font-bold text-link underline"
                >
                  Create VPC
                </Link>
              </div>
            )}
          </RailCard>

          <RailCard title="Explore">
            <ul className="space-y-1.5 text-sm">
              <li>
                <Link href="/console/ec2/instance-types" className="text-link hover:underline">
                  Instance types & pricing
                </Link>
              </li>
              <li>
                <Link href="/console/ec2/ami-catalog" className="text-link hover:underline">
                  AMI Catalog
                </Link>
              </li>
              <li>
                <Link href="/console/ec2/key-pairs" className="text-link hover:underline">
                  Manage key pairs
                </Link>
              </li>
              <li>
                <Link href="/console/vpc" className="text-link hover:underline">
                  VPC Dashboard
                </Link>
              </li>
            </ul>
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
