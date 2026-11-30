"use client";

import { useState, type ReactNode } from "react";
import { X } from "lucide-react";

/** Page title with an Info toggle that shows a short explanation underneath. */
export function PageInfo({ title, children }: { title: string; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="mb-5">
      <div className="flex items-center gap-2">
        <h1 className="text-2xl font-bold">{title}</h1>
        <button onClick={() => setOpen((o) => !o)} aria-expanded={open} className="text-xs font-bold text-link hover:underline">
          Info
        </button>
      </div>
      {open && (
        <div className="mt-3 flex max-w-3xl items-start gap-2 rounded-lg border border-line bg-[#f0f7ff] px-4 py-3 text-sm">
          <div className="flex-1">{children}</div>
          <button onClick={() => setOpen(false)} aria-label="Close info" className="rounded p-0.5 text-black/60 hover:bg-black/5">
            <X size={15} />
          </button>
        </div>
      )}
    </div>
  );
}
