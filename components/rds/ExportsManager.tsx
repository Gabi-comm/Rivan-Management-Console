"use client";

import { InfoLink } from "@/components/console/InfoLink";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { CheckCircle2, Clock, Loader2, UploadCloud, XCircle } from "lucide-react";
import type { CreateExportInput, ExportTaskView } from "@/lib/s3-types";
import { FilterBar } from "@/components/vpc/VpcDetails";
import { RefreshButton, useLastUpdated } from "@/components/vpc/VpcList";
import { ErrorAlert, Modal, send } from "@/components/vpc/ui";
import { btn, btnPrimary, field, fieldError } from "@/components/vpc/styles";
import { bucketHref, dash, formatBytes, when } from "@/components/s3/format";

export type SnapshotOption = {
  id: string;
  name: string;
  engine: string;
  state: string;
  kind: "Manual" | "System";
};

export function ExportsManager({
  exports,
  snapshots,
  buckets,
  region,
  initialSnapshotId,
}: {
  exports: ExportTaskView[];
  snapshots: SnapshotOption[];
  buckets: { name: string; region: string }[];
  region: string;
  initialSnapshotId?: string;
}) {
  const router = useRouter();
  const [query, setQuery] = useState("");
  const [creating, setCreating] = useState(!!initialSnapshotId);
  const updated = useLastUpdated();

  const hasActive = exports.some((e) => e.status === "STARTING" || e.status === "IN_PROGRESS");

  useEffect(() => {
    if (!hasActive) return;
    const timer = setInterval(() => {
      router.refresh();
    }, 2000);
    return () => clearInterval(timer);
  }, [hasActive, router]);

  const rows = exports.filter((e) =>
    [e.id, e.snapshotName, e.sourceEngine, e.bucket, e.prefix, e.status, e.message]
      .join(" ")
      .toLowerCase()
      .includes(query.toLowerCase()),
  );

  function closeCreate() {
    setCreating(false);
    if (initialSnapshotId) {
      router.replace("/console/rds/exports", { scroll: false });
    }
  }

  return (
    <>
      <section className="rounded-2xl border border-line bg-white px-5 py-4 shadow-sm">
        <div className="flex flex-wrap items-start gap-3">
          <div>
            <h1 className="text-xl font-bold">
              Exports in Amazon S3{" "}
              <span className="font-normal text-muted">({rows.length})</span>
              <InfoLink topic="exports-in-amazon-s3" />
            </h1>
            <p className="mt-0.5 text-sm text-[#414d5c]">
              Export RDS snapshot data and metadata directly to an Amazon S3 bucket in {region}.
            </p>
          </div>
          <div className="ml-auto flex flex-wrap items-center gap-2">
            <span className="text-right text-xs leading-tight text-muted">
              Last updated
              <br />
              {updated.label}
            </span>
            <RefreshButton onRefresh={updated.touch} />
            <button type="button" className={btnPrimary} onClick={() => setCreating(true)}>
              <UploadCloud size={15} aria-hidden /> Export to Amazon S3
            </button>
          </div>
        </div>

        <div className="mt-3">
          <FilterBar value={query} onChange={setQuery} placeholder="Filter exports" />
        </div>

        <div className="mt-2 overflow-x-auto">
          <table className="w-full min-w-[960px] text-sm">
            <thead>
              <tr className="border-b border-[#c6c6cd] text-left">
                {[
                  "Export identifier",
                  "Snapshot",
                  "Engine",
                  "S3 bucket & prefix",
                  "Status",
                  "Size",
                  "Created",
                  "Completed",
                  "Message",
                ].map((h) => (
                  <th key={h} className="whitespace-nowrap px-3 py-2 font-bold">
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((exp) => {
                const destPrefix = `${exp.prefix ? `${exp.prefix}/` : ""}${exp.id}/`;
                return (
                  <tr key={exp.id} className="border-b border-line hover:bg-[#f9f9fa]">
                    <td className="whitespace-nowrap px-3 py-2 font-semibold">{exp.id}</td>
                    <td className="whitespace-nowrap px-3 py-2">{exp.snapshotName}</td>
                    <td className="whitespace-nowrap px-3 py-2">{exp.sourceEngine}</td>
                    <td className="whitespace-nowrap px-3 py-2">
                      <Link
                        href={bucketHref(exp.bucket, { prefix: destPrefix })}
                        className="font-mono text-xs text-link underline hover:text-[#065299]"
                      >
                        s3://{exp.bucket}/{destPrefix}
                      </Link>
                    </td>
                    <td className="whitespace-nowrap px-3 py-2">
                      <ExportStatusBadge status={exp.status} />
                    </td>
                    <td className="whitespace-nowrap px-3 py-2">
                      {exp.sizeBytes > 0 ? formatBytes(exp.sizeBytes) : dash}
                    </td>
                    <td className="whitespace-nowrap px-3 py-2">{when(exp.createdAt)}</td>
                    <td className="whitespace-nowrap px-3 py-2">
                      {exp.completedAt ? when(exp.completedAt) : dash}
                    </td>
                    <td className="max-w-xs px-3 py-2 text-xs text-[#414d5c]">{exp.message || dash}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>

          {rows.length === 0 && (
            <div className="py-10 text-center text-sm">
              <p className="font-bold">
                {exports.length === 0 ? "No exports in Amazon S3" : "No matching exports"}
              </p>
              <p className="mt-1 text-muted">
                {exports.length === 0
                  ? "Export an available DB snapshot to an S3 bucket in this Region."
                  : "Try clearing or adjusting your filter."}
              </p>
              {exports.length === 0 && (
                <button type="button" className={`${btnPrimary} mt-4`} onClick={() => setCreating(true)}>
                  Export to Amazon S3
                </button>
              )}
            </div>
          )}
        </div>
      </section>

      {creating && (
        <ExportToS3Modal
          snapshots={snapshots}
          buckets={buckets}
          region={region}
          initialSnapshotId={initialSnapshotId}
          onClose={closeCreate}
          onCreated={() => {
            closeCreate();
            router.refresh();
          }}
        />
      )}
    </>
  );
}

function ExportStatusBadge({ status }: { status: ExportTaskView["status"] }) {
  if (status === "COMPLETE") {
    return (
      <span className="inline-flex items-center gap-1 font-medium text-[#00802f]">
        <CheckCircle2 size={14} aria-hidden /> Complete
      </span>
    );
  }
  if (status === "FAILED") {
    return (
      <span className="inline-flex items-center gap-1 font-medium text-[#db0000]">
        <XCircle size={14} aria-hidden /> Failed
      </span>
    );
  }
  if (status === "IN_PROGRESS") {
    return (
      <span className="inline-flex items-center gap-1 font-medium text-link">
        <Loader2 size={14} className="animate-spin" aria-hidden /> In progress
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1 font-medium text-[#8a4b00]">
      <Clock size={14} aria-hidden /> Starting
    </span>
  );
}

function ExportToS3Modal({
  snapshots,
  buckets,
  region,
  initialSnapshotId,
  onClose,
  onCreated,
}: {
  snapshots: SnapshotOption[];
  buckets: { name: string; region: string }[];
  region: string;
  initialSnapshotId?: string;
  onClose: () => void;
  onCreated: () => void;
}) {
  const availableSnaps = snapshots.filter((s) => s.state === "available");
  const regionalBuckets = buckets.filter((b) => b.region === region);

  const defaultSnap =
    availableSnaps.find((s) => s.id === initialSnapshotId)?.id ?? availableSnaps[0]?.id ?? "";
  const defaultSnapName = availableSnaps.find((s) => s.id === defaultSnap)?.name ?? "";

  const [snapshotId, setSnapshotId] = useState(defaultSnap);
  const [name, setName] = useState(() =>
    defaultSnapName ? `export-${defaultSnapName.replace(/[^a-zA-Z0-9-]/g, "-").slice(0, 48)}` : "",
  );
  const [bucket, setBucket] = useState(regionalBuckets[0]?.name ?? "");
  const [prefix, setPrefix] = useState("rds-exports");
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit() {
    setBusy(true);
    setErrors({});
    setFormError(null);
    const body: CreateExportInput = {
      snapshotId,
      bucket,
      prefix: prefix.trim(),
      name: name.trim(),
    };
    const res = await send("/api/rds/exports", "POST", body);
    setBusy(false);
    if (!res.ok) {
      setErrors(res.errors ?? {});
      setFormError(res.error ?? "Couldn't start the S3 export.");
      return;
    }
    onCreated();
  }

  return (
    <Modal
      title="Export to Amazon S3"
      onClose={onClose}
      wide
      footer={
        <>
          <button type="button" className={btn} onClick={onClose}>
            Cancel
          </button>
          <button
            type="button"
            className={btnPrimary}
            disabled={busy || !snapshotId || !bucket || !name.trim()}
            onClick={submit}
          >
            {busy ? "Starting export…" : "Start export"}
          </button>
        </>
      }
    >
      <ErrorAlert message={formError} />
      <p className="text-sm text-[#414d5c]">
        Export an RDS snapshot in <b>{region}</b> to an S3 bucket in the same Region.
      </p>

      <div className="mt-4 space-y-4">
        <label className="block text-sm font-bold">
          Snapshot
          <select
            className={`${field} mt-1 font-normal ${errors.snapshotId ? fieldError : ""}`}
            value={snapshotId}
            onChange={(e) => {
              const id = e.target.value;
              setSnapshotId(id);
              const s = availableSnaps.find((x) => x.id === id);
              if (s && !name.trim()) {
                setName(`export-${s.name.replace(/[^a-zA-Z0-9-]/g, "-").slice(0, 48)}`);
              }
            }}
          >
            {availableSnaps.length === 0 ? (
              <option value="">No available snapshots in {region}</option>
            ) : (
              availableSnaps.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name} ({s.engine} · {s.kind})
                </option>
              ))
            )}
          </select>
          {errors.snapshotId && (
            <span className="mt-1 block text-xs font-normal text-[#db0000]">{errors.snapshotId}</span>
          )}
          {availableSnaps.length === 0 && (
            <span className="mt-1 block text-xs font-normal text-muted">
              Take a snapshot on the{" "}
              <Link href="/console/rds/snapshots" className="text-link underline">
                RDS Snapshots
              </Link>{" "}
              page first.
            </span>
          )}
        </label>

        <label className="block text-sm font-bold">
          Export identifier
          <input
            className={`${field} mt-1 font-normal ${errors.name ? fieldError : ""}`}
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="my-db-export-01"
          />
          <span className="mt-0.5 block text-xs font-normal text-muted">
            Start with a letter; up to 60 letters, digits, or hyphens.
          </span>
          {errors.name && (
            <span className="mt-1 block text-xs font-normal text-[#db0000]">{errors.name}</span>
          )}
        </label>

        <div>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <label htmlFor="export-s3-bucket" className="text-sm font-bold">
              S3 bucket ({region})
            </label>
            <Link href="/console/s3/buckets/create" className="text-xs font-bold text-link hover:underline">
              Create bucket
            </Link>
          </div>
          <select
            id="export-s3-bucket"
            className={`${field} mt-1 ${errors.bucket ? fieldError : ""}`}
            value={bucket}
            onChange={(e) => setBucket(e.target.value)}
          >
            {regionalBuckets.length === 0 ? (
              <option value="">No S3 buckets in {region}</option>
            ) : (
              regionalBuckets.map((b) => (
                <option key={b.name} value={b.name}>
                  {b.name} ({b.region})
                </option>
              ))
            )}
          </select>
          {errors.bucket && (
            <span className="mt-1 block text-xs text-[#db0000]">{errors.bucket}</span>
          )}
          {regionalBuckets.length === 0 && (
            <p className="mt-1 text-xs text-muted">
              Exports require an S3 bucket in <b>{region}</b>.{" "}
              <Link href="/console/s3/buckets/create" className="text-link underline">
                Create a bucket in {region}
              </Link>
              .
            </p>
          )}
        </div>

        <label className="block text-sm font-bold">
          S3 prefix <span className="font-normal italic text-muted">- optional</span>
          <input
            className={`${field} mt-1 font-normal ${errors.prefix ? fieldError : ""}`}
            value={prefix}
            onChange={(e) => setPrefix(e.target.value)}
            placeholder="rds-exports"
          />
          {errors.prefix && (
            <span className="mt-1 block text-xs font-normal text-[#db0000]">{errors.prefix}</span>
          )}
        </label>
      </div>
    </Modal>
  );
}
