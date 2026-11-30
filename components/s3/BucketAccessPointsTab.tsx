"use client";

import { useRouter } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import { Check, Copy, Globe, Plus, RotateCw, ShieldCheck } from "lucide-react";
import type { AccessPointView, BucketView } from "@/lib/s3-types";
import { copyText } from "@/lib/clipboard";
import { CopyButton, ErrorAlert, Panel } from "@/components/vpc/ui";
import { btn, btnPrimary } from "@/components/vpc/styles";
import { AccessPointDetailModal, CreateAccessPointModal } from "./AccessPointModals";
import { when } from "./format";

export function BucketAccessPointsTab({
  bucket,
  vpcs,
  accountId,
}: {
  bucket: BucketView;
  vpcs: { id: string; name: string; region: string }[];
  accountId: string;
}) {
  const router = useRouter();
  const [items, setItems] = useState<AccessPointView[]>([]);
  const [selectedName, setSelectedName] = useState<string | null>(null);
  const [copied, setCopied] = useState<"arn" | "alias" | null>(null);
  const [loading, setLoading] = useState(true);
  const [reloadKey, setReloadKey] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [viewing, setViewing] = useState<AccessPointView | null>(null);

  const load = useCallback(() => {
    setLoading(true);
    setReloadKey((k) => k + 1);
  }, []);

  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const res = await fetch(`/api/s3/access-points?bucket=${encodeURIComponent(bucket.name)}`, {
          cache: "no-store",
        });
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
  }, [bucket.name, reloadKey]);

  function refreshAll() {
    load();
    router.refresh();
  }

  const selected = items.find((ap) => ap.name === selectedName) ?? null;

  function copySelected(kind: "arn" | "alias") {
    if (!selected) return;
    copyText(kind === "arn" ? selected.arn : selected.alias);
    setCopied(kind);
    setTimeout(() => setCopied(null), 1500);
  }

  return (
    <div className="space-y-4">
      <Panel
        title="Access Points"
        count={`(${items.length})`}
        actions={
          <>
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
          </>
        }
      >
        <p className="text-xs text-[#414d5c]">
          Access points are named network endpoints attached to <b>{bucket.name}</b> with their own Block Public Access
          settings, network origin (Internet or VPC), alias, and resource policy.
        </p>

        <div className="mt-3">
          <ErrorAlert message={error} />
        </div>

        <div className="mt-2 overflow-x-auto">
          <table className="w-full min-w-[700px] text-sm">
            <thead>
              <tr className="border-b border-[#c6c6cd] text-left">
                <th className="w-10 py-2 pl-3" aria-label="Select" />
                <th className="py-2 pr-4 font-bold">Access point name</th>
                <th className="py-2 pr-4 font-bold">Alias</th>
                <th className="py-2 pr-4 font-bold">Network origin</th>
                <th className="py-2 pr-4 font-bold">Access</th>
                <th className="py-2 pr-4 font-bold">Creation date</th>
                <th className="py-2 text-right font-bold">Manage</th>
              </tr>
            </thead>
            <tbody>
              {items.map((ap) => {
                const on = ap.name === selectedName;
                return (
                <tr
                  key={ap.name}
                  onClick={() => setSelectedName(on ? null : ap.name)}
                  className={`cursor-pointer border-b border-line last:border-0 ${
                    on ? "bg-[#f0f7ff] outline outline-2 -outline-offset-2 outline-link" : "hover:bg-[#f9f9fa]"
                  }`}
                >
                  <td className="py-2 pl-3">
                    <input
                      type="radio"
                      name="selected-bucket-ap"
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

          {items.length === 0 && !loading && (
            <div className="py-8 text-center text-sm">
              <p className="font-bold">No access points for this bucket</p>
              <p className="mt-1 text-muted">
                Create an access point to manage scoped access policies or VPC-restricted access for {bucket.name}.
              </p>
            </div>
          )}
        </div>
      </Panel>

      {creating && (
        <CreateAccessPointModal
          defaultBucket={bucket.name}
          buckets={[{ name: bucket.name, region: bucket.region }]}
          vpcs={vpcs}
          accountId={accountId}
          defaultRegion={bucket.region}
          onClose={() => setCreating(false)}
          onCreated={refreshAll}
        />
      )}

      {viewing && (
        <AccessPointDetailModal
          ap={viewing}
          onClose={() => setViewing(null)}
          onChanged={refreshAll}
        />
      )}
    </div>
  );
}
