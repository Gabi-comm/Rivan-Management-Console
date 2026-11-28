"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { Play, Plus, RotateCw, XCircle } from "lucide-react";
import type { BatchJobView } from "@/lib/s3-types";
import { FilterBar } from "@/components/vpc/VpcDetails";
import { ErrorAlert, Modal, send } from "@/components/vpc/ui";
import { btn, btnPrimary } from "@/components/vpc/styles";
import { batchStatusTone, regionLabel, when } from "./format";

export function BatchStatusBadge({ status }: { status: BatchJobView["status"] }) {
  const tone = batchStatusTone(status);
  const cls =
    tone === "ok"
      ? "border-[#b7e4c7] bg-[#f2fcf3] text-[#00592b]"
      : tone === "warn"
        ? "border-[#e7c66b] bg-[#fffce9] text-[#7a5b00]"
        : tone === "danger"
          ? "border-[#f5b5b5] bg-[#fff2f2] text-[#b80000]"
          : tone === "info"
            ? "border-[#c6d9f1] bg-[#f0f7ff] text-link"
            : "border-line bg-[#f9f9fa] text-muted";
  return (
    <span className={`inline-flex items-center rounded-full border px-2 py-0.5 text-xs font-bold ${cls}`}>
      {status === "Suspended" ? "Awaiting confirmation" : status}
    </span>
  );
}

