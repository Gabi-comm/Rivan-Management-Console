"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useState, type ReactNode } from "react";
import { GripVertical, MoreVertical, X } from "lucide-react";
import { useDismiss } from "./useDismiss";

/** Console Home card: title + Info toggle, actions, and an options menu (Refresh + a shortcut link). */
export function Widget({
  title,
  info,
  link,
  actions,
  children,
  className = "",
}: {
  title: string;
  /** Shown when Info is clicked. */
  info: ReactNode;
  /** Extra entry in the options menu, e.g. { label: "Go to Billing", href: "/console/billing" }. */
  link?: { label: string; href: string };
  actions?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  const router = useRouter();
  const [showInfo, setShowInfo] = useState(false);
  const [menu, setMenu] = useState(false);
  const close = useCallback(() => setMenu(false), []);
  const ref = useDismiss<HTMLDivElement>(menu, close);

  return (
    <section className={`flex min-w-0 flex-col rounded-2xl border border-line bg-white shadow-sm ${className}`}>
      <div className="flex flex-wrap items-center gap-x-2 gap-y-2 border-b border-line px-4 py-3.5">
        <GripVertical size={16} className="text-black/40" aria-hidden />
        <h2 className="whitespace-nowrap text-lg font-bold">{title}</h2>
        <button onClick={() => setShowInfo((s) => !s)} aria-expanded={showInfo} className="text-xs font-bold text-link hover:underline">
          Info
        </button>
        <div className="ml-auto flex items-center gap-2">
          {actions}
          <div ref={ref} className="relative">
            <button
              onClick={() => setMenu((m) => !m)}
              aria-label={`${title} options`}
              aria-expanded={menu}
              className="rounded p-1 text-black/60 hover:bg-black/5"
            >
              <MoreVertical size={17} />
            </button>
            {menu && (
              <div className="absolute right-0 top-8 z-20 w-48 rounded-lg border border-line bg-white py-1 text-sm shadow-lg">
                <button
                  onClick={() => {
                    close();
                    router.refresh();
                  }}
                  className="block w-full px-3 py-2 text-left hover:bg-[#f0f7ff]"
                >
                  Refresh
                </button>
                {link && (
                  <Link href={link.href} onClick={close} className="block px-3 py-2 hover:bg-[#f0f7ff]">
                    {link.label}
                  </Link>
                )}
              </div>
            )}
          </div>
        </div>
      </div>
      {showInfo && (
        <div className="flex items-start gap-2 border-b border-line bg-[#f0f7ff] px-4 py-3 text-sm">
          <div className="flex-1">{info}</div>
          <button onClick={() => setShowInfo(false)} aria-label="Close info" className="rounded p-0.5 text-black/60 hover:bg-black/5">
            <X size={15} />
          </button>
        </div>
      )}
      <div className="flex-1 p-4">{children}</div>
    </section>
  );
}
