"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { Archive, ArchiveRestore, Globe, RotateCw, ShieldAlert, ShieldCheck, Users } from "lucide-react";
import type { AccessAnalyzerFinding, BucketOp } from "@/lib/s3-types";
import { FilterBar } from "@/components/vpc/VpcDetails";
import { ErrorAlert, Modal, Panel, send, Tabs } from "@/components/vpc/ui";
import { btn, btnPrimary } from "@/components/vpc/styles";
import { bucketHref, dash, regionLabel, when } from "./format";

export function AccessAnalyzerClient() {
  const [findings, setFindings] = useState<AccessAnalyzerFinding[]>([]);
  const [statusFilter, setStatusFilter] = useState<"Active" | "Archived">("Active");
  const [query, setQuery] = useState("");
  const [loading, setLoading] = useState(true);
  const [reloadKey, setReloadKey] = useState(0);
  const [busyBucket, setBusyBucket] = useState<string | null>(null);
  const [blockTarget, setBlockTarget] = useState<AccessAnalyzerFinding | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(() => {
    setLoading(true);
    setReloadKey((k) => k + 1);
  }, []);

  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const res = await fetch("/api/s3/access-analyzer", { cache: "no-store" });
        const data = (await res.json().catch(() => null)) as AccessAnalyzerFinding[] | { error?: string } | null;
        if (!active) return;
        if (!res.ok) {
          setError((data && !Array.isArray(data) && data.error) || "Couldn't load IAM Access Analyzer findings.");
          return;
        }
        setError(null);
        setFindings(Array.isArray(data) ? data : []);
      } catch {
        if (active) setError("Network error while loading findings.");
      } finally {
        if (active) setLoading(false);
      }
    })();
    return () => {
      active = false;
    };
  }, [reloadKey]);

  async function toggleArchive(bucket: string, action: "archive" | "unarchive") {
    setBusyBucket(bucket);
    setError(null);
    const res = await send("/api/s3/access-analyzer", "POST", { bucket, action });
    setBusyBucket(null);
    if (!res.ok) {
      setError(res.error ?? `Couldn't ${action} finding.`);
      return;
    }
    load();
  }

  async function blockAllPublic(bucket: string) {
    setBusyBucket(bucket);
    setError(null);
    const body: BucketOp = {
      op: "block-public-access",
      settings: {
        blockPublicAcls: true,
        ignorePublicAcls: true,
        blockPublicPolicy: true,
        restrictPublicBuckets: true,
      },
    };
    const res = await send(`/api/s3/buckets/${encodeURIComponent(bucket)}`, "PATCH", body);
    setBusyBucket(null);
    if (!res.ok) {
      setError(res.error ?? "Couldn't block public access on this bucket.");
      return;
    }
    setBlockTarget(null);
    load();
  }

  const q = query.trim().toLowerCase();
  const visible = findings.filter(
    (f) =>
      f.status === statusFilter &&
      (!q ||
        [f.bucket, f.region, f.access, ...f.sharedThrough, ...f.externalAccounts, ...f.publicActions]
          .join(" ")
          .toLowerCase()
          .includes(q)),
  );
  const publicFindings = visible.filter((f) => f.access === "Public");
  const sharedFindings = visible.filter((f) => f.access === "Shared");

  const activeCount = findings.filter((f) => f.status === "Active").length;
  const archivedCount = findings.filter((f) => f.status === "Archived").length;

  return (
    <div className="space-y-5 px-4 pb-10 pt-3 sm:px-6">
      <div className="flex flex-wrap items-start gap-3">
        <div>
          <h1 className="text-2xl font-bold">Access Analyzer for S3</h1>
          <p className="mt-0.5 text-sm text-[#414d5c]">
            Review buckets with public access or access shared with other Rivan accounts through bucket policies, ACLs,
            or access points.
          </p>
        </div>
        <button type="button" className={`${btn} ml-auto`} disabled={loading} onClick={load}>
          <RotateCw size={14} className={loading ? "animate-spin" : ""} aria-hidden /> Refresh
        </button>
      </div>

      <ErrorAlert message={error} />

      <Tabs
        tabs={[
          { id: "Active", label: `Active findings (${activeCount})` },
          { id: "Archived", label: `Archived findings (${archivedCount})` },
        ]}
        active={statusFilter}
        onChange={(id) => setStatusFilter(id as "Active" | "Archived")}
      />

      <FilterBar
        value={query}
        onChange={setQuery}
        placeholder="Find findings by bucket name, Region, account ID, or access source"
      />

      {/* Public buckets */}
      <Panel title="Buckets with public access" count={`(${publicFindings.length})`}>
        {publicFindings.length === 0 ? (
          <div className="flex items-center gap-2 py-4 text-sm text-[#006424]">
            <ShieldCheck size={16} aria-hidden />
            <span>
              {statusFilter === "Active"
                ? "No active public bucket findings."
                : "No archived public bucket findings."}
            </span>
          </div>
        ) : (
          <FindingsTable
            rows={publicFindings}
            busyBucket={busyBucket}
            onArchive={(b) => toggleArchive(b, "archive")}
            onUnarchive={(b) => toggleArchive(b, "unarchive")}
            onBlockPublic={(f) => setBlockTarget(f)}
          />
        )}
      </Panel>

      {/* Shared with other accounts */}
      <Panel title="Buckets with access from other accounts" count={`(${sharedFindings.length})`}>
        {sharedFindings.length === 0 ? (
          <p className="py-4 text-sm text-muted">
            {statusFilter === "Active"
              ? "No active cross-account findings."
              : "No archived cross-account findings."}
          </p>
        ) : (
          <FindingsTable
            rows={sharedFindings}
            busyBucket={busyBucket}
            onArchive={(b) => toggleArchive(b, "archive")}
            onUnarchive={(b) => toggleArchive(b, "unarchive")}
            onBlockPublic={(f) => setBlockTarget(f)}
          />
        )}
      </Panel>

      {blockTarget && (
        <Modal
          title={`Block all public access: ${blockTarget.bucket}`}
          onClose={() => setBlockTarget(null)}
          footer={
            <>
              <button type="button" className={btn} onClick={() => setBlockTarget(null)}>
                Cancel
              </button>
              <button
                type="button"
                className={btnPrimary}
                disabled={busyBucket === blockTarget.bucket}
                onClick={() => blockAllPublic(blockTarget.bucket)}
              >
                {busyBucket === blockTarget.bucket ? "Updating…" : "Block all public access"}
              </button>
            </>
          }
        >
          <p className="text-sm text-[#414d5c]">
            Turn on all four Block Public Access settings for <b>{blockTarget.bucket}</b>? Public access via bucket
            policies and ACLs will be blocked immediately.
          </p>
        </Modal>
      )}
    </div>
  );
}

