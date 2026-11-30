"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useState, type ReactNode } from "react";
import { ChevronLeft, ExternalLink, PanelLeft, Plus } from "lucide-react";

type NavItem = {
  label: string;
  href: string;
  external?: boolean;
  createHref?: string;
  createLabel?: string;
};

type NavSection = {
  heading?: string;
  items: NavItem[];
};

const EKS_NAV_SECTIONS: NavSection[] = [
  {
    items: [
      {
        label: "Clusters",
        href: "/console/eks",
        createHref: "/console/eks/clusters/create",
        createLabel: "Create cluster",
      },
    ],
  },
  {
    heading: "Related services",
    items: [
      {
        label: "VPC",
        href: "/console/vpc",
        external: true,
      },
      {
        label: "EC2 Instance Types",
        href: "/console/ec2/instance-types",
        external: true,
      },
      {
        label: "Billing",
        href: "/console/billing",
        external: true,
      },
    ],
  },
];

/** EKS console frame: collapsible left navigation + mobile drawer + page content. */
export function EksShell({ children }: { children: ReactNode }) {
  const [open, setOpen] = useState(true);
  const [mobileOpen, setMobileOpen] = useState(false);
  const pathname = usePathname();

  useEffect(() => {
    window.scrollTo(0, 0);
  }, [pathname]);

  return (
    <div className="flex min-h-[calc(100vh-56px)]">
      {/* Desktop sidebar */}
      {open && (
        <aside className="sticky top-14 hidden h-[calc(100vh-56px)] w-[270px] shrink-0 overflow-y-auto border-r border-line bg-white lg:block">
          <Sidebar onClose={() => setOpen(false)} />
        </aside>
      )}

      {/* Mobile drawer */}
      {mobileOpen && (
        <div className="fixed inset-0 z-40 lg:hidden">
          <div className="absolute inset-0 bg-black/30" onClick={() => setMobileOpen(false)} />
          <aside className="absolute inset-y-0 left-0 w-[280px] max-w-[85vw] overflow-y-auto bg-white shadow-xl">
            <Sidebar onClose={() => setMobileOpen(false)} onNavigate={() => setMobileOpen(false)} />
          </aside>
        </div>
      )}

      <div className="min-w-0 flex-1">
        <div className={`px-4 pt-3 sm:px-6 ${open ? "lg:hidden" : ""}`}>
          <button
            type="button"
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

function Sidebar({ onClose, onNavigate }: { onClose: () => void; onNavigate?: () => void }) {
  const pathname = usePathname();

  function isActive(item: NavItem) {
    if (item.external) return false;
    if (item.href === "/console/eks") {
      return pathname === "/console/eks" || pathname.startsWith("/console/eks/clusters");
    }
    return pathname === item.href || pathname.startsWith(`${item.href}/`);
  }

  return (
    <nav className="pb-10 pt-5" aria-label="Amazon EKS navigation">
      <div className="flex items-center justify-between px-6">
        <Link
          href="/console/eks"
          onClick={onNavigate}
          className={`text-xl font-bold hover:text-link ${pathname === "/console/eks" ? "text-link" : ""}`}
        >
          EKS
        </Link>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close navigation"
          className="rounded p-1 text-black/60 hover:bg-black/5"
        >
          <ChevronLeft size={20} />
        </button>
      </div>

      <div className="mt-5 space-y-4">
        {EKS_NAV_SECTIONS.map((section, sIdx) => (
          <div key={section.heading ?? `sec-${sIdx}`}>
            {section.heading && (
              <div className="border-t border-line px-6 pb-1 pt-3 text-xs font-bold uppercase tracking-wide text-muted">
                {section.heading}
              </div>
            )}
            <ul className="space-y-0.5">
              {section.items.map((item) => {
                const active = isActive(item);
                return (
                  <li key={item.href} className="group flex items-center pr-3">
                    <Link
                      href={item.href}
                      onClick={onNavigate}
                      aria-current={active ? "page" : undefined}
                      className={`flex min-w-0 flex-1 items-center gap-2 py-1.5 pl-6 pr-2 text-[14px] leading-snug hover:text-link ${
                        active ? "font-bold text-link" : "text-black/85"
                      }`}
                    >
                      <span className="truncate">{item.label}</span>
                      {item.external && <ExternalLink size={14} className="shrink-0" aria-hidden />}
                    </Link>
                    {item.createHref && (
                      <Link
                        href={item.createHref}
                        onClick={onNavigate}
                        title={item.createLabel}
                        aria-label={item.createLabel}
                        className="shrink-0 rounded p-1 text-black/45 hover:bg-[#f0f7ff] hover:text-link focus-visible:text-link"
                      >
                        <Plus size={15} />
                      </Link>
                    )}
                  </li>
                );
              })}
            </ul>
          </div>
        ))}
      </div>
    </nav>
  );
}
