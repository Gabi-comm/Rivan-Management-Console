"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { CheckCircle2, ChevronDown, ChevronRight, ExternalLink, Loader2 } from "lucide-react";
import { btn, btnPrimary } from "./styles";

export type Step = { label: string; resourceId?: string; href?: string };

/** Replays the creation steps one by one, then shows Success and "View VPC". */
export function WorkflowResult({ vpcId, steps }: { vpcId: string; steps: Step[] }) {
  const [shown, setShown] = useState(0);
  const [open, setOpen] = useState(true);
  const done = shown >= steps.length;

  useEffect(() => {
    if (done) return;
    const t = setTimeout(() => setShown((n) => n + 1), steps.length > 12 ? 110 : 180);
    return () => clearTimeout(t);
  }, [shown, done, steps.length]);

  return (
    <div className="px-4 pb-10 sm:px-6">
      <h1 className="pt-3 text-2xl font-bold">Create VPC workflow</h1>
      <section className="mt-4 rounded-2xl border border-line bg-white px-6 py-5 shadow-sm">
        <p className={`flex items-center gap-1.5 text-sm font-bold ${done ? "text-[#00802f]" : "text-link"}`} role="status">
          {done ? <CheckCircle2 size={16} /> : <Loader2 size={16} className="animate-spin" />}
          {done ? "Success" : `In progress (${shown}/${steps.length})`}
        </p>
        <button
          onClick={() => setOpen((o) => !o)}
          aria-expanded={open}
          className="mt-4 flex w-full items-center gap-1.5 border-b border-line pb-2 text-lg font-bold"
        >
          {open ? <ChevronDown size={18} /> : <ChevronRight size={18} />} Details
        </button>
        {open && (
          <ul className="mt-3 space-y-1.5 pl-6">
            {steps.slice(0, shown).map((s, i) => (
              <li key={i} className="flex flex-wrap items-center gap-1.5 text-sm text-[#00802f]">
                <CheckCircle2 size={16} className="shrink-0" />
                <span>{s.label}{s.resourceId && ":"}</span>
                {s.resourceId &&
                  (s.href ? (
                    <Link
                      href={s.href}
                      className="inline-flex items-center gap-1 text-[#0f141a] underline decoration-1 underline-offset-2 hover:text-link"
                    >
                      {s.resourceId} <ExternalLink size={13} />
                    </Link>
                  ) : (
                    <span className="text-[#0f141a]">{s.resourceId}</span>
                  ))}
              </li>
            ))}
            {!done && (
              <li className="flex items-center gap-1.5 text-sm text-muted">
                <Loader2 size={16} className="animate-spin" /> {steps[shown]?.label}
              </li>
            )}
          </ul>
        )}
      </section>

      <div className="mt-4 flex justify-end">
        <Link
          href={`/console/vpc/vpcs/${vpcId}`}
          aria-disabled={!done}
          className={`${btnPrimary} py-1.5 ${done ? "" : "pointer-events-none opacity-50"}`}
        >
          View VPC
        </Link>
      </div>

      <h2 className="mt-8 text-xl font-bold">Next steps for your VPC</h2>
      <div className="mt-3 grid gap-4 md:grid-cols-3">
        {[
          ["Launch EC2 instances", "Run virtual servers in your new subnets.", "/console/ec2", "Launch instances"],
          ["Review security groups", "Control inbound and outbound traffic for your resources.", `/console/vpc/security-groups?vpc=${vpcId}`, "View security groups"],
          ["Capture traffic with flow logs", "Record IP traffic for troubleshooting and auditing.", `/console/vpc/vpcs/${vpcId}?tab=flow-logs`, "Create flow log"],
        ].map(([title, text, href, cta]) => (
          <div key={title} className="rounded-2xl border border-line bg-white p-5 shadow-sm">
            <h3 className="font-bold">{title}</h3>
            <p className="mt-1 text-sm text-[#414d5c]">{text}</p>
            <Link href={href} className={`${btn} mt-3`}>{cta}</Link>
          </div>
        ))}
      </div>
    </div>
  );
}
