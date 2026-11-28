"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Search } from "lucide-react";
import { searchServices } from "@/lib/services";
import { ServiceIcon } from "./ServiceIcon";
import { useDismiss } from "./useDismiss";

type SearchTarget = {
  key: string;
  href: string;
  iconSlug: string;
  name: string;
  description: string;
  keywords?: string[];
};

const S3_FEATURES: SearchTarget[] = [
  {
    key: "s3-access-points",
    href: "/console/s3/access-points",
    iconSlug: "s3",
    name: "S3 Access Points",
    description: "Manage named network endpoints with dedicated policies for S3 buckets",
    keywords: ["s3", "access point", "alias", "vpc"],
  },
  {
    key: "s3-batch-operations",
    href: "/console/s3/batch-operations",
    iconSlug: "s3",
    name: "S3 Batch Operations",
    description: "Run large-scale copy, tag, ACL, restore, Object Lock, and replication jobs",
    keywords: ["s3", "batch", "operations", "jobs", "replication", "manifest"],
  },
  {
    key: "s3-access-analyzer",
    href: "/console/s3/access-analyzer",
    iconSlug: "s3",
    name: "IAM Access Analyzer for S3",
    description: "Review buckets with public or cross-account access",
    keywords: ["s3", "iam", "access analyzer", "public", "shared", "findings"],
  },
  {
    key: "s3-account-bpa",
    href: "/console/s3/account-bpa",
    iconSlug: "s3",
    name: "S3 Block Public Access (account settings)",
    description: "Manage account-level Block Public Access settings for all S3 buckets",
    keywords: ["s3", "block public access", "bpa", "account", "public"],
  },
  {
    key: "s3-storage-lens",
    href: "/console/s3/storage-lens",
    iconSlug: "s3",
    name: "S3 Storage Lens",
    description: "Account-wide object storage metrics, activity, and trends",
    keywords: ["s3", "storage lens", "metrics", "dashboard", "multipart"],
  },
];

export function SearchBar() {
  const router = useRouter();
  const [q, setQ] = useState("");
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const close = useCallback(() => setOpen(false), []);
  const ref = useDismiss<HTMLDivElement>(open, close);
  const serviceResults: SearchTarget[] = searchServices(q).map((s) => ({
    key: s.slug,
    href: `/console/${s.slug}`,
    iconSlug: s.slug,
    name: s.name,
    description: s.description,
  }));
  const trimmed = q.trim().toLowerCase();
  const featureResults = trimmed
    ? S3_FEATURES.filter(
        (f) =>
          f.name.toLowerCase().includes(trimmed) ||
          f.description.toLowerCase().includes(trimmed) ||
          f.keywords?.some((k) => k.includes(trimmed) || trimmed.includes(k)),
      )
    : [];
  const results = [...serviceResults, ...featureResults];

  // Alt+S focuses search, like the shortcut hint says.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.altKey && e.key.toLowerCase() === "s") {
        e.preventDefault();
        inputRef.current?.focus();
        setOpen(true);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  function go(href: string) {
    setOpen(false);
    setQ("");
    inputRef.current?.blur();
    router.push(href);
  }

  return (
    <div ref={ref} className="relative min-w-0 flex-1 md:max-w-[620px]">
      <div className="flex h-9 items-center gap-2 rounded-lg border border-[#8c8c94] bg-white px-3 focus-within:border-link focus-within:ring-2 focus-within:ring-link/20">
        <Search size={17} className="shrink-0 text-black/60" />
        <input
          ref={inputRef}
          value={q}
          onChange={(e) => {
            setQ(e.target.value);
            setActive(0);
            setOpen(true);
          }}
          onFocus={() => setOpen(true)}
          onKeyDown={(e) => {
            if (e.key === "ArrowDown") {
              e.preventDefault();
              setActive((a) => Math.min(a + 1, results.length - 1));
            } else if (e.key === "ArrowUp") {
              e.preventDefault();
              setActive((a) => Math.max(a - 1, 0));
            } else if (e.key === "Enter" && results[active]) {
              go(results[active].href);
            }
          }}
          placeholder="Search"
          aria-label="Search services"
          className="min-w-0 flex-1 bg-transparent text-sm italic outline-none placeholder:text-black/55"
        />
        <span className="hidden text-xs text-black/55 sm:inline">[Alt+S]</span>
      </div>

      {open && (
        <div className="absolute left-0 right-0 top-11 z-50 max-h-[70vh] overflow-y-auto rounded-lg border border-line bg-white shadow-xl">
          <p className="border-b border-line px-4 py-2 text-xs font-semibold text-muted">
            Services {q && `matching “${q}”`}
          </p>
          {results.length === 0 ? (
            <p className="px-4 py-6 text-sm text-muted">No services match “{q}”.</p>
          ) : (
            <ul role="listbox">
              {results.map((s, i) => (
                <li key={s.key} role="option" aria-selected={i === active}>
                  <button
                    onMouseEnter={() => setActive(i)}
                    onClick={() => go(s.href)}
                    className={`flex w-full items-center gap-3 px-4 py-2.5 text-left ${i === active ? "bg-[#f0f7ff]" : ""}`}
                  >
                    <ServiceIcon slug={s.iconSlug} size={30} />
                    <span>
                      <span className="block text-sm font-semibold text-link">{s.name}</span>
                      <span className="block text-xs text-muted">{s.description}</span>
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}