function FindingsTable({
  rows,
  busyBucket,
  onArchive,
  onUnarchive,
  onBlockPublic,
}: {
  rows: AccessAnalyzerFinding[];
  busyBucket: string | null;
  onArchive: (bucket: string) => void;
  onUnarchive: (bucket: string) => void;
  onBlockPublic: (finding: AccessAnalyzerFinding) => void;
}) {
  return (
    <div className="mt-2 overflow-x-auto">
      <table className="w-full min-w-[760px] text-sm">
        <thead>
          <tr className="border-b border-[#c6c6cd] text-left">
            <th className="py-2 pr-4 font-bold">Bucket name</th>
            <th className="py-2 pr-4 font-bold">AWS Region</th>
            <th className="py-2 pr-4 font-bold">Access</th>
            <th className="py-2 pr-4 font-bold">Shared through</th>
            <th className="py-2 pr-4 font-bold">External accounts / actions</th>
            <th className="py-2 pr-4 font-bold">Updated</th>
            <th className="py-2 text-right font-bold">Actions</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((f) => (
            <tr key={`${f.bucket}-${f.access}`} className="border-b border-line last:border-0">
              <td className="whitespace-nowrap py-2.5 pr-4">
                <Link
                  href={bucketHref(f.bucket, { tab: "permissions" })}
                  className="font-semibold text-link underline hover:text-[#065299]"
                >
                  {f.bucket}
                </Link>
              </td>
              <td className="whitespace-nowrap py-2.5 pr-4 text-xs">{regionLabel(f.region)}</td>
              <td className="whitespace-nowrap py-2.5 pr-4">
                {f.access === "Public" ? (
                  <span className="inline-flex items-center gap-1 rounded-full border border-[#f5b5b5] bg-[#fff2f2] px-2 py-0.5 text-xs font-bold text-[#b80000]">
                    <Globe size={12} aria-hidden /> Public
                  </span>
                ) : (
                  <span className="inline-flex items-center gap-1 rounded-full border border-[#c6d9f1] bg-[#f0f7ff] px-2 py-0.5 text-xs font-bold text-link">
                    <Users size={12} aria-hidden /> Shared
                  </span>
                )}
              </td>
              <td className="py-2.5 pr-4 text-xs">{f.sharedThrough.join(", ") || dash}</td>
              <td className="py-2.5 pr-4 text-xs">
                {f.externalAccounts.length > 0 && (
                  <div className="font-mono text-[11px]">Accounts: {f.externalAccounts.join(", ")}</div>
                )}
                {f.publicActions.length > 0 && (
                  <div className="font-mono text-[11px] text-muted">{f.publicActions.join(", ")}</div>
                )}
                {f.externalAccounts.length === 0 && f.publicActions.length === 0 && dash}
              </td>
              <td className="whitespace-nowrap py-2.5 pr-4 text-xs text-muted">{when(f.updatedAt)}</td>
              <td className="whitespace-nowrap py-2.5 text-right">
                <div className="inline-flex flex-wrap items-center justify-end gap-2">
                  {f.access === "Public" && !f.blockPublicAccessOn && (
                    <button
                      type="button"
                      className={btnPrimary}
                      disabled={busyBucket === f.bucket}
                      onClick={() => onBlockPublic(f)}
                    >
                      <ShieldAlert size={13} aria-hidden /> Block all public access
                    </button>
                  )}
                  {f.status === "Active" ? (
                    <button
                      type="button"
                      className={btn}
                      disabled={busyBucket === f.bucket}
                      onClick={() => onArchive(f.bucket)}
                    >
                      <Archive size={13} aria-hidden /> Archive
                    </button>
                  ) : (
                    <button
                      type="button"
                      className={btn}
                      disabled={busyBucket === f.bucket}
                      onClick={() => onUnarchive(f.bucket)}
                    >
                      <ArchiveRestore size={13} aria-hidden /> Unarchive
                    </button>
                  )}
                </div>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
