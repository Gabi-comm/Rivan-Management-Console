import Link from "next/link";
import { notFound } from "next/navigation";
import { Construction } from "lucide-react";
import { ServiceIcon } from "@/components/console/ServiceIcon";
import { recordVisit } from "@/lib/console-data";
import { SERVICES, findService } from "@/lib/services";
import { requireAccount } from "@/lib/session";

const PHASE: Record<string, string> = {
  vpc: "Phase 2",
  ec2: "Phase 3",
  rds: "Phase 4",
  s3: "Phase 5",
  billing: "a later phase",
};

export async function generateMetadata({ params }: PageProps<"/console/[service]">) {
  const { service } = await params;
  return { title: findService(service)?.name ?? "All services" };
}

export default async function ServicePage({ params }: PageProps<"/console/[service]">) {
  const { service } = await params;

  if (service === "services") return <AllServices />;

  const info = findService(service);
  if (!info) notFound();

  const account = await requireAccount();
  recordVisit(account.id, info.slug);

  return (
    <div className="mx-auto max-w-[1400px] px-4 py-6 sm:px-6">
      <nav className="text-sm text-muted">
        <Link href="/console" className="text-link hover:underline">Console Home</Link> › {info.name}
      </nav>
      <div className="mt-4 flex items-center gap-3">
        <ServiceIcon slug={info.slug} size={40} />
        <div>
          <h1 className="text-2xl font-bold">{info.name}</h1>
          <p className="text-sm text-muted">{info.description}</p>
        </div>
      </div>
      <div className="mt-8 rounded-2xl border border-dashed border-[#8c8c94] bg-white p-10 text-center">
        <Construction className="mx-auto text-amber-500" size={38} />
        <p className="mt-3 text-lg font-semibold">{info.name} is coming in {PHASE[info.slug]}</p>
        <p className="mx-auto mt-1 max-w-md text-sm text-muted">
          This page is already tracked in your Recently visited list. The service dashboard will be
          built in the next phase of Rivan Console.
        </p>
      </div>
    </div>
  );
}

function AllServices() {
  const categories = [...new Set(SERVICES.map((s) => s.category))];
  return (
    <div className="mx-auto max-w-[1400px] px-4 py-6 sm:px-6">
      <h1 className="text-2xl font-bold">All services</h1>
      <div className="mt-6 grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
        {categories.map((c) => (
          <section key={c} className="rounded-2xl border border-line bg-white p-5">
            <h2 className="font-bold">{c}</h2>
            <ul className="mt-3 space-y-2">
              {SERVICES.filter((s) => s.category === c).map((s) => (
                <li key={s.slug}>
                  <Link href={`/console/${s.slug}`} className="group flex items-center gap-3">
                    <ServiceIcon slug={s.slug} />
                    <span>
                      <span className="block font-semibold text-link group-hover:underline">{s.name}</span>
                      <span className="block text-xs text-muted">{s.description}</span>
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          </section>
        ))}
      </div>
    </div>
  );
}
