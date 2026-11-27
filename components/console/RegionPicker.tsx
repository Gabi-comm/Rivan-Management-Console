"use client";

import { useCallback, useState } from "react";
import { useRouter } from "next/navigation";
import { ChevronDown, Globe2 } from "lucide-react";
import { LOCAL_ZONES, REGIONS, locationLabel } from "@/lib/regions";
import { useDismiss } from "./useDismiss";

export function RegionPicker({ initial }: { initial: string }) {
  const router = useRouter();
  const [region, setRegion] = useState(initial);
  const [open, setOpen] = useState(false);
  const [tab, setTab] = useState<"regions" | "zones">(
    LOCAL_ZONES.some((z) => z.code === initial) ? "zones" : "regions",
  );
  const close = useCallback(() => setOpen(false), []);
  const ref = useDismiss<HTMLDivElement>(open, close);

  async function choose(code: string) {
    setRegion(code);
    setOpen(false);
    await fetch("/api/console/region", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ region: code }),
    });
    router.refresh();
  }

  const groups = [...new Set(REGIONS.map((r) => r.group))];

  return (
    <div ref={ref} className="relative">
      <button
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        className="flex items-center gap-1 rounded px-2 py-1.5 text-sm hover:bg-black/5"
      >
        <Globe2 size={16} className="md:hidden" />
        <span className="hidden max-w-[210px] truncate md:inline">{locationLabel(region)}</span>
        <ChevronDown size={14} />
      </button>

      {open && (
        <div className="absolute right-0 top-10 z-50 w-[360px] max-w-[calc(100vw-24px)] rounded-lg border border-line bg-white p-4 shadow-xl">
          <div className="inline-flex rounded-md border border-[#8c8c94] p-0.5 text-sm font-semibold">
            {(["regions", "zones"] as const).map((t) => (
              <button
                key={t}
                onClick={() => setTab(t)}
                className={`rounded px-3 py-1 ${tab === t ? "border border-link bg-[#f0f7ff] text-ink" : "text-black/70"}`}
              >
                {t === "regions" ? "Regions" : "Local Zones"}
              </button>
            ))}
          </div>

          <div className="mt-3 max-h-[60vh] overflow-y-auto">
            {tab === "regions"
              ? groups.map((g) => (
                  <div key={g}>
                    <p className="border-b border-line py-2 text-sm font-bold">{g}</p>
                    {REGIONS.filter((r) => r.group === g).map((r) => (
                      <RegionRow key={r.code} name={r.name} code={r.code} active={r.code === region} onPick={choose} />
                    ))}
                  </div>
                ))
              : REGIONS.filter((r) => LOCAL_ZONES.some((z) => z.parent === r.code)).map((r) => (
                  <div key={r.code}>
                    <p className="border-b border-line py-2 text-sm font-bold">
                      {r.group} ({r.name})
                    </p>
                    {LOCAL_ZONES.filter((z) => z.parent === r.code).map((z) => (
                      <RegionRow key={z.code} name={z.name} code={z.code} active={z.code === region} onPick={choose} />
                    ))}
                  </div>
                ))}
          </div>
        </div>
      )}
    </div>
  );
}

function RegionRow({
  name,
  code,
  active,
  onPick,
}: {
  name: string;
  code: string;
  active: boolean;
  onPick: (c: string) => void;
}) {
  return (
    <button
      onClick={() => onPick(code)}
      className={`flex w-full items-center justify-between border-b border-line py-2 pl-3 pr-1 text-sm hover:bg-[#f0f7ff] ${
        active ? "font-bold text-link" : ""
      }`}
    >
      <span>{name}</span>
      <span className="font-mono text-[13px]">{code}</span>
    </button>
  );
}
