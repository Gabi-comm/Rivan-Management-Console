"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { Play, RotateCw, XCircle } from "lucide-react";
import type { BatchJobView } from "@/lib/s3-types";
import { CopyButton, ErrorAlert, KeyValue, Modal, Panel, send } from "@/components/vpc/ui";
import { btn, btnPrimary, field } from "@/components/vpc/styles";
import { BatchStatusBadge } from "./BatchJobsList";
import { dash, formatNumber, objectPageHref, regionLabel, storageClassLabel, when } from "./format";

function describeOperation(op: BatchJobView["operation"]): string {
  switch (op.type) {
    case "Copy":
      return `Copy to s3://${op.destinationBucket}/${op.prefix}${op.storageClass ? ` (storage class: ${storageClassLabel(op.storageClass)})` : ""}`;
    case "ReplaceTags":
      return `Replace all tags (${op.tags.map((t) => `${t.key}=${t.value}`).join(", ") || "none"})`;
    case "DeleteTags":
      return "Delete all object tags";
    case "ReplaceAcl":
      return `Replace ACL with canned ACL "${op.acl}"`;
    case "Restore":
      return `Restore archived objects (${op.tier} tier, available for ${op.days} day${op.days === 1 ? "" : "s"})`;
    case "ObjectLockRetention":
      return `Set Object Lock retention (${op.mode}, retain until ${when(op.retainUntil)})`;
    case "ObjectLockLegalHold":
      return `Set Object Lock legal hold: ${op.legalHold ? "On" : "Off"}`;
    case "Replicate":
      return "Replicate existing objects using bucket replication rules";
  }
}

function describeManifest(m: BatchJobView["manifest"]): string {
  if (m.type === "CSV") return `CSV manifest s3://${m.bucket}/${m.key}`;
  const parts = [`s3://${m.bucket}/${m.prefix || ""}`, `${m.includedVersions} versions`];
  if (m.storageClasses.length) parts.push(`classes: ${m.storageClasses.map(storageClassLabel).join(", ")}`);
  if (m.createdAfter) parts.push(`created after ${when(m.createdAfter)}`);
  if (m.createdBefore) parts.push(`created before ${when(m.createdBefore)}`);
  if (m.replicationStatus) parts.push(`replication: ${m.replicationStatus}`);
  return `Generated manifest (${parts.join(" · ")})`;
}

