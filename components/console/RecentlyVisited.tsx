import Link from "next/link";
import { History } from "lucide-react";
import { findService } from "@/lib/services";
import { ServiceIcon } from "./ServiceIcon";
import { Widget } from "./Widget";

export function RecentlyVisited({ visits }: { visits: { service: string; visitedAt: number }[] }) {
  const items = visits.filter((v) => findService(v.service));
  return (
    <Widget
      title="Recently visited"
      info="The services you opened most recently, newest first. Opening any service page adds it here."
      link={{ label: "All services", href: "/console/services" }}
      actions={
        <Link
          href="/console/services"
          className="whitespace-nowrap rounded-full border border-[#8c8c94] px-3.5 py-1 text-sm font-bold hover:bg-black/[0.03]"
        >
          All services
        </Link>
      }
    >
      {items.length === 0 ? (
        <div className="grid h-full min-h-48 place-items-center text-center">
          <div>
            <History className="mx-auto text-black/30" size={34} />
            <p className="mt-3 font-semibold">No recently visited services</p>
            <p className="mt-1 text-sm text-muted">Services you open will show up here.</p>
            <Link href="/console/vpc" className="mt-4 inline-block text-sm font-semibold text-link hover:underline">
              Start with VPC
            </Link>
          </div>
        </div>
      ) : (
        <ul className="grid gap-x-6 sm:grid-cols-2">
          {items.map((v) => {
            const s = findService(v.service)!;
            return (
              <li key={v.service}>
                <Link href={`/console/${s.slug}`} className="group flex items-center gap-3 rounded-md py-2.5">
                  <ServiceIcon slug={s.slug} />
                  <span className="font-semibold text-link group-hover:underline">{s.name}</span>
                </Link>
              </li>
            );
          })}
        </ul>
      )}
    </Widget>
  );
}
