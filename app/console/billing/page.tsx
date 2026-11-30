import Link from "next/link";
import type { ReactNode } from "react";
import { CostChart } from "@/components/console/CostChart";
import { RefreshButton } from "@/components/vpc/VpcList";
import { Breadcrumbs, Panel } from "@/components/vpc/ui";
import { billingView, recordVisit } from "@/lib/console-data";
import { usd } from "@/lib/cost";
import { COST_SERVICES } from "@/lib/pricing";
import { REGIONS } from "@/lib/regions";
import { requireAccount } from "@/lib/session";

export const metadata = { title: "Billing and Cost Management" };

const HOURS_PER_MONTH = 730;
const rate = (n: number) => `$${n < 0.01 ? n.toFixed(4) : n.toFixed(3)}/hr`;
const when = (ms: number) => new Date(ms).toISOString().slice(0, 16).replace("T", " ") + " UTC";

/** Where each service's resources live, so a bill line links back to its console. */
const SERVICE_HREF: Record<string, string> = {
  "Relational Database Service": "/console/rds/databases",
  "Elastic Kubernetes Service": "/console/eks/clusters",
  "EC2 - Compute": "/console/ec2/instances",
  "EC2 - Other": "/console/ec2/volumes",
  "Virtual Private Cloud": "/console/vpc",
  S3: "/console/s3",
};

export default async function BillingPage() {
  const account = await requireAccount();
  recordVisit(account.id, "billing");
  const { now, summary, lines } = billingView(account.id);
  const running = lines.filter((l) => l.stoppedAt === null);
  const monthName = new Date(now).toLocaleString("en-US", { month: "long", year: "numeric", timeZone: "UTC" });
  const current = summary.history.at(-1);

  const byService = COST_SERVICES.map((s) => {
    const mine = lines.filter((l) => (COST_SERVICES.some((c) => c.name === l.service) ? l.service : "Others") === s.name);
    return {
      ...s,
      monthToDate: Number(current?.[s.name] ?? 0),
      hourly: mine.filter((l) => l.stoppedAt === null).reduce((sum, l) => sum + l.hourlyRate, 0),
      resources: mine.filter((l) => l.stoppedAt === null).length,
    };
  }).filter((s) => s.monthToDate > 0 || s.resources > 0);

  return (
    <div>
      <Breadcrumbs items={[{ label: "Billing and Cost Management", href: "/console/billing" }, { label: "Home" }]} />
      <div className="space-y-5 px-4 pb-10 pt-4 sm:px-6">
        <div className="flex flex-wrap items-center gap-3">
          <h1 className="text-2xl font-bold">Billing and Cost Management</h1>
          <div className="ml-auto">
            <RefreshButton />
          </div>
        </div>
        <p className="max-w-3xl text-sm text-muted">
          Lab costs for account {account.accountId}, calculated from the hourly rate of every resource while it runs.
          Months are in UTC. Nothing is charged: Rivan doesn&apos;t take payments.
        </p>

        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
          <Stat label={`Month-to-date cost (${monthName})`} value={usd(summary.monthToDate)} />
          <Stat label="Forecasted month-end cost" value={usd(summary.forecast)} hint="Month-to-date plus running resources until the month ends." />
          <Stat label="Last month's total" value={usd(summary.lastMonth)} />
          <Stat
            label="Running now"
            value={`${usd(summary.runningHourly)}/hr`}
            hint={`${running.length} billable resource${running.length === 1 ? "" : "s"}, about ${usd(summary.runningHourly * HOURS_PER_MONTH)} per month.`}
          />
        </div>

        <Panel title="Cost by month" count="(last 6 months)">
          <CostChart summary={summary} height="h-72" />
        </Panel>

        <Panel title="Cost by service" count={`(${monthName})`}>
          {byService.length === 0 ? (
            <Empty>No costs this month. Create a VPC with a NAT gateway, launch an EC2 instance, an RDS database or an S3 bucket to see costs here.</Empty>
          ) : (
            <Table columns={["Service", "Month-to-date", "Share", "Running resources", "Current rate"]}>
              {byService.map((s) => (
                <tr key={s.name} className="border-t border-line">
                  <td className="px-3 py-2">
                    <span className="mr-2 inline-block size-2.5 rounded-sm align-middle" style={{ background: s.color }} aria-hidden />
                    {SERVICE_HREF[s.name] ? <Link href={SERVICE_HREF[s.name]} className="text-link hover:underline">{s.name}</Link> : s.name}
                  </td>
                  <td className="px-3 py-2 font-mono">{usd(s.monthToDate)}</td>
                  <td className="px-3 py-2">{summary.monthToDate > 0 ? `${((s.monthToDate / summary.monthToDate) * 100).toFixed(1)}%` : "–"}</td>
                  <td className="px-3 py-2">{s.resources}</td>
                  <td className="px-3 py-2 font-mono">{s.resources ? rate(s.hourly) : "–"}</td>
                </tr>
              ))}
            </Table>
          )}
        </Panel>

        <Panel title="Billable resources" count={`(${lines.length})`}>
          <p className="mb-3 text-sm text-muted">Everything that was billed this month, including resources that have since stopped.</p>
          {lines.length === 0 ? (
            <Empty>No billable resources this month.</Empty>
          ) : (
            <Table columns={["Resource", "Type", "Service", "Region", "Rate", "Status", "Month-to-date"]}>
              {lines.map((l) => (
                <tr key={l.id} className="border-t border-line">
                  <td className="px-3 py-2">{l.name}</td>
                  <td className="px-3 py-2">{l.type}</td>
                  <td className="px-3 py-2">{l.service}</td>
                  <td className="px-3 py-2">{REGIONS.find((r) => r.code === l.region)?.name ?? l.region}</td>
                  <td className="px-3 py-2 font-mono">{rate(l.hourlyRate)}</td>
                  <td className="px-3 py-2">
                    {l.stoppedAt === null ? (
                      <span className="font-bold text-[#037f0c]">Running since {when(l.startedAt)}</span>
                    ) : (
                      <span className="text-muted">Stopped {when(l.stoppedAt)}</span>
                    )}
                  </td>
                  <td className="px-3 py-2 font-mono">{usd(l.monthToDate)}</td>
                </tr>
              ))}
            </Table>
          )}
        </Panel>

        <Panel title="Monthly totals">
          <Table columns={["Month", "Total"]}>
            {[...summary.history].reverse().map((m) => (
              <tr key={m.month} className="border-t border-line">
                <td className="px-3 py-2">{m.label}</td>
                <td className="px-3 py-2 font-mono">{usd(m.total)}</td>
              </tr>
            ))}
          </Table>
        </Panel>
      </div>
    </div>
  );
}

function Stat({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <div className="rounded-2xl border border-line bg-white px-5 py-4 shadow-sm">
      <p className="text-sm font-bold text-[#414d5c]">{label}</p>
      <p className="mt-2 text-3xl font-bold">{value}</p>
      {hint && <p className="mt-1 text-xs text-muted">{hint}</p>}
    </div>
  );
}

function Table({ columns, children }: { columns: string[]; children: ReactNode }) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[560px] text-left text-sm">
        <thead>
          <tr className="text-[#414d5c]">
            {columns.map((c) => (
              <th key={c} className="whitespace-nowrap px-3 py-2 font-bold">{c}</th>
            ))}
          </tr>
        </thead>
        <tbody>{children}</tbody>
      </table>
    </div>
  );
}

function Empty({ children }: { children: ReactNode }) {
  return <p className="py-6 text-center text-sm text-muted">{children}</p>;
}
