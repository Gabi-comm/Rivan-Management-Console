import Link from "next/link";
import type { ReactNode } from "react";
import { ArrowRight, Cpu, ExternalLink, FileText, Filter, Globe, Network, ScrollText, ShieldAlert, Activity, Settings2 } from "lucide-react";
import { btnPrimary } from "./styles";

const CREATE = "/console/vpc/dns-firewall-rule-groups?list=1&create=1";

const STEPS: { icon: ReactNode; title: string; body: string }[] = [
  {
    icon: <FileText size={56} strokeWidth={1.2} />,
    title: "Step 1: Create a rule group",
    body: "A rule group decides how DNS Firewall inspects and filters the DNS queries that leave your VPC.",
  },
  {
    icon: <Settings2 size={56} strokeWidth={1.2} />,
    title: "Step 2: Add rules to the rule group",
    body:
      "Each rule pairs a domain list with an action. A matching query can be allowed, allowed with an alert, or blocked with an empty answer, a \"doesn't exist\" answer or another domain of your choice.",
  },
  {
    icon: <Network size={56} strokeWidth={1.2} />,
    title: "Step 3: Associate the rule group with VPCs",
    body: "Associate the rule group with the VPCs you want to protect. DNS Firewall then applies its rules to their outgoing queries.",
  },
];

const RELATED: [string, string, string][] = [
  ["VPC", "/console/vpc", "Launch resources into virtual networks you define. DNS Firewall protects their DNS traffic."],
  ["Domain lists", "/console/vpc/dns-firewall-domain-lists", "The domains your rules match, including lists Rivan maintains for known threats."],
  ["Network Firewall", "/console/vpc/firewalls", "Filter the rest of your VPC traffic, not just DNS, with stateful firewall rules."],
  ["S3", "/console/s3", "Keep DNS Firewall query logs in a bucket for later analysis."],
];

function Flow({ icon, label, sub, accent }: { icon: ReactNode; label: string; sub: string; accent?: boolean }) {
  return (
    <div className={`flex min-w-0 flex-col items-center rounded-lg px-2 py-3 text-center ${accent ? "border border-t-4 border-line border-t-[#ed7100] bg-white shadow-sm" : ""}`}>
      <span className={accent ? "text-[#ed7100]" : "text-[#414d5c]"}>{icon}</span>
      <span className="mt-2 text-xs font-bold">{label}</span>
      <span className="mt-0.5 text-[11px] leading-snug text-[#414d5c]">{sub}</span>
    </div>
  );
}
const Arrow = () => <ArrowRight size={16} className="hidden shrink-0 self-center text-[#8c8c94] md:block" aria-hidden />;

function Card({ title, children }: { title: ReactNode; children: ReactNode }) {
  return (
    <section className="rounded-xl border border-line bg-white p-5 text-[#0f141a] shadow-sm">
      <h2 className="text-xl font-bold">{title}</h2>
      <div className="mt-3">{children}</div>
    </section>
  );
}

