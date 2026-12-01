import { InfoLink } from "@/components/console/InfoLink";
import Link from "next/link";
import type { ReactNode } from "react";
import { AlertTriangle, CheckCircle2, ExternalLink, Rocket, Settings2 } from "lucide-react";
import { Breadcrumbs } from "@/components/vpc/ui";
import { btn, btnPrimary } from "@/components/vpc/styles";
import { getCostSummary } from "@/lib/console-data";
import { list, recentEventCount, syncInstances } from "@/lib/rds";
import { RDS_SIMULATED, agent } from "@/lib/rds-agent";
import { requireAccount } from "@/lib/session";
import { parentRegion } from "@/lib/vpc-plan";
import { REGIONS } from "@/lib/regions";

export const metadata = { title: "RDS dashboard" };

function Card({ title, action, children, className = "" }: { title: ReactNode; action?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section className={`rounded-2xl border border-line bg-white px-5 py-4 shadow-sm ${className}`}>
      <div className="flex flex-wrap items-start gap-3">
        <h2 className="text-xl font-bold">{title}</h2>
        {action && <div className="ml-auto">{action}</div>}
      </div>
      <div className="mt-2">{children}</div>
    </section>
  );
}

const TIPS: [string, string, string][] = [
  ["Connect from RivanShell", "Private databases are reachable from RivanShell with the mysql and psql clients already installed. Open RivanShell from the console header.", "/console/rds/databases"],
  ["Protect your data with snapshots", "Take a manual snapshot before risky changes; restore it to a new DB instance in a few clicks.", "/console/rds/snapshots"],
  ["Tune your engine with a parameter group", "Create a custom parameter group to change settings like max_connections, then reboot to apply.", "/console/rds/parameter-groups"],
  ["Get emails when something happens", "An event subscription emails you about failures, backups and configuration changes.", "/console/rds/event-subscriptions"],
];

