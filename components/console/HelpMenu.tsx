"use client";

import Link from "next/link";
import { useCallback, useState } from "react";
import { CircleHelp, ExternalLink } from "lucide-react";
import { useDismiss } from "./useDismiss";

const GUIDES: { label: string; href: string; hint: string }[] = [
  { label: "Create a VPC", href: "/console/vpc/vpcs/create", hint: "Start here: subnets, route tables and gateways." },
  { label: "Launch an EC2 instance", href: "/console/ec2/instances/launch", hint: "Needs a VPC with a subnet." },
  { label: "Create an RDS database", href: "/console/rds/databases/create", hint: "Needs subnets in two Availability Zones." },
  { label: "Create an S3 bucket", href: "/console/s3/buckets/create", hint: "Upload and download real files." },
  { label: "See what you're paying", href: "/console/billing", hint: "Hourly rates, month-to-date and forecast." },
];

/** Header Help menu: getting-started links, shortcuts and the verification inbox. */
export function HelpMenu() {
  const [open, setOpen] = useState(false);
  const close = useCallback(() => setOpen(false), []);
  const ref = useDismiss<HTMLDivElement>(open, close);
  const inbox = typeof window === "undefined" ? "#" : `http://${window.location.hostname}:8025`;

  return (
    <div ref={ref} className="relative hidden sm:block">
      <button
        onClick={() => setOpen((o) => !o)}
        aria-label="Help"
        aria-expanded={open}
        title="Help"
        className={`rounded p-2 hover:bg-black/5 ${open ? "bg-black/[0.07]" : ""}`}
      >
        <CircleHelp size={19} />
      </button>
      {open && (
        <div className="absolute right-0 top-11 z-50 w-[340px] max-w-[calc(100vw-24px)] rounded-lg border border-line bg-white text-sm shadow-xl">
          <p className="border-b border-line px-4 py-3 font-bold">Help</p>
          <div className="px-2 py-2">
            <p className="px-2 pb-1 text-xs font-bold uppercase text-muted">Getting started</p>
            {GUIDES.map((g) => (
              <Link key={g.href} href={g.href} onClick={close} className="block rounded px-2 py-1.5 hover:bg-[#f0f7ff]">
                <span className="font-semibold text-link">{g.label}</span>
                <span className="block text-xs text-muted">{g.hint}</span>
              </Link>
            ))}
          </div>
          <div className="space-y-2 border-t border-line px-4 py-3">
            <p className="flex items-center justify-between">
              Search services
              <kbd className="rounded border border-line bg-[#f2f3f3] px-1.5 py-0.5 font-mono text-xs">Alt+S</kbd>
            </p>
            <a href={inbox} target="_blank" rel="noreferrer" className="flex items-center gap-1 text-link hover:underline">
              Verification email inbox (Mailpit) <ExternalLink size={13} />
            </a>
            <Link href="/console/services" onClick={close} className="block text-link hover:underline">
              All services
            </Link>
          </div>
          <p className="border-t border-line px-4 py-2 text-xs text-muted">
            On the Rivan server, Linux EC2 instances, RDS databases, EKS clusters and S3 files are real. Windows instances are simulated.
          </p>
        </div>
      )}
    </div>
  );
}