export function BatchJobsList() {
  const [jobs, setJobs] = useState<BatchJobView[]>([]);
  const [query, setQuery] = useState("");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [reloadKey, setReloadKey] = useState(0);
  const [busy, setBusy] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(() => {
    setLoading(true);
    setReloadKey((k) => k + 1);
  }, []);

  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const res = await fetch("/api/s3/batch-jobs", { cache: "no-store" });
        const data = (await res.json().catch(() => null)) as BatchJobView[] | { error?: string } | null;
        if (!active) return;
        if (!res.ok) {
          setError((data && !Array.isArray(data) && data.error) || "Couldn't load Batch Operations jobs.");
          return;
        }
        setError(null);
        setJobs(Array.isArray(data) ? data : []);
      } catch {
        if (active) setError("Network error while loading Batch Operations jobs.");
      } finally {
        if (active) setLoading(false);
      }
    })();
    return () => {
      active = false;
    };
  }, [reloadKey]);

  const rows = jobs.filter((j) =>
    [j.id, j.description, j.status, j.operation.type, j.region]
      .join(" ")
      .toLowerCase()
      .includes(query.toLowerCase()),
  );
  const selected = jobs.find((j) => j.id === selectedId) ?? null;

  async function patchSelected(payload: { action: "confirm" | "cancel" }) {
    if (!selected) return;
    setBusy(true);
    setError(null);
    const res = await send(`/api/s3/batch-jobs/${encodeURIComponent(selected.id)}`, "PATCH", payload);
    setBusy(false);
    if (!res.ok) {
      setError(res.error ?? "Couldn't update job.");
      return;
    }
    setConfirming(false);
    load();
  }

  return (
    <div className="space-y-5 px-4 pb-10 pt-3 sm:px-6">
      <div>
        <h1 className="text-2xl font-bold">Batch Operations</h1>
        <p className="mt-0.5 text-sm text-[#414d5c]">
          Perform large-scale batch actions across S3 objects — copy, tagging, ACLs, Glacier restores, Object Lock, and
          Batch Replication.
        </p>
      </div>

      <section className="rounded-2xl border border-line bg-white px-5 py-4 shadow-sm">
        <div className="flex flex-wrap items-center gap-3">
          <h2 className="text-xl font-bold">
            Jobs <span className="font-normal text-muted">({rows.length})</span>
          </h2>
          <div className="ml-auto flex flex-wrap items-center gap-2">
            <button type="button" className={btn} disabled={loading} onClick={load}>
              <RotateCw size={14} className={loading ? "animate-spin" : ""} aria-hidden /> Refresh
            </button>
            <button
              type="button"
              className={btn}
              disabled={busy || !selected || selected.status !== "Suspended"}
              onClick={() => setConfirming(true)}
            >
              <Play size={14} aria-hidden /> Confirm and run
            </button>
            <button
              type="button"
              className={btn}
              disabled={
                busy ||
                !selected ||
                ["Complete", "Cancelled", "Failed"].includes(selected.status)
              }
              onClick={() => patchSelected({ action: "cancel" })}
            >
              <XCircle size={14} aria-hidden /> Cancel job
            </button>
            <Link href="/console/s3/batch-operations/create" className={btnPrimary}>
              <Plus size={15} aria-hidden /> Create job
            </Link>
          </div>
        </div>

        <div className="mt-3">
          <ErrorAlert message={error} />
          <FilterBar value={query} onChange={setQuery} placeholder="Find jobs by ID, description, operation, or status" />
        </div>

        <div className="mt-2 overflow-x-auto">
          <table className="w-full min-w-[820px] text-sm">
            <thead>
              <tr className="border-b border-[#c6c6cd] text-left">
                <th className="w-10 py-2 pl-3" aria-label="Select" />
                <th className="py-2 pr-4 font-bold">Job ID</th>
                <th className="py-2 pr-4 font-bold">Description</th>
                <th className="py-2 pr-4 font-bold">Status</th>
                <th className="py-2 pr-4 font-bold">Operation</th>
                <th className="py-2 pr-4 font-bold">Priority</th>
                <th className="py-2 pr-4 font-bold">Progress</th>
                <th className="py-2 pr-4 font-bold">AWS Region</th>
                <th className="py-2 font-bold">Created</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((job) => {
                const on = job.id === selectedId;
                const done = job.progress.succeeded + job.progress.failed;
                const pct = job.progress.total > 0 ? Math.round((done / job.progress.total) * 100) : 0;
                return (
                  <tr
                    key={job.id}
                    onClick={() => setSelectedId(on ? null : job.id)}
                    className={`cursor-pointer border-b border-line ${
                      on ? "bg-[#f0f7ff] outline outline-2 -outline-offset-2 outline-link" : "hover:bg-[#f9f9fa]"
                    }`}
                  >
                    <td className="py-2 pl-3">
                      <input
                        type="radio"
                        name="selected-batch-job"
                        checked={on}
                        onChange={() => setSelectedId(job.id)}
                        onClick={(e) => e.stopPropagation()}
                        aria-label={`Select job ${job.id}`}
                      />
                    </td>
                    <td className="whitespace-nowrap py-2.5 pr-4 font-mono text-xs">
                      <Link
                        href={`/console/s3/batch-operations/${encodeURIComponent(job.id)}`}
                        onClick={(e) => e.stopPropagation()}
                        className="font-semibold text-link underline hover:text-[#065299]"
                      >
                        {job.id.slice(0, 12)}…
                      </Link>
                    </td>
                    <td className="py-2.5 pr-4">{job.description || "–"}</td>
                    <td className="whitespace-nowrap py-2.5 pr-4">
                      <BatchStatusBadge status={job.status} />
                    </td>
                    <td className="whitespace-nowrap py-2.5 pr-4 font-medium">{job.operation.type}</td>
                    <td className="whitespace-nowrap py-2.5 pr-4 font-mono text-xs">{job.priority}</td>
                    <td className="whitespace-nowrap py-2.5 pr-4 text-xs">
                      <div>
                        {job.progress.succeeded}/{job.progress.total} succeeded
                        {job.progress.failed > 0 && (
                          <span className="ml-1 font-bold text-[#b80000]">({job.progress.failed} failed)</span>
                        )}
                      </div>
                      <div className="mt-1 h-1.5 w-28 overflow-hidden rounded-full bg-[#e9ebed]">
                        <div className="h-full rounded-full bg-link" style={{ width: `${pct}%` }} />
                      </div>
                    </td>
                    <td className="whitespace-nowrap py-2.5 pr-4 text-xs">{regionLabel(job.region)}</td>
                    <td className="whitespace-nowrap py-2.5 text-xs text-muted">{when(job.createdAt)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>

          {rows.length === 0 && !loading && (
            <div className="py-10 text-center text-sm">
              <p className="font-bold">{jobs.length === 0 ? "No Batch Operations jobs" : "No matching jobs"}</p>
              <p className="mt-1 text-muted">
                {jobs.length === 0
                  ? "Create a Batch Operations job to process objects across a bucket using a CSV or S3-generated manifest."
                  : "Try adjusting your filter."}
              </p>
              {jobs.length === 0 && (
                <Link href="/console/s3/batch-operations/create" className={`${btnPrimary} mt-4`}>
                  Create job
                </Link>
              )}
            </div>
          )}
        </div>
      </section>

      {confirming && selected && (
        <Modal
          title="Confirm and run job"
          onClose={() => setConfirming(false)}
          footer={
            <>
              <button type="button" className={btn} onClick={() => setConfirming(false)}>
                Cancel
              </button>
              <button
                type="button"
                className={btnPrimary}
                disabled={busy}
                onClick={() => patchSelected({ action: "confirm" })}
              >
                {busy ? "Starting…" : "Run job"}
              </button>
            </>
          }
        >
          <p className="text-sm text-[#414d5c]">
            Confirm and run Batch Operations job <code className="font-mono">{selected.id}</code> (
            <b>{selected.operation.type}</b>) against{" "}
            {selected.manifest.type === "CSV"
              ? `CSV manifest s3://${selected.manifest.bucket}/${selected.manifest.key}`
              : `bucket ${selected.manifest.bucket}`}
            ?
          </p>
        </Modal>
      )}
    </div>
  );
}