export default async function RdsDashboard() {
  const account = await requireAccount();
  const region = parentRegion(account.region);
  const instances = await syncInstances(account, region);
  const snapshots = list(account.id, region, "rds-snapshot");
  const recentEvents = recentEventCount(account.id, region);
  const healthy = await agent.health();
  const reg = REGIONS.find((r) => r.code === region);
  const regionName = reg ? `${reg.group} (${reg.name})` : region;
  const cost = getCostSummary(account.id);
  const bars = cost.history.map((b) => ({ label: b.label, v: Number(b["Relational Database Service"] ?? 0) }));
  const maxBar = Math.max(0.01, ...bars.map((b) => b.v));
  const tutorialDone = instances.length > 0 || snapshots.length > 0;

  const stat = (label: string, value: number, href: string) => (
    <div className="border-line px-0 sm:border-l sm:px-5 sm:first:border-0 sm:first:pl-0">
      <p className="text-sm font-bold">{label}</p>
      <Link href={href} className="mt-1 inline-block text-4xl underline decoration-1 underline-offset-8 hover:text-link">{value}</Link>
    </div>
  );

  return (
    <div>
      <Breadcrumbs items={[{ label: "RDS", href: "/console/rds" }, { label: "Dashboard" }]} />
      <div className="space-y-5 px-4 pb-12 pt-4 sm:px-6">
        <Card title={<>Welcome to Rivan RDS <InfoLink topic="welcome-to-rivan-rds" /></>}>
          <p className="text-sm text-[#414d5c]">
            Rivan Relational Database Service runs MySQL, MariaDB and PostgreSQL for you: setup, backups, snapshots and monitoring are handled by the console.
          </p>
          <div className="mt-4 grid gap-6 md:grid-cols-2">
            <div className="md:border-r md:border-line md:pr-6">
              <Rocket size={40} className="text-link" strokeWidth={1.4} />
              <p className="mt-3 text-sm text-[#414d5c]">Create with Easy create in seconds</p>
              <p className="text-sm">Create a database with recommended settings to get started quickly. You can change them later.</p>
              <Link href="/console/rds/databases/create?mode=easy" className={`${btnPrimary} mt-4`}><Rocket size={15} /> Create</Link>
            </div>
            <div>
              <Settings2 size={40} className="text-link" strokeWidth={1.4} />
              <p className="mt-3 text-sm text-[#414d5c]">Create with full configuration</p>
              <p className="text-sm">Choose the engine (MySQL, MariaDB or PostgreSQL), instance class, networking, backups and more, or restore a snapshot.</p>
              <div className="mt-4 flex flex-wrap items-center gap-3">
                <Link href="/console/rds/databases/create?mode=standard" className={btn}>Create</Link>
                <Link href="/console/rds/snapshots" className="text-sm font-bold hover:text-link">Restore from snapshot</Link>
              </div>
            </div>
          </div>
        </Card>

        <div className="grid gap-5 xl:grid-cols-[1fr_380px]">
          <div className="min-w-0 space-y-5">
            <Card title="Service overview" action={<Link href="/console/billing" className={btn}>View costs <ExternalLink size={14} /></Link>}>
              <p className="text-sm text-[#414d5c]">Viewing data from {regionName} ({region}) Region.</p>
              <div className="mt-4 grid gap-4 sm:grid-cols-4">
                {stat("DB clusters", 0, "/console/rds/databases")}
                {stat("DB instances", instances.length, "/console/rds/databases")}
                {stat("Snapshots", snapshots.length, "/console/rds/snapshots")}
                {stat("Recent events", recentEvents, "/console/rds/events")}
              </div>
            </Card>

            <Card title="Service health" action={<Link href="/console/cloudwatch" className={btn}>View CloudWatch <ExternalLink size={14} /></Link>}>
              <table className="w-full text-sm">
                <thead><tr className="border-b border-line text-left"><th className="py-2 pr-4 font-semibold">Current status</th><th className="py-2 font-semibold">Details</th></tr></thead>
                <tbody>
                  <tr>
                    <td className="py-2 pr-4">
                      {RDS_SIMULATED ? (
                        <span className="inline-flex items-center gap-1.5 text-[#8a4b00]"><AlertTriangle size={15} /> Rivan RDS ({region})</span>
                      ) : healthy ? (
                        <span className="inline-flex items-center gap-1.5 text-[#00802f]"><CheckCircle2 size={15} /> Rivan RDS ({region})</span>
                      ) : (
                        <span className="inline-flex items-center gap-1.5 text-[#db0000]"><AlertTriangle size={15} /> Rivan RDS ({region})</span>
                      )}
                    </td>
                    <td className="py-2">
                      {RDS_SIMULATED ? "Simulation mode: the RDS agent isn't configured here." : healthy ? "Service is operating normally" : "The RDS agent isn't responding. New databases can't be created."}
                    </td>
                  </tr>
                </tbody>
              </table>
            </Card>

            <Card title="Recommended for you">
              <ul className="divide-y divide-line">
                {TIPS.map(([title, body, href]) => (
                  <li key={title} className="py-3">
                    <p className="font-bold">{title}</p>
                    <p className="text-sm">{body} <Link href={href} className="text-link underline">Open</Link></p>
                  </li>
                ))}
              </ul>
            </Card>
          </div>

          <div className="space-y-5">
            <Card title="Explore RDS">
              <p className="text-sm">In this activity, you learn how to create a database. To begin, choose <b>Start tutorial</b>.</p>
              <p className="mt-3 text-sm text-[#414d5c]">Status</p>
              <p className="text-sm">
                {tutorialDone ? <span className="inline-flex items-center gap-1 text-[#00802f]"><CheckCircle2 size={14} /> Complete</span> : "Not started"}
              </p>
              <p className="mt-3 text-sm text-[#414d5c]">Estimated duration</p>
              <p className="text-sm">2–5 minutes</p>
              <Link href="/console/rds/databases/create?mode=easy" className={`${btn} mt-3`}>Start tutorial</Link>
            </Card>

            <Card title="RDS costs">
              <p className="text-sm"><b>Date range:</b> Past 6 months &nbsp; <b>Region:</b> Global</p>
              <p className="mt-3 text-sm font-bold">This month so far</p>
              <p className="text-2xl underline decoration-1 underline-offset-4">${(bars.at(-1)?.v ?? 0).toFixed(2)} <span className="text-xs">USD</span></p>
              <p className="mt-4 text-sm font-bold">Cost ($)</p>
              <div className="mt-2 flex h-40 items-end gap-2 border-b border-line" role="img" aria-label="RDS cost by month">
                {bars.map((b) => (
                  <div key={b.label} className="flex flex-1 flex-col items-center justify-end gap-1" title={`${b.label}: $${b.v.toFixed(4)}`}>
                    <div className="w-full rounded-t bg-[#688ae8]" style={{ height: `${Math.max(b.v > 0 ? 2 : 0, (b.v / maxBar) * 100)}%` }} />
                  </div>
                ))}
              </div>
              <div className="mt-1 flex gap-2 text-center text-[11px] text-muted">{bars.map((b) => <span key={b.label} className="flex-1">{b.label}</span>)}</div>
              <p className="mt-2 flex items-center gap-1.5 text-xs"><span className="h-2.5 w-2.5 rounded-sm bg-[#688ae8]" /> {region}</p>
              <div className="mt-3 border-t border-line pt-3 text-center">
                <Link href="/console/billing" className="text-sm underline hover:text-link">Analyze your costs in Billing and Cost Management</Link>
              </div>
            </Card>

            <Card title="Additional information">
              <ul className="space-y-1.5 pl-4 text-sm">
                {[
                  ["Create a database", "/console/rds/databases/create"], ["Snapshots and restore", "/console/rds/snapshots"],
                  ["Automated backups", "/console/rds/automated-backups"], ["Parameter groups", "/console/rds/parameter-groups"],
                  ["Subnet groups", "/console/rds/subnet-groups"], ["Database Insights", "/console/cloudwatch/database-insights"],
                  ["Pricing", "/console/billing"],
                ].map(([l, h]) => <li key={h} className="list-disc"><Link href={h} className="underline hover:text-link">{l}</Link></li>)}
              </ul>
            </Card>

            <Card title="Try the newest engines">
              <p className="text-sm">Rivan RDS includes PostgreSQL 17 and MySQL 8.4, the latest long-term releases. Create a test database to try new features before you upgrade.</p>
              <Link href="/console/rds/databases/create?mode=standard" className={`${btn} mt-3`}>Create a test database</Link>
            </Card>
          </div>
        </div>
      </div>
    </div>
  );
}
