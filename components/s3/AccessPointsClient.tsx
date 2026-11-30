"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { Check, Copy, Globe, Plus, RotateCw, ShieldCheck } from "lucide-react";
import type { AccessPointView } from "@/lib/s3-types";
import { copyText } from "@/lib/clipboard";
import { FilterBar } from "@/components/vpc/VpcDetails";
import { CopyButton, ErrorAlert } from "@/components/vpc/ui";
import { btn, btnPrimary } from "@/components/vpc/styles";
import { AccessPointDetailModal, CreateAccessPointModal } from "./AccessPointModals";
import { bucketHref, regionLabel, when } from "./format";

export function AccessPointsClient({
  buckets,
  vpcs,
  accountId,
  defaultRegion,
  autoCreate = false,
}: {
  buckets: { name: string; region: string }[];
  vpcs: { id: string; name: string; region: string }[];
  accountId: string;
  defaultRegion: string;
  autoCreate?: boolean;
}) {
  const [items, setItems] = useState<AccessPointView[]>([]);
  const [query, setQuery] = useState("");
  const [selectedName, setSelectedName] = useState<string | null>(null);
  const [copied, setCopied] = useState<"arn" | "alias" | null>(null);
  const [loading, setLoading] = useState(true);
  const [reloadKey, setReloadKey] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [creating, setCreating] = useState(autoCreate);
  const [viewing, setViewing] = useState<AccessPointView | null>(null);

  const load = useCallback(() => {
    setLoading(true);
    setReloadKey((k) => k + 1);
  }, []);

  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const res = await fetch("/api/s3/access-points", { cache: "no-store" });
        const data = (await res.json().catch(() => null)) as AccessPointView[] | { error?: string } | null;
        if (!active) return;
        if (!res.ok) {
          setError((data && !Array.isArray(data) && data.error) || "Couldn't load access points.");
          return;
        }
        setError(null);
        const list = Array.isArray(data) ? data : [];
        setItems(list);
        setViewing((curr) => (curr ? (list.find((x) => x.name === curr.name) ?? null) : null));
      } catch {
        if (active) setError("Network error while loading access points.");
      } finally {
        if (active) setLoading(false);
      }
    })();
    return () => {
      active = false;
    };
  }, [reloadKey]);

  const rows = items.filter((ap) =>
    [ap.name, ap.bucket, ap.alias, ap.region, ap.networkOrigin, ap.vpcId ?? ""]
      .join(" ")
      .toLowerCase()
      .includes(query.toLowerCase()),
  );
  const selected = items.find((ap) => ap.name === selectedName) ?? null;

  function copySelected(kind: "arn" | "alias") {
    if (!selected) return;
    copyText(kind === "arn" ? selected.arn : selected.alias);
    setCopied(kind);
    setTimeout(() => setCopied(null), 1500);
  }

  return (
    <div className="space-y-5 px-4 pb-10 pt-3 sm:px-6">
      <div>
        <h1 className="text-2xl font-bold">Access Points</h1>
        <p className="mt-0.5 text-sm text-[#414d5c]">
          Simplify managing data access at scale for shared datasets in S3 using named network endpoints with
          dedicated access policies and Block Public Access settings.
        </p>
      </div>

      <section className="rounded-2xl border border-line bg-white px-5 py-4 shadow-sm">
        <div className="flex flex-wrap items-center gap-3">
          <h2 className="text-xl font-bold">
            Access Points <span className="font-normal text-muted">({rows.length})</span>
          </h2>
          <div className="ml-auto flex flex-wrap items-center gap-2">
            <button type="button" className={btn} disabled={loading} onClick={load}>
              <RotateCw size={14} className={loading ? "animate-spin" : ""} aria-hidden /> Refresh
            </button>
            <button type="button" className={btn} disabled={!selected} onClick={() => copySelected("arn")}>
              {copied === "arn" ? (
                <>
                  <Check size={14} className="text-[#00802f]" aria-hidden /> Copied ARN
                </>
              ) : (
                <>
                  <Copy size={14} aria-hidden /> Copy ARN
                </>
              )}
            </button>
            <button type="button" className={btn} disabled={!selected} onClick={() => copySelected("alias")}>
              {copied === "alias" ? (
                <>
                  <Check size={14} className="text-[#00802f]" aria-hidden /> Copied alias
                </>
              ) : (
                <>
                  <Copy size={14} aria-hidden /> Copy alias
                </>
              )}
            </button>
            <button type="button" className={btnPrimary} onClick={() => setCreating(true)}>
              <Plus size={15} aria-hidden /> Create access point
            </button>
          </div>
        </div>

        <div className="mt-3">
          <ErrorAlert message={error} />
          <FilterBar value={query} onChange={setQuery} placeholder="Find access points by name, bucket, alias, or Region" />
        </div>

        <div className="mt-2 overflow-x-auto">
          <table className="w-full min-w-[780px] text-sm">
            <thead>
              <tr className="border-b border-[#c6c6cd] text-left">
                <th className="w-10 py-2 pl-3" aria-label="Select" />
                <th className="py-2 pr-4 font-bold">Access point name</th>
                <th className="py-2 pr-4 font-bold">Alias</th>
                <th className="py-2 pr-4 font-bold">Bucket name</th>
                <th className="py-2 pr-4 font-bold">AWS Region</th>
                <th className="py-2 pr-4 font-bold">Network origin</th>
                <th className="py-2 pr-4 font-bold">Access</th>
                <th className="py-2 pr-4 font-bold">Creation date</th>
                <th className="py-2 text-right font-bold">Actions</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((ap) => {
                const on = ap.name === selectedName;
                return (
                <tr
                  key={`${ap.region}:${ap.name}`}
                  onClick={() => setSelectedName(on ? null : ap.name)}
                  className={`cursor-pointer border-b border-line last:border-0 ${
                    on ? "bg-[#f0f7ff] outline outline-2 -outline-offset-2 outline-link" : "hover:bg-[#f9f9fa]"
                  }`}
                >
                  <td className="py-2 pl-3">
                    <input
                      type="radio"
                      name="selected-access-point"
                      checked={on}
                      onChange={() => setSelectedName(ap.name)}
                      onClick={(e) => e.stopPropagation()}
                      aria-label={`Select access point ${ap.name}`}
                    />
                  </td>
                  <td className="whitespace-nowrap py-2.5 pr-4">
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        setViewing(ap);
                      }}
                      className="font-semibold text-link underline hover:text-[#065299]"
                    >
                      {ap.name}
                    </button>
                  </td>
                  <td className="whitespace-nowrap py-2.5 pr-4 font-mono text-xs">
                    <span className="inline-flex items-center gap-1.5">
                      <CopyButton value={ap.alias} label="" />
                      {ap.alias}
                    </span>
                  </td>
                  <td className="whitespace-nowrap py-2.5 pr-4">
                    <Link
                      href={bucketHref(ap.bucket)}
                      onClick={(e) => e.stopPropagation()}
                      className="text-link underline hover:text-[#065299]"
                    >
                      {ap.bucket}
                    </Link>
                  </td>
                  <td className="whitespace-nowrap py-2.5 pr-4 text-xs">{regionLabel(ap.region)}</td>
                  <td className="whitespace-nowrap py-2.5 pr-4 text-xs">
                    {ap.networkOrigin}
                    {ap.vpcId ? ` (${ap.vpcId})` : ""}
                  </td>
                  <td className="whitespace-nowrap py-2.5 pr-4">
                    {ap.access === "Public" ? (
                      <span className="inline-flex items-center gap-1 text-xs font-bold text-[#b80000]">
                        <Globe size={13} aria-hidden /> Public
                      </span>
                    ) : (
                      <span className="inline-flex items-center gap-1 text-xs font-medium text-[#006424]">
                        <ShieldCheck size={13} aria-hidden /> Not public
                      </span>
                    )}
                  </td>
                  <td className="whitespace-nowrap py-2.5 pr-4 text-xs text-muted">{when(ap.createdAt)}</td>
                  <td className="whitespace-nowrap py-2.5 text-right">
                    <button
                      type="button"
                      className={btn}
                      onClick={(e) => {
                        e.stopPropagation();
                        setViewing(ap);
                      }}
                    >
                      View / Edit
                    </button>
                  </td>
                </tr>
                );
              })}
            </tbody>
          </table>

          {rows.length === 0 && !loading && (
            <div className="py-10 text-center text-sm">
              <p className="font-bold">{items.length === 0 ? "No access points" : "No matching access points"}</p>
              <p className="mt-1 text-muted">
                {items.length === 0
                  ? "Create an access point to attach a dedicated policy and alias to an S3 bucket."
                  : "Try adjusting your filter."}
              </p>
            </div>
          )}
        </div>
      </section>

      {creating && (
        <CreateAccessPointModal
          buckets={buckets}
          vpcs={vpcs}
          accountId={accountId}
          defaultRegion={defaultRegion}
          onClose={() => setCreating(false)}
          onCreated={load}
        />
      )}

      {viewing && (
        <AccessPointDetailModal
          ap={viewing}
          onClose={() => setViewing(null)}
          onChanged={load}
        />
      )}
    </div>
  );
}
