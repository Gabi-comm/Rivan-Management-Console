"use client";

import { InfoLink } from "@/components/console/InfoLink";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { ChevronDown, ChevronRight, RotateCw } from "lucide-react";
import { btn } from "./ui";

export type RegionCard = {
  label: string;
  href: string;
  count: number; // in the current region
  byRegion: { code: string; name: string; count: number }[];
};

/** "Resources by Region" grid, two columns like the VPC console dashboard. */
export function RegionCards({
  regionName,
  left,
  right,
}: {
  regionName: string;
  left: RegionCard[];
  right: RegionCard[];
}) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [updated, setUpdated] = useState(() => new Date());

  return (
    <section className="rounded-2xl border border-line bg-white shadow-sm">
      <div className="flex flex-wrap items-center gap-3 px-5 pb-1 pt-4">
        <h2 className="text-lg font-bold">
          Resources by Region <InfoLink topic="resources-by-region" />
        </h2>
        <button
          className={`${btn} ml-auto`}
          disabled={pending}
          onClick={() =>
            start(() => {
              router.refresh();
              setUpdated(new Date());
            })
          }
        >
          <RotateCw size={15} className={pending ? "animate-spin" : ""} /> Refresh Resources
        </button>
      </div>
      <p className="px-5 text-sm text-muted">
        You are using the following Rivan resources in the {regionName} region. Updated {updated.toLocaleTimeString()}.
      </p>
      <div className="grid gap-x-6 gap-y-3 p-5 md:grid-cols-2">
        <div className="space-y-3">
          {left.map((c) => (
            <Card key={c.label} card={c} regionName={regionName} />
          ))}
        </div>
        <div className="space-y-3">
          {right.map((c) => (
            <Card key={c.label} card={c} regionName={regionName} />
          ))}
        </div>
      </div>
    </section>
  );
}

function Card({ card, regionName }: { card: RegionCard; regionName: string }) {
  const [open, setOpen] = useState(false);
  const total = card.byRegion.reduce((n, r) => n + r.count, 0);
  return (
    <div className="rounded-xl border border-[#c6c6cd] px-4 py-3">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <Link href={card.href} className="text-[15px] font-bold text-link hover:underline">
          {card.label}
        </Link>
        <span className="text-sm">
          {regionName} <b>{card.count}</b>
        </span>
      </div>
      <button
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        className="mt-1 flex items-center gap-1 text-sm font-bold text-[#0f141a] hover:text-link"
      >
        {open ? <ChevronDown size={16} /> : <ChevronRight size={16} />} See all regions
        <span className="font-normal text-muted">({total})</span>
      </button>
      {open && (
        <ul className="mt-2 grid grid-cols-1 gap-x-4 gap-y-0.5 border-t border-line pt-2 text-sm sm:grid-cols-2">
          {card.byRegion.map((r) => (
            <li key={r.code} className="flex justify-between gap-2">
              <span className="truncate text-[#414d5c]" title={r.code}>
                {r.name}
              </span>
              <span className={r.count ? "font-bold" : "text-muted"}>{r.count}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
