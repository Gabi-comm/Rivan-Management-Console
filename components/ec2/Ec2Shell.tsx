"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useState, type ReactNode } from "react";
import { ChevronDown, ChevronLeft, ChevronRight, PanelLeft, Plus } from "lucide-react";
import { EC2_NAV } from "@/lib/ec2-catalog";

/** EC2 console frame: collapsible left navigation + mobile drawer + page content. */
export function Ec2Shell({ children }: { children: ReactNode }) {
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
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});

  const isActive = (href: string) => pathname === href || pathname.startsWith(`${href}/`);

  return (
    <nav className="pb-10 pt-5" aria-label="EC2 navigation">
      <div className="flex items-center justify-between px-6">
        <Link
          href="/console/ec2"
          onClick={onNavigate}
          className={`text-xl font-bold hover:text-link ${pathname === "/console/ec2" ? "text-link" : ""}`}
        >
          EC2 Dashboard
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

      {EC2_NAV.map((section) => {
        const isCollapsed = !!collapsed[section.title];
        return (
          <div key={section.title} className="mt-5">
            <button
              type="button"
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
                  <li key={item.href} className="group flex items-center pr-3">
                    <Link
                      href={item.href}
                      onClick={onNavigate}
                      className={`flex min-w-0 flex-1 items-center gap-2 py-1.5 pl-8 pr-2 text-[14.5px] leading-snug hover:text-link ${
                        isActive(item.href) ? "font-bold text-link" : "text-black/85"
                      }`}
                    >
                      {item.label}
                      {item.badge && (
                        <span className="rounded bg-[#0972d3] px-1.5 text-[10px] font-bold uppercase text-white">
                          {item.badge}
                        </span>
                      )}
                    </Link>
                    {item.href === "/console/ec2/instances" && (
                      <Link
                        href="/console/ec2/instances/launch"
                        onClick={onNavigate}
                        title="Launch instances"
                        aria-label="Launch instances"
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
