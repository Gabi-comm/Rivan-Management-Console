import Link from "next/link";
import type { ReactNode } from "react";
import { ArrowRight, Boxes, Cloud, Database, ExternalLink, LogIn, Network, Server, Target } from "lucide-react";
import { ServiceIcon } from "@/components/console/ServiceIcon";
import { PrivateLinkStart } from "@/components/vpc/PrivateLinkStart";
import { SERVICES } from "@/lib/services";

export const metadata = { title: "PrivateLink and Lattice" };

const BENEFITS = [
  ["Security", "Traffic stays on private addresses inside Rivan's network, so your services never need a public endpoint."],
  ["Scalability", "Add VPCs, services and resources to a service network without re-planning CIDR blocks or peering."],
  ["Simplified management", "A service network handles routing and access rules for every service in it, so there's no service mesh to run."],
  ["Observability", "See which clients call which services, and spot failing targets from their health checks."],
  ["On-premises access", "Reach shared resources and service networks from your own data center over a VPN."],
];

const RELATED: { slug: string; href: string; name: string; description: string }[] = [
  ...SERVICES.filter((s) => ["ec2", "rds", "s3"].includes(s.slug)).map((s) => ({
    slug: s.slug, href: `/console/${s.slug}`, name: s.name, description: s.description,
  })),
  { slug: "vpc", href: "/console/vpc/security-groups", name: "Security groups", description: "Control which traffic reaches endpoints and resource gateways." },
  { slug: "vpc", href: "/console/vpc/target-groups", name: "Target groups", description: "Send Lattice service traffic to instances, IP addresses or functions." },
  { slug: "billing", href: "/console/billing", name: "Billing and Cost Management", description: "Track what your endpoints and gateways cost." },
];

function Card({ title, children }: { title: ReactNode; children: ReactNode }) {
  return (
    <section className="rounded-xl border border-line bg-white p-5 shadow-sm">
      <h2 className="text-xl font-bold">{title}</h2>
      <div className="mt-2">{children}</div>
    </section>
  );
}

function LinkList({ items }: { items: [string, string][] }) {
  return (
    <ul className="divide-y divide-line">
      {items.map(([label, href]) => (
        <li key={href}>
          <Link href={href} className="block py-2.5 text-[15px] underline decoration-1 underline-offset-4 hover:text-link">
            {label}
          </Link>
        </li>
      ))}
    </ul>
  );
}

function Node({ icon, label, href, accent }: { icon: ReactNode; label: string; href: string; accent?: boolean }) {
  return (
    <Link
      href={href}
      className={`flex items-center gap-3 rounded-lg border bg-white px-3 py-3 text-sm font-semibold shadow-sm transition hover:border-link hover:text-link ${
        accent ? "border-t-4 border-t-[#0972d3] border-line" : "border-line"
      }`}
    >
      <span className="grid h-9 w-9 shrink-0 place-items-center rounded-full border border-[#0f141a]/70">{icon}</span>
      {label}
    </Link>
  );
}

const Arrow = () => (
  <div className="flex items-center justify-center text-[#8c8c94]" aria-hidden>
    <ArrowRight size={22} className="hidden md:block" />
    <ArrowRight size={22} className="rotate-90 md:hidden" />
  </div>
);

