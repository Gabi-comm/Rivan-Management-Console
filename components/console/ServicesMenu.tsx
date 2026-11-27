"use client";

import { useCallback, useState } from "react";
import Link from "next/link";
import { Grip } from "lucide-react";
import { SERVICES } from "@/lib/services";
import { ServiceIcon } from "./ServiceIcon";
import { useDismiss } from "./useDismiss";

export function ServicesMenu() {
  const [open, setOpen] = useState(false);
  const close = useCallback(() => setOpen(false), []);
  const ref = useDismiss<HTMLDivElement>(open, close);

  return (
    <div ref={ref} className="relative">
      <button onClick={() => setOpen((o) => !o)} aria-label="All services" aria-expanded={open} className="rounded p-1.5 hover:bg-black/5">
        <Grip size={22} />
      </button>
      {open && (
        <div className="absolute left-0 top-11 z-50 w-[340px] max-w-[calc(100vw-24px)] rounded-lg border border-line bg-white p-2 shadow-xl">
          <p className="px-3 py-2 text-xs font-semibold uppercase tracking-wide text-muted">All services</p>
          {SERVICES.map((s) => (
            <Link
              key={s.slug}
              href={`/console/${s.slug}`}
              onClick={close}
              className="flex items-center gap-3 rounded-md px-3 py-2 hover:bg-[#f0f7ff]"
            >
              <ServiceIcon slug={s.slug} size={30} />
              <span>
                <span className="block text-sm font-semibold">{s.name}</span>
                <span className="block text-xs text-muted">{s.category}</span>
              </span>
            </Link>
          ))}
        </div>
      )}
    </div>
  );
}
