"use client";

import { InfoLink } from "@/components/console/InfoLink";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, type ReactNode } from "react";
import { AlertTriangle, ArrowDown, ArrowUp, BarChart3, Check, Copy, Database, FolderOpen, Trash2 } from "lucide-react";
import type { BucketView, S3Overview } from "@/lib/s3-types";
import { FilterBar } from "@/components/vpc/VpcDetails";
import { RefreshButton, useLastUpdated } from "@/components/vpc/VpcList";
import { ErrorAlert, Modal, Panel } from "@/components/vpc/ui";
import { btn, btnPrimary, field } from "@/components/vpc/styles";
import { AccessBadge } from "./S3Ui";
import {
  bucketHref,
  formatBytes,
  formatHourly,
  formatMonthly,
  formatNumber,
  isBucketOwner,
  regionLabel,
  s3Send,
  when,
} from "./format";
import { copyText } from "@/lib/clipboard";

type BucketSortKey = "name" | "region" | "access" | "createdAt" | "objectCount" | "sizeBytes";

export function BucketList({
  buckets,
  overview,
  currentAccountId,
}: {
  buckets: BucketView[];
  overview: S3Overview;
  currentAccountId?: string;
}) {
  const [query, setQuery] = useState("");
  const [regionFilter, setRegionFilter] = useState("");
  const [sortKey, setSortKey] = useState<BucketSortKey>("createdAt");
  const [sortDir, setSortDir] = useState<"asc" | "desc">("desc");
  const [selectedName, setSelectedName] = useState<string | null>(null);
  const [copiedArn, setCopiedArn] = useState(false);
  const [modal, setModal] = useState<"empty" | "delete" | null>(null);
  const updated = useLastUpdated();

  const distinctRegions = [...new Set(buckets.map((b) => b.region))].sort();

  const filtered = buckets.filter(
    (b) =>
      (!regionFilter || b.region === regionFilter) &&
      [b.name, b.region, b.access, ...b.tags.map((t) => `${t.key}:${t.value}`)]
        .join(" ")
        .toLowerCase()
        .includes(query.toLowerCase()),
  );
  const rows = [...filtered].sort((a, b) => {
    const mul = sortDir === "asc" ? 1 : -1;
    switch (sortKey) {
      case "name":
        return a.name.localeCompare(b.name) * mul;
      case "region":
        return a.region.localeCompare(b.region) * mul;
      case "access":
        return a.access.localeCompare(b.access) * mul;
      case "objectCount":
        return (a.objectCount - b.objectCount) * mul;
      case "sizeBytes":
        return (a.sizeBytes - b.sizeBytes) * mul;
      default:
        return (a.createdAt - b.createdAt) * mul;
    }
  });

  function toggleSort(key: BucketSortKey) {
    if (sortKey === key) {
      setSortDir((d) => (d === "asc" ? "desc" : "asc"));
    } else {
      setSortKey(key);
      setSortDir(key === "createdAt" || key === "sizeBytes" || key === "objectCount" ? "desc" : "asc");
    }
  }
  const selected = buckets.find((b) => b.name === selectedName) ?? null;
  const selectedIsOwner = selected ? isBucketOwner(selected, currentAccountId) : false;
  const selectedNotEmpty = !!selected && (selected.objectCount > 0 || selected.versionCount > 0);
  const quotaPct = overview.quotaBytes > 0 ? Math.min(100, (overview.totalBytes / overview.quotaBytes) * 100) : 0;

  function copyArn() {
    if (!selected) return;
    copyText(selected.arn);
    setCopiedArn(true);
    setTimeout(() => setCopiedArn(false), 1500);
  }

  const columns: [string, BucketSortKey, (b: BucketView) => ReactNode][] = [
    [
      "Name",
      "name",
      (b) => (
        <span className="inline-flex items-center gap-2">
          <Link
            href={bucketHref(b.name)}
            onClick={(e) => e.stopPropagation()}
            className="font-semibold text-link underline decoration-1 underline-offset-2 hover:text-[#065299]"
          >
            {b.name}
          </Link>
          {!isBucketOwner(b, currentAccountId) && (
            <span className="rounded-full bg-[#e6f2ff] px-2 py-0.5 text-[11px] font-semibold text-link">
              Shared
            </span>
          )}
        </span>
      ),
    ],
    ["AWS Region", "region", (b) => regionLabel(b.region)],
    ["Access", "access", (b) => <AccessBadge access={b.access} />],
    ["Creation date", "createdAt", (b) => when(b.createdAt)],
    ["Objects", "objectCount", (b) => formatNumber(b.objectCount)],
    ["Size", "sizeBytes", (b) => formatBytes(b.sizeBytes)],
  ];

  return (
    <div className="space-y-5 px-4 pb-10 pt-3 sm:px-6">
      <div className="flex flex-wrap items-center gap-3">
        <h1 className="text-2xl font-bold">Buckets</h1>
      </div>

      {/* Account snapshot card */}
      <Panel
        title="Account snapshot"
        actions={
          <Link href="/console/s3/storage-lens" className={btn}>
            <BarChart3 size={15} aria-hidden /> View Storage Lens dashboard
          </Link>
        }
      >
        <div className="mt-1 grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
          <div className="rounded-xl border border-line bg-[#f9f9fa] px-4 py-3">
            <div className="text-xs font-bold uppercase tracking-wide text-muted">Total storage</div>
            <div className="mt-1 text-2xl font-bold text-[#0f141a]">{formatBytes(overview.totalBytes)}</div>
            <div className="mt-0.5 text-xs text-muted">
              Max object size: {formatBytes(overview.maxObjectBytes)}
            </div>
          </div>
          <div className="rounded-xl border border-line bg-[#f9f9fa] px-4 py-3">
            <div className="text-xs font-bold uppercase tracking-wide text-muted">Total objects</div>
            <div className="mt-1 text-2xl font-bold text-[#0f141a]">{formatNumber(overview.objects)}</div>
            <div className="mt-0.5 text-xs text-muted">Current versions across all buckets</div>
          </div>
          <div className="rounded-xl border border-line bg-[#f9f9fa] px-4 py-3">
            <div className="text-xs font-bold uppercase tracking-wide text-muted">Buckets</div>
            <div className="mt-1 text-2xl font-bold text-[#0f141a]">{overview.buckets}</div>
            <div className="mt-0.5 text-xs text-muted">
              Across {overview.byRegion.length} {overview.byRegion.length === 1 ? "Region" : "Regions"}
            </div>
          </div>
          <div className="rounded-xl border border-line bg-[#f9f9fa] px-4 py-3">
            <div className="text-xs font-bold uppercase tracking-wide text-muted">Estimated cost</div>
            <div className="mt-1 text-2xl font-bold text-[#0f141a]">{formatHourly(overview.hourlyRate)}</div>
            <div className="mt-0.5 text-xs text-muted">{formatMonthly(overview.hourlyRate)}</div>
          </div>
        </div>

        <div className="mt-4">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <span className="font-bold text-[#414d5c]">Account storage quota</span>
            <span className="text-muted">
              {formatBytes(overview.totalBytes)} of {formatBytes(overview.quotaBytes)} used ({quotaPct.toFixed(1)}%)
            </span>
          </div>
          <div
            role="progressbar"
            aria-label="Account storage quota used"
            aria-valuenow={Math.round(quotaPct)}
            aria-valuemin={0}
            aria-valuemax={100}
            className="mt-1.5 h-2.5 w-full overflow-hidden rounded-full bg-[#e9ebed]"
          >
            <div
              className={`h-full rounded-full transition-all ${
                quotaPct >= 90 ? "bg-[#db0000]" : quotaPct >= 75 ? "bg-[#d4a017]" : "bg-link"
              }`}
              style={{ width: `${quotaPct}%` }}
            />
          </div>
        </div>
      </Panel>

      {/* General purpose buckets table */}
      <section className="rounded-2xl border border-line bg-white px-5 py-4 shadow-sm">
        <div className="flex flex-wrap items-start gap-3">
          <div>
            <h2 className="text-xl font-bold">
              General purpose buckets{" "}
              <span className="font-normal text-muted">
                ({selected ? 1 : 0}/{rows.length})
              </span>
              <InfoLink topic="general-purpose-buckets" />
            </h2>
            <p className="mt-0.5 text-sm text-[#414d5c]">
              Buckets are containers for data stored in Amazon S3. Bucket names are globally unique across all Rivan accounts.
            </p>
          </div>
          <div className="ml-auto flex flex-wrap items-center gap-2">
            <span className="text-right text-xs leading-tight text-muted">
              Last updated
              <br />
              {updated.label}
            </span>
            <RefreshButton onRefresh={updated.touch} />
            <button type="button" className={btn} disabled={!selected} onClick={copyArn}>
              {copiedArn ? (
                <>
                  <Check size={14} className="text-[#00802f]" aria-hidden /> Copied ARN
                </>
              ) : (
                <>
                  <Copy size={14} aria-hidden /> Copy ARN
                </>
              )}
            </button>
            <button
              type="button"
              className={btn}
              disabled={!selected || !selectedIsOwner || (!selectedNotEmpty && selected.versioning === "Unversioned")}
              title={
                !selected
                  ? "Select a bucket"
                  : !selectedIsOwner
                    ? "Only the bucket owner can empty this bucket"
                    : !selectedNotEmpty && selected.versioning === "Unversioned"
                      ? "This bucket is already empty"
                      : "Permanently delete all objects, versions, and delete markers in this bucket"
              }
              onClick={() => setModal("empty")}
            >
              <FolderOpen size={14} aria-hidden /> Empty
            </button>
            <button
              type="button"
              className={btn}
              disabled={!selected || !selectedIsOwner || selectedNotEmpty}
              title={
                !selected
                  ? "Select a bucket"
                  : !selectedIsOwner
                    ? "Only the bucket owner can delete this bucket"
                    : selectedNotEmpty
                      ? "Bucket must be empty before it can be deleted. Click Empty first."
                      : "Delete this bucket"
              }
              onClick={() => setModal("delete")}
            >
              <Trash2 size={14} aria-hidden /> Delete
            </button>
            <Link href="/console/s3/buckets/create" className={btnPrimary}>
              Create bucket
            </Link>
          </div>
        </div>

        {selectedNotEmpty && (
          <div
            role="status"
            className="mt-3 flex flex-wrap items-center gap-2 rounded-lg border-l-4 border-[#d4a017] bg-[#fffce9] px-3.5 py-2 text-xs text-[#664900]"
          >
            <AlertTriangle size={14} className="shrink-0" aria-hidden />
            <span>
              <b>{selected.name}</b> contains {selected.objectCount} object{selected.objectCount === 1 ? "" : "s"}
              {selected.versionCount > selected.objectCount ? ` (${selected.versionCount} total versions)` : ""}. Empty the bucket before deleting it.
            </span>
          </div>
        )}

        <div className="mt-3 flex flex-wrap items-center gap-2">
          <div className="min-w-[220px] flex-1">
            <FilterBar value={query} onChange={setQuery} placeholder="Find buckets by name, Region, or tag" />
          </div>
          {distinctRegions.length > 1 && (
            <select
              aria-label="Filter by AWS Region"
              className={`${field} w-auto max-w-[240px] py-1.5 text-sm`}
              value={regionFilter}
              onChange={(e) => setRegionFilter(e.target.value)}
            >
              <option value="">All AWS Regions ({distinctRegions.length})</option>
              {distinctRegions.map((r) => (
                <option key={r} value={r}>
                  {regionLabel(r)}
                </option>
              ))}
            </select>
          )}
        </div>

        <div className="mt-2 overflow-x-auto">
          <table className="w-full min-w-[760px] text-sm">
            <thead>
              <tr className="border-b border-[#c6c6cd] text-left">
                <th className="w-10 py-2 pl-3" aria-label="Select" />
                {columns.map(([header, key]) => (
                  <th
                    key={header}
                    className="whitespace-nowrap border-l border-line px-3 py-2 font-bold first:border-0"
                  >
                    <button
                      type="button"
                      onClick={() => toggleSort(key)}
                      className="inline-flex items-center gap-1 hover:text-link"
                    >
                      {header}
                      {sortKey === key &&
                        (sortDir === "asc" ? (
                          <ArrowUp size={13} aria-hidden />
                        ) : (
                          <ArrowDown size={13} aria-hidden />
                        ))}
                    </button>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((b) => {
                const on = b.name === selectedName;
                return (
                  <tr
                    key={b.name}
                    onClick={() => setSelectedName(on ? null : b.name)}
                    className={`cursor-pointer border-b border-line ${
                      on
                        ? "bg-[#f0f7ff] outline outline-2 -outline-offset-2 outline-link"
                        : "hover:bg-[#f9f9fa]"
                    }`}
                  >
                    <td className="py-2 pl-3">
                      <input
                        type="radio"
                        name="selected-bucket"
                        checked={on}
                        onChange={() => setSelectedName(b.name)}
                        onClick={(e) => e.stopPropagation()}
                        aria-label={`Select bucket ${b.name}`}
                      />
                    </td>
                    {columns.map(([header, , cell]) => (
                      <td key={header} className="whitespace-nowrap px-3 py-2">
                        {cell(b)}
                      </td>
                    ))}
                  </tr>
                );
              })}
            </tbody>
          </table>

          {rows.length === 0 && (
            <div className="py-10 text-center text-sm">
              <Database size={32} className="mx-auto mb-2 text-muted" aria-hidden />
              <p className="font-bold">
                {buckets.length === 0 ? "No buckets" : "No matching buckets"}
              </p>
              <p className="mt-1 text-muted">
                {buckets.length === 0
                  ? "Create a general purpose bucket to store and serve objects."
                  : "Try clearing or adjusting your filter."}
              </p>
              {buckets.length === 0 && (
                <Link href="/console/s3/buckets/create" className={`${btnPrimary} mt-4`}>
                  Create bucket
                </Link>
              )}
            </div>
          )}
        </div>
      </section>

      {selected && modal === "empty" && (
        <EmptyBucketModal
          bucket={selected}
          onClose={() => setModal(null)}
        />
      )}
      {selected && modal === "delete" && (
        <DeleteBucketModal
          bucket={selected}
          onClose={() => setModal(null)}
          onDeleted={() => setSelectedName(null)}
        />
      )}
    </div>
  );
}

function EmptyBucketModal({ bucket, onClose }: { bucket: BucketView; onClose: () => void }) {
  const router = useRouter();
  const [confirm, setConfirm] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit() {
    setBusy(true);
    setError(null);
    const res = await s3Send(`/api/s3/buckets/${encodeURIComponent(bucket.name)}`, "PATCH", { op: "empty" });
    setBusy(false);
    if (!res.ok) {
      setError(res.error ?? "Couldn't empty the bucket.");
      return;
    }
    router.refresh();
    onClose();
  }

  return (
    <Modal
      title={`Empty bucket: ${bucket.name}`}
      onClose={onClose}
      footer={
        <>
          <button type="button" className={btn} onClick={onClose}>
            Cancel
          </button>
          <button
            type="button"
            className={btnPrimary}
            disabled={busy || confirm !== "permanently delete"}
            onClick={submit}
          >
            {busy ? "Emptying…" : "Empty"}
          </button>
        </>
      }
    >
      <ErrorAlert message={error} />
      <div className="rounded-lg border border-[#d4a017] bg-[#fffce9] p-3 text-sm text-[#664900]">
        <p className="font-bold">Permanently delete all objects?</p>
        <p className="mt-1 text-xs">
          Emptying <b>{bucket.name}</b> permanently deletes all {bucket.objectCount} object
          {bucket.objectCount === 1 ? "" : "s"} ({bucket.versionCount} version{bucket.versionCount === 1 ? "" : "s"},
          {" "}{formatBytes(bucket.sizeBytes)}) and all delete markers. This cannot be undone.
        </p>
        {bucket.objectLock.enabled && (
          <p className="mt-1.5 text-xs font-semibold">
            Object Lock is enabled on this bucket. Object versions protected by active retention or legal hold cannot be
            deleted and will prevent the bucket from being emptied.
          </p>
        )}
      </div>
      <label className="mt-4 block text-sm">
        To confirm deletion, type <b>permanently delete</b> in the field:
        <input
          className={`${field} mt-1.5`}
          value={confirm}
          onChange={(e) => setConfirm(e.target.value)}
          placeholder="permanently delete"
        />
      </label>
    </Modal>
  );
}

function DeleteBucketModal({
  bucket,
  onClose,
  onDeleted,
}: {
  bucket: BucketView;
  onClose: () => void;
  onDeleted: () => void;
}) {
  const router = useRouter();
  const [confirm, setConfirm] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit() {
    setBusy(true);
    setError(null);
    const res = await s3Send(`/api/s3/buckets/${encodeURIComponent(bucket.name)}`, "DELETE");
    setBusy(false);
    if (!res.ok) {
      setError(res.error ?? "Couldn't delete the bucket.");
      return;
    }
    onDeleted();
    router.refresh();
    onClose();
  }

  return (
    <Modal
      title={`Delete bucket: ${bucket.name}`}
      onClose={onClose}
      footer={
        <>
          <button type="button" className={btn} onClick={onClose}>
            Cancel
          </button>
          <button
            type="button"
            className={btnPrimary}
            disabled={busy || confirm !== bucket.name}
            onClick={submit}
          >
            {busy ? "Deleting…" : "Delete bucket"}
          </button>
        </>
      }
    >
      <ErrorAlert message={error} />
      <p className="text-sm text-[#414d5c]">
        Deleting a bucket cannot be undone. Bucket names are unique; if you delete this bucket, another account
        could use the name.
      </p>
      <label className="mt-4 block text-sm">
        To confirm deletion, enter the name of the bucket: <b>{bucket.name}</b>
        <input
          className={`${field} mt-1.5`}
          value={confirm}
          onChange={(e) => setConfirm(e.target.value)}
          placeholder={bucket.name}
        />
      </label>
    </Modal>
  );
}
