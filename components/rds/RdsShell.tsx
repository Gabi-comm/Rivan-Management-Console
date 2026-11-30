"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useState, type ReactNode } from "react";
import { ChevronLeft, ExternalLink, PanelLeft } from "lucide-react";

type Item = { label: string; href: string; external?: boolean; badge?: string; count?: number };

const SECTIONS = (recommendations: number): Item[][] => [
  [
    { label: "Dashboard", href: "/console/rds" },
    { label: "Databases", href: "/console/rds/databases" },
    { label: "CloudWatch Database Insights", href: "/console/cloudwatch/database-insights", external: true },
    { label: "Snapshots", href: "/console/rds/snapshots" },
    { label: "Exports in Amazon S3", href: "/console/rds/exports" },
    { label: "Automated backups", href: "/console/rds/automated-backups" },
    { label: "Reserved instances", href: "/console/rds/reserved-instances" },
    { label: "Capacity reservations", href: "/console/rds/capacity-reservations", badge: "New" },
    { label: "Proxies", href: "/console/rds/proxies" },
  ],
  [
    { label: "Subnet groups", href: "/console/rds/subnet-groups" },
    { label: "Parameter groups", href: "/console/rds/parameter-groups" },
    { label: "Option groups", href: "/console/rds/option-groups" },
    { label: "Custom engine versions", href: "/console/rds/custom-engine-versions" },
    { label: "Zero-ETL integrations", href: "/console/rds/zero-etl" },
  ],
  [
    { label: "Events", href: "/console/rds/events" },
    { label: "Event subscriptions", href: "/console/rds/event-subscriptions" },
  ],
  [
    { label: "Recommendations", href: "/console/rds/recommendations", count: recommendations },
    { label: "Certificate update", href: "/console/rds/certificate-update" },
  ],
];

/** RDS console frame: collapsible left navigation + page content. */
export function RdsShell({ recommendations, children }: { recommendations: number; children: ReactNode }) {
  const [open, setOpen] = useState(true);
  const [mobileOpen, setMobileOpen] = useState(false);
  const pathname = usePathname();

  useEffect(() => {
    window.scrollTo(0, 0);
  }, [pathname]);

  const nav = (onNavigate?: () => void, onClose?: () => void) => (
    <nav className="pb-10 pt-5" aria-label="RDS navigation">
      <div className="flex items-center justify-between px-6">
        <Link href="/console/rds" onClick={onNavigate} className="text-xl font-bold">
          RDS
        </Link>
        <button onClick={onClose} aria-label="Close navigation" className="rounded p-1 text-black/60 hover:bg-black/5">
          <ChevronLeft size={20} />
        </button>
      </div>
      {SECTIONS(recommendations).map((section, i) => (
        <ul key={i} className={`mt-4 space-y-0.5 ${i > 0 ? "mx-4 border-t border-line pt-4" : ""}`}>
          {section.map((item) => {
            const active = item.href === "/console/rds" ? pathname === item.href : pathname.startsWith(item.href);
            return (
              <li key={item.href}>
                <Link
                  href={item.href}
                  onClick={onNavigate}
                  className={`flex items-center gap-2 py-1.5 ${i > 0 ? "pl-2" : "pl-6"} pr-4 text-[14.5px] hover:text-link ${
                    active ? "font-bold text-link" : "text-black/85"
                  }`}
                >
                  {item.label}
                  {item.external && <ExternalLink size={14} />}
                  {item.badge && <span className="text-xs text-link underline decoration-dotted">{item.badge}</span>}
                  {item.count !== undefined && (
                    <span className="rounded-full bg-[#e9ebed] px-2 text-xs font-semibold text-[#414d5c]">{item.count}</span>
                  )}
                </Link>
              </li>
            );
          })}
        </ul>
      ))}
    </nav>
  );

  return (
    <div className="flex min-h-[calc(100vh-56px)]">
      {open && (
        <aside className="sticky top-14 hidden h-[calc(100vh-56px)] w-[270px] shrink-0 overflow-y-auto border-r border-line bg-white lg:block">
          {nav(undefined, () => setOpen(false))}
        </aside>
      )}
      {mobileOpen && (
        <div className="fixed inset-0 z-40 lg:hidden">
          <div className="absolute inset-0 bg-black/30" onClick={() => setMobileOpen(false)} />
          <aside className="absolute inset-y-0 left-0 w-[280px] max-w-[85vw] overflow-y-auto bg-white shadow-xl">
            {nav(() => setMobileOpen(false), () => setMobileOpen(false))}
          </aside>
        </div>
      )}
      <div className="min-w-0 flex-1">
        <div className={`px-4 pt-3 sm:px-6 ${open ? "lg:hidden" : ""}`}>
          <button
            onClick={() => (window.innerWidth >= 1024 ? setOpen(true) : setMobileOpen(true))}
            aria-label="Open navigation"
            className="rounded-md p-1.5 text-link hover:bg-[#f0f7ff]"
          >
            <PanelLeft size={20} />
          </button>
        </div>
        {children}
      </div>
    </div>
  );
}