export function BatchJobDetail({ jobId }: { jobId: string }) {
  const [job, setJob] = useState<BatchJobView | null>(null);
  const [loading, setLoading] = useState(true);
  const [reloadKey, setReloadKey] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [priorityModal, setPriorityModal] = useState(false);
  const [priorityDraft, setPriorityDraft] = useState("10");
  const [confirmRunModal, setConfirmRunModal] = useState(false);

  const load = useCallback(() => {
    setLoading(true);
    setReloadKey((k) => k + 1);
  }, []);

  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const res = await fetch(`/api/s3/batch-jobs/${encodeURIComponent(jobId)}`, { cache: "no-store" });
        const data = (await res.json().catch(() => null)) as (BatchJobView & { error?: string }) | null;
        if (!active) return;
        if (!res.ok || !data?.id) {
          setError(data?.error ?? "Couldn't load Batch Operations job.");
          return;
        }
        setError(null);
        setJob(data);
        setPriorityDraft(String(data.priority));
      } catch {
        if (active) setError("Network error while loading job.");
      } finally {
        if (active) setLoading(false);
      }
    })();
    return () => {
      active = false;
    };
  }, [jobId, reloadKey]);

  // Auto-refresh while active/preparing/ready
  useEffect(() => {
    if (!job) return;
    if (!["New", "Preparing", "Ready", "Active", "Cancelling", "Pausing", "Failing"].includes(job.status)) return;
    const t = setInterval(load, 2500);
    return () => clearInterval(t);
  }, [job, load]);

  async function patchJob(payload: { action: "confirm" | "cancel" } | { priority: number }) {
    setBusy(true);
    setError(null);
    const res = await send(`/api/s3/batch-jobs/${encodeURIComponent(jobId)}`, "PATCH", payload);
    setBusy(false);
    if (!res.ok) {
      setError(res.error ?? "Couldn't update job.");
      return;
    }
    setConfirmRunModal(false);
    setPriorityModal(false);
    load();
  }

  const done = job ? job.progress.succeeded + job.progress.failed : 0;
  const pct = job && job.progress.total > 0 ? Math.round((done / job.progress.total) * 100) : 0;
  const terminal = !!job && ["Complete", "Cancelled", "Failed"].includes(job.status);

  return (
    <div className="space-y-5 px-4 pb-10 pt-3 sm:px-6">
      <div className="flex flex-wrap items-start gap-3">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2.5">
            <h1 className="break-all font-mono text-xl font-bold">{jobId}</h1>
            {job && <BatchStatusBadge status={job.status} />}
          </div>
          {job?.description && <p className="mt-1 text-sm text-[#414d5c]">{job.description}</p>}
        </div>

        <div className="ml-auto flex flex-wrap items-center gap-2">
          <button type="button" className={btn} disabled={loading} onClick={load}>
            <RotateCw size={14} className={loading ? "animate-spin" : ""} aria-hidden /> Refresh
          </button>
          {job && !terminal && (
            <button type="button" className={btn} disabled={busy} onClick={() => setPriorityModal(true)}>
              Update priority
            </button>
          )}
          {job?.status === "Suspended" && (
            <button type="button" className={btnPrimary} disabled={busy} onClick={() => setConfirmRunModal(true)}>
              <Play size={14} aria-hidden /> Confirm and run
            </button>
          )}
          {job && !terminal && (
            <button
              type="button"
              className={btn}
              disabled={busy}
              onClick={() => patchJob({ action: "cancel" })}
            >
              <XCircle size={14} aria-hidden /> Cancel job
            </button>
          )}
        </div>
      </div>

      <ErrorAlert message={error} />

      {job && (
        <>
          {/* Progress & KPIs */}
          <Panel title="Job progress">
            <div className="mt-1 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
              <div className="rounded-xl border border-line bg-[#f9f9fa] px-4 py-3">
                <div className="text-xs font-bold uppercase tracking-wide text-muted">Total objects</div>
                <div className="mt-1 text-2xl font-bold">{formatNumber(job.progress.total)}</div>
              </div>
              <div className="rounded-xl border border-line bg-[#f9f9fa] px-4 py-3">
                <div className="text-xs font-bold uppercase tracking-wide text-muted">Succeeded</div>
                <div className="mt-1 text-2xl font-bold text-[#00802f]">
                  {formatNumber(job.progress.succeeded)}
                </div>
              </div>
              <div className="rounded-xl border border-line bg-[#f9f9fa] px-4 py-3">
                <div className="text-xs font-bold uppercase tracking-wide text-muted">Failed</div>
                <div
                  className={`mt-1 text-2xl font-bold ${job.progress.failed > 0 ? "text-[#b80000]" : "text-[#0f141a]"}`}
                >
                  {formatNumber(job.progress.failed)}
                </div>
              </div>
              <div className="rounded-xl border border-line bg-[#f9f9fa] px-4 py-3">
                <div className="text-xs font-bold uppercase tracking-wide text-muted">Completed</div>
                <div className="mt-1 text-2xl font-bold">{pct}%</div>
              </div>
            </div>
            <div className="mt-4 h-2.5 w-full overflow-hidden rounded-full bg-[#e9ebed]">
              <div className="h-full rounded-full bg-link transition-all" style={{ width: `${pct}%` }} />
            </div>
          </Panel>

          {/* Overview */}
          <Panel title="Job overview">
            <div className="mt-2 grid gap-x-6 gap-y-4 sm:grid-cols-2 lg:grid-cols-3">
              <KeyValue label="Job ID">
                <span className="inline-flex items-center gap-1.5 font-mono text-xs">
                  <CopyButton value={job.id} label="" />
                  {job.id}
                </span>
              </KeyValue>
              <KeyValue label="AWS Region">{regionLabel(job.region)}</KeyValue>
              <KeyValue label="Priority">{job.priority}</KeyValue>
              <KeyValue label="Operation">{describeOperation(job.operation)}</KeyValue>
              <KeyValue label="Created">{when(job.createdAt)}</KeyValue>
              <KeyValue label="Terminated">{job.terminatedAt ? when(job.terminatedAt) : dash}</KeyValue>
              <KeyValue label="Manifest">{describeManifest(job.manifest)}</KeyValue>
              <KeyValue label="Completion report">
                {job.report ? (
                  job.reportKey ? (
                    <Link
                      href={objectPageHref(job.report.bucket, job.reportKey)}
                      className="font-mono text-xs text-link underline"
                    >
                      s3://{job.report.bucket}/{job.reportKey}
                    </Link>
                  ) : (
                    <span className="font-mono text-xs">
                      s3://{job.report.bucket}/{job.report.prefix} ({job.report.scope})
                    </span>
                  )
                ) : (
                  "Disabled"
                )}
              </KeyValue>
            </div>
          </Panel>

          {/* Failure reasons */}
          {job.failureReasons.length > 0 && (
            <Panel title="Failure reasons" count={`(${job.failureReasons.length})`}>
              <ul className="mt-2 list-disc space-y-1 pl-5 text-sm text-[#b80000]">
                {job.failureReasons.map((r, i) => (
                  <li key={i}>{r}</li>
                ))}
              </ul>
            </Panel>
          )}
        </>
      )}

      {confirmRunModal && job && (
        <Modal
          title="Confirm and run job"
          onClose={() => setConfirmRunModal(false)}
          footer={
            <>
              <button type="button" className={btn} onClick={() => setConfirmRunModal(false)}>
                Cancel
              </button>
              <button
                type="button"
                className={btnPrimary}
                disabled={busy}
                onClick={() => patchJob({ action: "confirm" })}
              >
                {busy ? "Starting…" : "Run job"}
              </button>
            </>
          }
        >
          <p className="text-sm text-[#414d5c]">
            Run Batch Operations job <code className="font-mono">{job.id}</code> (<b>{describeOperation(job.operation)}</b>)
            {job.progress.total > 0 ? (
              <>
                {" "}
                on <b>{formatNumber(job.progress.total)}</b> object{job.progress.total === 1 ? "" : "s"}?
              </>
            ) : (
              <> using {describeManifest(job.manifest)}?</>
            )}
          </p>
        </Modal>
      )}

      {priorityModal && job && (
        <Modal
          title="Update job priority"
          onClose={() => setPriorityModal(false)}
          footer={
            <>
              <button type="button" className={btn} onClick={() => setPriorityModal(false)}>
                Cancel
              </button>
              <button
                type="button"
                className={btnPrimary}
                disabled={busy}
                onClick={() => {
                  const n = Number(priorityDraft);
                  if (!Number.isInteger(n) || n < 0) {
                    setError("Priority must be a non-negative integer.");
                    return;
                  }
                  patchJob({ priority: n });
                }}
              >
                {busy ? "Saving…" : "Save"}
              </button>
            </>
          }
        >
          <label className="block text-sm font-bold">
            Priority (higher numbers indicate higher priority)
            <input
              type="number"
              min={0}
              className={`${field} mt-1.5 font-normal`}
              value={priorityDraft}
              onChange={(e) => setPriorityDraft(e.target.value)}
            />
          </label>
        </Modal>
      )}
    </div>
  );
}
