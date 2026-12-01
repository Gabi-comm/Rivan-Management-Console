"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useState, type ReactNode } from "react";
import { ChevronDown, ChevronLeft, ChevronRight, ExternalLink, PanelLeft, Search } from "lucide-react";
import { IAM_NAV, IAM_RELATED, type IamNavItem } from "@/lib/iam-nav";

/** IAM console frame: search box, collapsible navigation sections and a mobile drawer. */
export function IamShell({ children }: { children: ReactNode }) {
  const [open, setOpen] = useState(true);
  const [mobileOpen, setMobileOpen] = useState(false);
  const pathname = usePathname();

  useEffect(() => {
    window.scrollTo(0, 0);
  }, [pathname]);

  return (
    <div className="flex min-h-[calc(100vh-56px)]">
      {open && (
        <aside className="sticky top-14 hidden h-[calc(100vh-56px)] w-[280px] shrink-0 overflow-y-auto border-r border-line bg-white lg:block">
          <Sidebar onClose={() => setOpen(false)} />
        </aside>
      )}
      {mobileOpen && (
        <div className="fixed inset-0 z-40 lg:hidden">
          <div className="absolute inset-0 bg-black/30" onClick={() => setMobileOpen(false)} />
          <aside className="absolute inset-y-0 left-0 w-[290px] max-w-[85vw] overflow-y-auto bg-white shadow-xl">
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
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
  const [q, setQ] = useState("");
  const query = q.trim().toLowerCase();
  const isActive = (href: string) => pathname === href || pathname.startsWith(`${href}/`);
  const match = (i: IamNavItem): boolean => !query || i.label.toLowerCase().includes(query) || !!i.children?.some(match);

  const item = (i: IamNavItem, depth = 0): ReactNode => {
    if (!match(i)) return null;
    const exact = pathname === i.href;
    return (
      <li key={i.href}>
        <Link
          href={i.href}
          onClick={onNavigate}
          className={`flex items-center gap-2 py-1.5 pr-3 text-[14.5px] leading-snug hover:text-link ${
            (i.children ? exact : isActive(i.href)) ? "font-bold text-link" : "text-black/85"
          }`}
          style={{ paddingLeft: 32 + depth * 16 }}
        >
          {i.label}
          {i.badge && (
            <span className={`rounded px-1.5 text-[10px] font-bold uppercase ${i.badge === "Preview" ? "border border-[#0972d3] text-[#0972d3]" : "bg-[#0972d3] text-white"}`}>
              {i.badge}
            </span>
          )}
        </Link>
        {i.children && <ul>{i.children.map((c) => item(c, depth + 1))}</ul>}
      </li>
    );
  };

  return (
    <nav className="pb-10 pt-5" aria-label="IAM navigation">
      <div className="flex items-center justify-between px-6">
        <Link href="/console/iam" onClick={onNavigate} className="text-xl font-bold leading-tight hover:text-link">
          Identity and Access
          <br />
          Management (IAM)
        </Link>
        <button type="button" onClick={onClose} aria-label="Close navigation" className="rounded p-1 text-black/60 hover:bg-black/5">
          <ChevronLeft size={20} />
        </button>
      </div>

      <div className="mt-4 px-5">
        <label className="relative block">
          <span className="sr-only">Search IAM</span>
          <Search size={15} className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-black/50" />
          <input
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Search IAM"
            className="w-full rounded-lg border border-[#8c8c94] py-1.5 pl-8 pr-2 text-sm outline-none focus:border-link focus:ring-1 focus:ring-link"
          />
        </label>
      </div>

      <ul className="mt-4">
        <li>
          <Link
            href="/console/iam"
            onClick={onNavigate}
            className={`block py-1.5 pl-6 text-[14.5px] hover:text-link ${pathname === "/console/iam" ? "font-bold text-link" : "text-black/85"}`}
          >
            Dashboard
          </Link>
        </li>
      </ul>

      {IAM_NAV.map((section) => {
        if (query && !section.items.some(match)) return null;
        const isCollapsed = !query && !!collapsed[section.title];
        return (
          <div key={section.title} className="mt-4">
            <button
              type="button"
              onClick={() => setCollapsed((c) => ({ ...c, [section.title]: !c[section.title] }))}
              aria-expanded={!isCollapsed}
              className="flex w-full items-center gap-1.5 px-3 text-left text-[17px] font-bold"
            >
              {isCollapsed ? <ChevronRight size={17} /> : <ChevronDown size={17} />}
              {section.title}
            </button>
            {!isCollapsed && <ul className="mt-2 space-y-0.5">{section.items.map((i) => item(i))}</ul>}
          </div>
        );
      })}

      <div className="mx-6 mt-6 border-t border-line pt-4">
        <div className="text-[17px] font-bold">Related consoles</div>
        <ul className="mt-2 space-y-1">
          {IAM_RELATED.map((r) => (
            <li key={r.href}>
              <Link href={r.href} onClick={onNavigate} className="inline-flex items-center gap-1.5 text-[14.5px] text-black/85 hover:text-link">
                {r.label} <ExternalLink size={13} />
              </Link>
            </li>
          ))}
        </ul>
      </div>
    </nav>
  );
}