/** Shown on Rule groups until the first rule group exists. */
export function DnsFirewallLanding() {
  return (
    <div>
      <div className="relative overflow-hidden bg-[#0f141a] text-white">
        <div className="pointer-events-none absolute inset-0 bg-[radial-gradient(ellipse_at_15%_130%,rgba(237,113,0,0.22),transparent_55%)]" />
        <div className="relative mx-auto grid max-w-6xl gap-8 px-4 pb-24 pt-10 sm:px-6 lg:grid-cols-[1fr_380px]">
          <div>
            <p className="text-sm text-white/80">Security, Identity, and Compliance</p>
            <h1 className="mt-3 text-3xl font-bold leading-tight sm:text-[40px]">Rivan DNS Firewall</h1>
            <p className="mt-1 text-2xl leading-snug text-white/90 sm:text-[34px]">Filter the DNS queries that leave your VPCs</p>
            <p className="mt-5 max-w-2xl text-[15px] leading-relaxed text-white/80">
              Write reusable rules that allow, alert on or block outbound DNS queries, so instances can&apos;t look up malware,
              phishing or command-and-control domains.
            </p>
          </div>
          <div className="lg:mt-10">
            <Card title="Get started">
              <p className="text-[15px] text-[#414d5c]">Create a rule group to block or allow specific DNS queries.</p>
              <Link href={CREATE} className={`${btnPrimary} mt-4 py-1.5`}>
                Create rule group
              </Link>
            </Card>
          </div>
        </div>
      </div>

      <div className="mx-auto grid max-w-6xl gap-6 px-4 pb-12 sm:px-6 lg:grid-cols-[1fr_380px]">
        <div className="-mt-16 min-w-0 space-y-8">
          <section className="relative rounded-xl border border-line bg-white p-5 shadow-sm">
            <div className="rounded-lg border border-dashed border-[#ed7100]/60 bg-[#fffaf5] p-3">
              <div className="grid gap-2 md:flex md:items-stretch">
                <Flow icon={<Cpu size={30} strokeWidth={1.4} />} label="Instances" sub="Send DNS queries out of the VPC" />
                <Arrow />
                <Flow icon={<ShieldAlert size={30} strokeWidth={1.4} />} label="DNS Firewall" sub="Inspects and filters queries" accent />
                <Arrow />
                <Flow icon={<ScrollText size={30} strokeWidth={1.4} />} label="Rule group" sub="Rules for associated VPCs" />
                <Arrow />
                <Flow icon={<Filter size={30} strokeWidth={1.4} />} label="Filter & manage" sub="Allow, alert or block" />
                <Arrow />
                <Flow icon={<Activity size={30} strokeWidth={1.4} />} label="Monitor" sub="Alerts and query logs" />
                <Arrow />
                <Flow icon={<Globe size={30} strokeWidth={1.4} />} label="Queries" sub="Allowed queries get their answer" />
              </div>
            </div>
            <p className="mt-3 text-center text-xs text-[#414d5c]">
              Query logs can go to an <Link href="/console/s3" className="underline">S3 bucket</Link>.
            </p>
          </section>

          <section>
            <h2 className="text-2xl font-bold">How it works</h2>
            <div className="mt-4 space-y-6 rounded-xl border border-line bg-white p-6 shadow-sm">
              {STEPS.map((s) => (
                <div key={s.title} className="grid items-center gap-4 sm:grid-cols-[180px_1fr]">
                  <div className="flex justify-center text-[#5b78c7]">{s.icon}</div>
                  <div>
                    <h3 className="text-lg font-bold">{s.title}</h3>
                    <p className="mt-1 text-[15px] leading-relaxed text-[#414d5c]">{s.body}</p>
                  </div>
                </div>
              ))}
            </div>
          </section>

          <section className="rounded-xl border border-line bg-white p-5 shadow-sm">
            <h2 className="text-xl font-bold">Related services</h2>
            <div className="mt-4 grid gap-x-8 gap-y-5 sm:grid-cols-2">
              {RELATED.map(([name, href, body]) => (
                <div key={href} className="sm:[&:nth-child(odd)]:border-r sm:[&:nth-child(odd)]:border-line sm:[&:nth-child(odd)]:pr-8">
                  <Link href={href} className="font-bold underline decoration-1 underline-offset-4 hover:text-link">{name}</Link>
                  <p className="mt-1 text-sm leading-relaxed text-[#414d5c]">{body}</p>
                </div>
              ))}
            </div>
          </section>
        </div>

        <aside className="relative z-10 space-y-6 lg:-mt-12">
          <Card title="Pricing">
            <Link href="/console/billing" className="inline-flex items-center gap-1.5 underline decoration-1 underline-offset-4 hover:text-link">
              View pricing <ExternalLink size={14} />
            </Link>
          </Card>
          <Card title="More resources">
            <ul className="list-disc space-y-1 pl-5">
              <li><Link href="/console/vpc/dns-firewall-domain-lists" className="underline decoration-1 underline-offset-4 hover:text-link">Domain lists</Link></li>
              <li><Link href="/console/vpc/dns-firewall-rule-groups?list=1" className="underline decoration-1 underline-offset-4 hover:text-link">Rule groups list</Link></li>
              <li><Link href="/console/vpc/firewalls" className="underline decoration-1 underline-offset-4 hover:text-link">Network Firewall</Link></li>
            </ul>
          </Card>
        </aside>
      </div>
    </div>
  );
}
