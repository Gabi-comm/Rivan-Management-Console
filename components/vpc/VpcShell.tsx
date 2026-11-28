"use client";

import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useEffect, useState, type ReactNode } from "react";
import { ChevronDown, ChevronLeft, ChevronRight, ExternalLink, PanelLeft, Plus } from "lucide-react";
import { NETWORK_SPECS } from "@/lib/network-specs";
import { VPC_NAV } from "@/lib/vpc-catalog";

/** Sidebar "+" shortcuts: open the resource's create form straight from the navigation. */
const CREATE_LINKS: Record<string, { href: string; label: string }> = {
  vpcs: { href: "/console/vpc/vpcs/create", label: "Create VPC" },
  ...Object.fromEntries(
    Object.values(NETWORK_SPECS)
      .filter((s) => s.service !== "rds")
      .map((s) => [s.slug, { href: `/console/vpc/${s.slug}?create=1`, label: s.createLabel }]),
  ),
};

/** VPC console frame: collapsible left navigation + page content. */
export function VpcShell({ vpcs, children }: { vpcs: { id: string; name: string }[]; children: ReactNode }) {
  const [open, setOpen] = useState(true);
  const [mobileOpen, setMobileOpen] = useState(false);
  const pathname = usePathname();

  // The console header is sticky, so start every VPC page at the very top.
  useEffect(() => {
    window.scrollTo(0, 0);
  }, [pathname]);

  return (
    <div className="flex min-h-[calc(100vh-56px)]">
      {/* Desktop sidebar */}
      {open && (
        <aside className="sticky top-14 hidden h-[calc(100vh-56px)] w-[270px] shrink-0 overflow-y-auto border-r border-line bg-white lg:block">
          <Sidebar vpcs={vpcs} onClose={() => setOpen(false)} />
        </aside>
      )}
      {/* Mobile drawer */}
      {mobileOpen && (
        <div className="fixed inset-0 z-40 lg:hidden">
          <div className="absolute inset-0 bg-black/30" onClick={() => setMobileOpen(false)} />
          <aside className="absolute inset-y-0 left-0 w-[280px] max-w-[85vw] overflow-y-auto bg-white shadow-xl">
            <Sidebar vpcs={vpcs} onClose={() => setMobileOpen(false)} onNavigate={() => setMobileOpen(false)} />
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

function Sidebar({
  vpcs,
  onClose,
  onNavigate,
}: {
  vpcs: { id: string; name: string }[];
  onClose: () => void;
  onNavigate?: () => void;
}) {
  const pathname = usePathname();
  const router = useRouter();
  const params = useSearchParams();
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
  const vpcFilter = params.get("vpc") ?? "";

  function filterBy(id: string) {
    const next = new URLSearchParams(params);
    if (id) next.set("vpc", id);
    else next.delete("vpc");
    router.push(`${pathname}${next.size ? `?${next}` : ""}`);
  }

  const isActive = (slug: string) => pathname === `/console/vpc/${slug}` || pathname.startsWith(`/console/vpc/${slug}/`);

  return (
    <nav className="pb-10 pt-5" aria-label="VPC navigation">
      <div className="flex items-center justify-between px-6">
        <Link
          href="/console/vpc"
          onClick={onNavigate}
          className={`text-xl font-bold ${pathname === "/console/vpc" ? "text-link" : ""}`}
        >
          VPC dashboard
        </Link>
        <button onClick={onClose} aria-label="Close navigation" className="rounded p-1 text-black/60 hover:bg-black/5">
          <ChevronLeft size={20} />
        </button>
      </div>

      <div className="mx-4 mt-5">
        <label className="relative block rounded-lg border border-[#8c8c94] px-3 pb-1.5 pt-1">
          <span className="text-xs font-semibold">Filter by VPC</span>
          <select
            value={vpcFilter}
            onChange={(e) => filterBy(e.target.value)}
            className="block w-full appearance-none bg-transparent pr-6 text-sm italic text-black/70 outline-none"
          >
            <option value="">Choose a VPC</option>
            {vpcs.map((v) => (
              <option key={v.id} value={v.id}>
                {v.name ? `${v.name} (${v.id})` : v.id}
              </option>
            ))}
          </select>
          <ChevronDown size={16} className="pointer-events-none absolute bottom-2.5 right-3" />
        </label>
      </div>

      <Link
        href="/console/vpc?view=global"
        onClick={onNavigate}
        className="mx-6 mt-5 flex items-center gap-1.5 text-sm hover:text-link"
      >
        Rivan Global View <ExternalLink size={14} />
      </Link>

      {VPC_NAV.map((section) => {
        const isCollapsed = collapsed[section.title];
        return (
          <div key={section.title} className="mt-5">
            <button
              onClick={() => setCollapsed((c) => ({ ...c, [section.title]: !c[section.title] }))}
              aria-expanded={!isCollapsed}
              className="flex w-full items-center gap-1.5 px-3 text-left text-[17px] font-bold"
            >
              {isCollapsed ? <ChevronRight size={17} /> : <ChevronDown size={17} />}
              {section.title}
            </button>
            {!isCollapsed && (
              <ul className="mt-2 space-y-0.5">
                {section.items.map((item) => (
                  <li key={item.slug} className="group flex items-center pr-3">
                    <Link
                      href={`/console/vpc/${item.slug}${vpcFilter ? `?vpc=${vpcFilter}` : ""}`}
                      onClick={onNavigate}
                      className={`flex min-w-0 flex-1 items-center gap-2 py-1.5 pl-8 pr-2 text-[14.5px] leading-snug hover:text-link ${
                        isActive(item.slug) ? "font-bold text-link" : "text-black/85"
                      }`}
                    >
                      {item.label}
                      {item.badge && (
                        <span className="rounded bg-[#0972d3] px-1.5 text-[10px] font-bold uppercase text-white">
                          {item.badge}
                        </span>
                      )}
                    </Link>
                    {CREATE_LINKS[item.slug] && (
                      <Link
                        href={CREATE_LINKS[item.slug].href}
                        onClick={onNavigate}
                        title={CREATE_LINKS[item.slug].label}
                        aria-label={CREATE_LINKS[item.slug].label}
                        className="shrink-0 rounded p-1 text-black/45 hover:bg-[#f0f7ff] hover:text-link focus-visible:text-link"
                      >
                        <Plus size={15} />
                      </Link>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </div>
        );
      })}
    </nav>
  );
}