export default function PrivateLinkGettingStarted() {
  return (
    <div>
      {/* Hero */}
      <div className="relative overflow-hidden bg-[#0f141a] text-white">
        <div className="pointer-events-none absolute inset-0 bg-[radial-gradient(ellipse_at_80%_120%,rgba(9,114,211,0.35),transparent_60%)]" />
        <div className="relative mx-auto grid max-w-6xl gap-8 px-4 pb-10 pt-10 sm:px-6 lg:grid-cols-[1fr_380px] lg:pb-16">
          <div>
            <p className="text-sm text-white/80">Networking &amp; Content Delivery</p>
            <h1 className="mt-3 text-3xl font-bold leading-tight sm:text-[40px]">Rivan PrivateLink and VPC Lattice</h1>
            <p className="mt-2 text-2xl leading-snug text-white/90 sm:text-[30px]">
              Private connections between your VPCs, services and resources
            </p>
            <p className="mt-5 max-w-2xl text-[15px] leading-relaxed text-white/80">
              PrivateLink and VPC Lattice let services and resources in one VPC be used from another without public IP
              addresses, peering or overlapping-CIDR problems. Endpoints bring traffic into a VPC, service networks group what
              you share, and target groups decide where requests end up.
            </p>
          </div>
          <div className="lg:row-span-2">
            <PrivateLinkStart />
          </div>
        </div>
      </div>

      <div className="mx-auto grid max-w-6xl gap-6 px-4 pb-12 pt-8 sm:px-6 lg:grid-cols-[1fr_380px]">
        <div className="min-w-0 space-y-8">
          {/* How it works */}
          <section>
            <h2 className="text-2xl font-bold">How it works</h2>
            <div className="mt-4 rounded-xl border border-line bg-white p-5 shadow-sm">
              <div className="grid items-center gap-4 md:grid-cols-[1fr_auto_1.3fr_auto_1fr]">
                <Node icon={<LogIn size={18} />} label="VPC endpoints" href="/console/vpc/endpoints" accent />
                <Arrow />
                <div className="rounded-lg border border-line border-t-4 border-t-[#0972d3] bg-[#f9f9fa] p-3">
                  <Link href="/console/vpc/service-networks" className="flex items-center justify-center gap-2 py-2 text-sm font-semibold hover:text-link">
                    <Network size={18} /> Lattice service network
                  </Link>
                  <div className="mt-2 space-y-2">
                    <Node icon={<Boxes size={18} />} label="Lattice service" href="/console/vpc/lattice-services" />
                    <Node icon={<Database size={18} />} label="Resource configuration" href="/console/vpc/resource-configurations" />
                  </div>
                </div>
                <Arrow />
                <div className="space-y-3">
                  <Node icon={<Cloud size={18} />} label="Endpoint services" href="/console/vpc/endpoint-services" />
                  <Node icon={<Target size={18} />} label="Target groups" href="/console/vpc/target-groups" />
                  <Node icon={<Server size={18} />} label="VPC resources" href="/console/vpc/resource-gateways" />
                </div>
              </div>
              <p className="mt-5 text-[15px] leading-relaxed text-[#414d5c]">
                A <b>VPC endpoint</b> connects a VPC to an endpoint service, a shared resource or a whole service network. In a
                <b> service network</b>, a <b>Lattice service</b> forwards requests to a target group of instances, IP addresses or
                functions, and a <b>resource configuration</b> points through a resource gateway at something like a database.
                Click any box to open it.
              </p>
            </div>
          </section>

          {/* Benefits */}
          <section>
            <h2 className="text-2xl font-bold">Benefits and features</h2>
            <div className="mt-4 grid gap-x-8 gap-y-5 rounded-xl border border-line bg-white p-5 shadow-sm sm:grid-cols-2">
              {BENEFITS.map(([title, body]) => (
                <div key={title} className="sm:[&:nth-child(odd)]:border-r sm:[&:nth-child(odd)]:border-line sm:[&:nth-child(odd)]:pr-8">
                  <h3 className="font-bold">{title}</h3>
                  <p className="mt-1 text-sm leading-relaxed text-[#414d5c]">{body}</p>
                </div>
              ))}
            </div>
          </section>

          {/* Related */}
          <section className="rounded-xl border border-line bg-white p-5 shadow-sm">
            <h2 className="text-xl font-bold">Related services</h2>
            <div className="mt-4 grid gap-x-8 gap-y-5 sm:grid-cols-2">
              {RELATED.map((s) => (
                <Link key={s.href} href={s.href} className="group flex gap-3">
                  <ServiceIcon slug={s.slug} size={32} />
                  <span>
                    <span className="block font-bold underline decoration-1 underline-offset-4 group-hover:text-link">{s.name}</span>
                    <span className="block text-sm text-[#414d5c]">{s.description}</span>
                  </span>
                </Link>
              ))}
            </div>
          </section>
        </div>

        <aside className="relative z-10 space-y-6 lg:-mt-24">
          <Card
            title={
              <Link href="/console/billing" className="inline-flex items-center gap-2 hover:text-link">
                Pricing <ExternalLink size={16} />
              </Link>
            }
          >
            <LinkList
              items={[
                ["Endpoint and gateway costs this month", "/console/billing"],
                ["NAT gateway and public IPv4 charges", "/console/vpc/nat-gateways"],
                ["Elastic IP addresses", "/console/vpc/elastic-ips"],
              ]}
            />
          </Card>
          <Card title="Getting started">
            <LinkList
              items={[
                ["Create an endpoint to a Rivan service", "/console/vpc/endpoints?create=1"],
                ["Share an application as an endpoint service", "/console/vpc/endpoint-services?create=1"],
                ["Build a service network", "/console/vpc/service-networks?create=1"],
                ["Expose an app as a Lattice service", "/console/vpc/lattice-services?create=1"],
                ["Share a database through a resource gateway", "/console/vpc/resource-gateways?create=1"],
                ["Verify a custom domain", "/console/vpc/domain-verifications?create=1"],
              ]}
            />
          </Card>
        </aside>
      </div>
    </div>
  );
}
