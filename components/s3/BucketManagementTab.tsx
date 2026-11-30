"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import { AlertTriangle, CheckCircle2, Info, MinusCircle, Plus, RotateCw, Trash2, XCircle } from "lucide-react";
import type {
  BucketOp,
  BucketView,
  InventoryConfig,
  LifecycleRule,
  MultipartUploadView,
  ReplicationRule,
} from "@/lib/s3-types";
import { ErrorAlert, Modal, Panel, send } from "@/components/vpc/ui";
import { btn, btnPrimary } from "@/components/vpc/styles";
import { LifecycleRuleModal } from "./LifecycleRuleModal";
import { InventoryConfigModal, ReplicationRuleModal } from "./ReplicationInventoryModals";
import { dash, formatBytes, storageClassLabel, when } from "./format";

export function BucketManagementTab({
  bucket,
  buckets,
}: {
  bucket: BucketView;
  buckets: { name: string; region: string }[];
}) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Lifecycle state
  const [lcEditing, setLcEditing] = useState<{ mode: "create" } | { mode: "edit"; rule: LifecycleRule } | null>(null);
  const [lcDeleting, setLcDeleting] = useState<LifecycleRule | null>(null);

  // Replication state
  const [repEditing, setRepEditing] = useState<{ mode: "create" } | { mode: "edit"; rule: ReplicationRule } | null>(
    null,
  );
  const [repDeleting, setRepDeleting] = useState<ReplicationRule | null>(null);
  const [batchPrompt, setBatchPrompt] = useState(false);

  // Inventory state
  const [invEditing, setInvEditing] = useState<{ mode: "create" } | { mode: "edit"; cfg: InventoryConfig } | null>(
    null,
  );
  const [invDeleting, setInvDeleting] = useState<InventoryConfig | null>(null);

  // Incomplete multipart uploads state
  const [mpus, setMpus] = useState<MultipartUploadView[]>([]);
  const [mpuLoading, setMpuLoading] = useState(true);
  const [mpuReloadKey, setMpuReloadKey] = useState(0);
  const [mpuError, setMpuError] = useState<string | null>(null);
  const [mpuAborting, setMpuAborting] = useState<MultipartUploadView | "all" | null>(null);

  const loadMpus = useCallback(() => {
    setMpuLoading(true);
    setMpuReloadKey((k) => k + 1);
  }, []);

  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const res = await fetch(`/api/s3/buckets/${encodeURIComponent(bucket.name)}/multipart`, {
          cache: "no-store",
        });
        const data = (await res.json().catch(() => null)) as MultipartUploadView[] | { error?: string } | null;
        if (!active) return;
        if (!res.ok) {
          setMpuError((data && !Array.isArray(data) && data.error) || "Couldn't load incomplete multipart uploads.");
          return;
        }
        setMpuError(null);
        setMpus(Array.isArray(data) ? data : []);
      } catch {
        if (active) setMpuError("Network error while loading incomplete multipart uploads.");
      } finally {
        if (active) setMpuLoading(false);
      }
    })();
    return () => {
      active = false;
    };
  }, [bucket.name, mpuReloadKey]);

  async function abortMpu(target: MultipartUploadView | "all") {
    setBusy(true);
    setMpuError(null);
    const list = target === "all" ? mpus : [target];
    for (const u of list) {
      const res = await send(
        `/api/s3/buckets/${encodeURIComponent(bucket.name)}/multipart?uploadId=${encodeURIComponent(u.uploadId)}`,
        "DELETE",
      );
      if (!res.ok) {
        setMpuError(res.error ?? `Couldn't abort multipart upload ${u.uploadId}.`);
        break;
      }
    }
    setBusy(false);
    setMpuAborting(null);
    loadMpus();
    router.refresh();
  }

  async function patchBucket(body: BucketOp, fallbackErr: string): Promise<string | null> {
    setBusy(true);
    setError(null);
    const res = await send(`/api/s3/buckets/${encodeURIComponent(bucket.name)}`, "PATCH", body);
    setBusy(false);
    if (!res.ok) {
      const msg = res.error ?? fallbackErr;
      setError(msg);
      return msg;
    }
    router.refresh();
    return null;
  }

  function describeScope(r: LifecycleRule): string {
    const parts: string[] = [];
    if (r.filter.prefix) parts.push(`Prefix: ${r.filter.prefix}`);
    if (r.filter.tags.length) parts.push(`${r.filter.tags.length} tag(s)`);
    if (r.filter.objectSizeGreaterThan !== null) parts.push(`> ${formatBytes(r.filter.objectSizeGreaterThan)}`);
    if (r.filter.objectSizeLessThan !== null) parts.push(`< ${formatBytes(r.filter.objectSizeLessThan)}`);
    return parts.join(" · ") || "Whole bucket";
  }

  function describeLifecycleActions(r: LifecycleRule): string {
    const parts: string[] = [];
    for (const t of r.transitions) {
      parts.push(`Move current → ${storageClassLabel(t.storageClass)} (${t.days}d)`);
    }
    for (const t of r.noncurrentTransitions) {
      parts.push(`Move noncurrent → ${storageClassLabel(t.storageClass)} (${t.noncurrentDays}d)`);
    }
    if (r.expirationDays !== null) parts.push(`Expire current (${r.expirationDays}d)`);
    if (r.noncurrentExpiration) {
      parts.push(
        `Delete noncurrent (${r.noncurrentExpiration.noncurrentDays}d${
          r.noncurrentExpiration.newerNoncurrentVersions
            ? `, keep ${r.noncurrentExpiration.newerNoncurrentVersions}`
            : ""
        })`,
      );
    }
    if (r.expiredObjectDeleteMarker) parts.push("Clean expired delete markers");
    if (r.abortIncompleteMultipartDays !== null) {
      parts.push(`Abort multipart (${r.abortIncompleteMultipartDays}d)`);
    }
    return parts.join("; ") || "No actions";
  }

  return (
    <div className="space-y-5">
      <ErrorAlert message={error} />

      {/* 1. Lifecycle rules */}
      <Panel
        title="Lifecycle rules"
        count={`(${bucket.lifecycleRules.length})`}
        actions={
          <button type="button" className={btnPrimary} onClick={() => setLcEditing({ mode: "create" })}>
            <Plus size={15} aria-hidden /> Create lifecycle rule
          </button>
        }
      >
        <p className="text-xs text-[#414d5c]">
          Define lifecycle rules to transition objects to lower-cost storage classes, expire objects, or clean up
          incomplete multipart uploads.
        </p>

        <div className="mt-3 overflow-x-auto">
          <table className="w-full min-w-[700px] text-sm">
            <thead>
              <tr className="border-b border-[#c6c6cd] text-left">
                <th className="py-2 pr-4 font-bold">Lifecycle rule name</th>
                <th className="py-2 pr-4 font-bold">Status</th>
                <th className="py-2 pr-4 font-bold">Scope</th>
                <th className="py-2 pr-4 font-bold">Actions</th>
                <th className="py-2 text-right font-bold">Manage</th>
              </tr>
            </thead>
            <tbody>
              {bucket.lifecycleRules.map((rule) => (
                <tr key={rule.id} className="border-b border-line last:border-0">
                  <td className="whitespace-nowrap py-2.5 pr-4 font-semibold">{rule.id}</td>
                  <td className="whitespace-nowrap py-2.5 pr-4">
                    <StatusText enabled={rule.enabled} />
                  </td>
                  <td className="py-2.5 pr-4 text-xs">{describeScope(rule)}</td>
                  <td className="py-2.5 pr-4 text-xs text-[#414d5c]">{describeLifecycleActions(rule)}</td>
                  <td className="whitespace-nowrap py-2.5 text-right">
                    <div className="inline-flex items-center gap-2">
                      <button type="button" className={btn} onClick={() => setLcEditing({ mode: "edit", rule })}>
                        Edit
                      </button>
                      <button
                        type="button"
                        className={btn}
                        aria-label={`Delete lifecycle rule ${rule.id}`}
                        onClick={() => setLcDeleting(rule)}
                      >
                        <Trash2 size={14} aria-hidden /> Delete
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>

          {bucket.lifecycleRules.length === 0 && (
            <div className="py-6 text-center text-sm">
              <p className="font-bold">No lifecycle rules</p>
              <p className="mt-1 text-muted">Create a lifecycle rule to automate transitions and expiration.</p>
            </div>
          )}
        </div>
      </Panel>

      {/* 2. Replication rules */}
      <Panel
        title="Replication rules"
        count={`(${bucket.replicationRules.length})`}
        actions={
          <button
            type="button"
            className={btnPrimary}
            disabled={bucket.versioning !== "Enabled"}
            title={bucket.versioning !== "Enabled" ? "Enable Bucket Versioning first" : undefined}
            onClick={() => setRepEditing({ mode: "create" })}
          >
            <Plus size={15} aria-hidden /> Create replication rule
          </button>
        }
      >
        <p className="text-xs text-[#414d5c]">
          Replicate newly uploaded objects to another bucket in the same or a different Region or Rivan account.
        </p>

        {bucket.versioning !== "Enabled" && (
          <div
            role="note"
            className="mt-3 flex items-start gap-2 rounded-lg border-l-4 border-[#d4a017] bg-[#fffce9] px-3.5 py-2.5 text-xs text-[#664900]"
          >
            <Info size={15} className="mt-0.5 shrink-0" aria-hidden />
            <p>
              Bucket Versioning must be <b>Enabled</b> on both source and destination buckets to create replication
              rules.
            </p>
          </div>
        )}

        <div className="mt-3 overflow-x-auto">
          <table className="w-full min-w-[740px] text-sm">
            <thead>
              <tr className="border-b border-[#c6c6cd] text-left">
                <th className="py-2 pr-3 font-bold">Priority</th>
                <th className="py-2 pr-4 font-bold">Replication rule name</th>
                <th className="py-2 pr-4 font-bold">Status</th>
                <th className="py-2 pr-4 font-bold">Destination</th>
                <th className="py-2 pr-4 font-bold">Scope &amp; options</th>
                <th className="py-2 text-right font-bold">Manage</th>
              </tr>
            </thead>
            <tbody>
              {bucket.replicationRules.map((rule) => (
                <tr key={rule.id} className="border-b border-line last:border-0">
                  <td className="whitespace-nowrap py-2.5 pr-3 font-mono text-xs">{rule.priority}</td>
                  <td className="whitespace-nowrap py-2.5 pr-4 font-semibold">{rule.id}</td>
                  <td className="whitespace-nowrap py-2.5 pr-4">
                    <StatusText enabled={rule.enabled} />
                  </td>
                  <td className="py-2.5 pr-4 text-xs">
                    <div className="font-semibold">{rule.destinationBucket}</div>
                    <div className="font-mono text-[11px] text-muted">Account {rule.destinationAccountId}</div>
                  </td>
                  <td className="py-2.5 pr-4 text-xs text-[#414d5c]">
                    {[
                      rule.filter.prefix ? `Prefix: ${rule.filter.prefix}` : "All objects",
                      rule.storageClass ? `Class: ${storageClassLabel(rule.storageClass)}` : "",
                      rule.rtc ? "RTC" : "",
                      rule.replicateDeleteMarkers ? "Delete markers" : "",
                      rule.ownerOverride ? "Owner override" : "",
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                  </td>
                  <td className="whitespace-nowrap py-2.5 text-right">
                    <div className="inline-flex items-center gap-2">
                      <button type="button" className={btn} onClick={() => setRepEditing({ mode: "edit", rule })}>
                        Edit
                      </button>
                      <button
                        type="button"
                        className={btn}
                        aria-label={`Delete replication rule ${rule.id}`}
                        onClick={() => setRepDeleting(rule)}
                      >
                        <Trash2 size={14} aria-hidden /> Delete
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>

          {bucket.replicationRules.length === 0 && (
            <div className="py-6 text-center text-sm">
              <p className="font-bold">No replication rules</p>
              <p className="mt-1 text-muted">Configure Same-Region or Cross-Region Replication for new objects.</p>
            </div>
          )}
        </div>
      </Panel>

      {/* 3. Inventory configurations */}
      <Panel
        title="Inventory configurations"
        count={`(${bucket.inventoryConfigs.length})`}
        actions={
          <button type="button" className={btnPrimary} onClick={() => setInvEditing({ mode: "create" })}>
            <Plus size={15} aria-hidden /> Create inventory configuration
          </button>
        }
      >
        <p className="text-xs text-[#414d5c]">
          Generate scheduled CSV inventory reports (plus <code>manifest.json</code>) listing your objects and metadata.
        </p>

        <div className="mt-3 overflow-x-auto">
          <table className="w-full min-w-[700px] text-sm">
            <thead>
              <tr className="border-b border-[#c6c6cd] text-left">
                <th className="py-2 pr-4 font-bold">Inventory configuration name</th>
                <th className="py-2 pr-4 font-bold">Status</th>
                <th className="py-2 pr-4 font-bold">Destination</th>
                <th className="py-2 pr-4 font-bold">Frequency / Versions</th>
                <th className="py-2 pr-4 font-bold">Last delivered</th>
                <th className="py-2 text-right font-bold">Manage</th>
              </tr>
            </thead>
            <tbody>
              {bucket.inventoryConfigs.map((cfg) => (
                <tr key={cfg.id} className="border-b border-line last:border-0">
                  <td className="whitespace-nowrap py-2.5 pr-4 font-semibold">{cfg.id}</td>
                  <td className="whitespace-nowrap py-2.5 pr-4">
                    <StatusText enabled={cfg.enabled} />
                  </td>
                  <td className="py-2.5 pr-4 font-mono text-xs">
                    s3://{cfg.destinationBucket}/{cfg.destinationPrefix}
                  </td>
                  <td className="whitespace-nowrap py-2.5 pr-4 text-xs">
                    {cfg.frequency} · {cfg.includedVersions} versions · {cfg.format}
                  </td>
                  <td className="whitespace-nowrap py-2.5 pr-4 text-xs text-muted">
                    {cfg.lastDeliveredAt ? when(cfg.lastDeliveredAt) : dash}
                  </td>
                  <td className="whitespace-nowrap py-2.5 text-right">
                    <div className="inline-flex items-center gap-2">
                      <button type="button" className={btn} onClick={() => setInvEditing({ mode: "edit", cfg })}>
                        Edit
                      </button>
                      <button
                        type="button"
                        className={btn}
                        aria-label={`Delete inventory configuration ${cfg.id}`}
                        onClick={() => setInvDeleting(cfg)}
                      >
                        <Trash2 size={14} aria-hidden /> Delete
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>

          {bucket.inventoryConfigs.length === 0 && (
            <div className="py-6 text-center text-sm">
              <p className="font-bold">No inventory configurations</p>
              <p className="mt-1 text-muted">
                Create an inventory configuration to audit object storage classes, encryption, and Object Lock status.
              </p>
            </div>
          )}
        </div>
      </Panel>

      {/* 4. Incomplete multipart uploads */}
      <Panel
        title="Incomplete multipart uploads"
        count={`(${mpus.length})`}
        actions={
          <>
            <button type="button" className={btn} disabled={mpuLoading} onClick={loadMpus}>
              <RotateCw size={14} className={mpuLoading ? "animate-spin" : ""} aria-hidden /> Refresh
            </button>
            {mpus.length > 0 && (
              <button type="button" className={btn} disabled={busy} onClick={() => setMpuAborting("all")}>
                <XCircle size={14} aria-hidden /> Abort all
              </button>
            )}
          </>
        }
      >
        <p className="text-xs text-[#414d5c]">
          In-progress multipart uploads count toward your account storage quota and prevent deleting the bucket until
          completed or aborted. You can also abort them automatically with a lifecycle rule above.
        </p>

        <div className="mt-3">
          <ErrorAlert message={mpuError} />
        </div>

        <div className="mt-2 overflow-x-auto">
          <table className="w-full min-w-[700px] text-sm">
            <thead>
              <tr className="border-b border-[#c6c6cd] text-left">
                <th className="py-2 pr-4 font-bold">Object key</th>
                <th className="py-2 pr-4 font-bold">Upload ID</th>
                <th className="py-2 pr-4 font-bold">Initiated</th>
                <th className="py-2 pr-4 font-bold">Storage class</th>
                <th className="py-2 pr-4 font-bold">Parts / Size</th>
                <th className="py-2 text-right font-bold">Manage</th>
              </tr>
            </thead>
            <tbody>
              {mpus.map((u) => {
                const totalBytes = u.parts.reduce((sum, p) => sum + p.sizeBytes, 0);
                return (
                  <tr key={u.uploadId} className="border-b border-line last:border-0">
                    <td className="break-all py-2.5 pr-4 font-mono text-xs font-semibold">{u.key}</td>
                    <td className="whitespace-nowrap py-2.5 pr-4 font-mono text-xs text-muted">
                      {u.uploadId.slice(0, 12)}…
                    </td>
                    <td className="whitespace-nowrap py-2.5 pr-4 text-xs text-muted">{when(u.initiatedAt)}</td>
                    <td className="whitespace-nowrap py-2.5 pr-4 text-xs">{storageClassLabel(u.storageClass)}</td>
                    <td className="whitespace-nowrap py-2.5 pr-4 text-xs">
                      {u.parts.length} part{u.parts.length === 1 ? "" : "s"} · {formatBytes(totalBytes)}
                    </td>
                    <td className="whitespace-nowrap py-2.5 text-right">
                      <button
                        type="button"
                        className={btn}
                        disabled={busy}
                        onClick={() => setMpuAborting(u)}
                        aria-label={`Abort multipart upload ${u.key}`}
                      >
                        <XCircle size={14} aria-hidden /> Abort
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>

          {mpus.length === 0 && !mpuLoading && (
            <div className="py-6 text-center text-sm">
              <p className="font-bold">No incomplete multipart uploads</p>
              <p className="mt-1 text-muted">All multipart uploads in this bucket have completed or been aborted.</p>
            </div>
          )}
        </div>
      </Panel>

      {/* Modals */}
      {lcEditing && (
        <LifecycleRuleModal
          initial={lcEditing.mode === "edit" ? lcEditing.rule : null}
          existingRules={bucket.lifecycleRules}
          busy={busy}
          onClose={() => setLcEditing(null)}
          onSave={async (rule) => {
            const next =
              lcEditing.mode === "edit"
                ? bucket.lifecycleRules.map((r) => (r.id === lcEditing.rule.id ? rule : r))
                : [...bucket.lifecycleRules, rule];
            const err = await patchBucket({ op: "lifecycle", rules: next }, "Couldn't save lifecycle rules.");
            if (!err) setLcEditing(null);
            return err;
          }}
        />
      )}

      {lcDeleting && (
        <ConfirmDeleteModal
          title={`Delete lifecycle rule: ${lcDeleting.id}`}
          body={`Delete lifecycle rule "${lcDeleting.id}" from ${bucket.name}?`}
          busy={busy}
          onClose={() => setLcDeleting(null)}
          onConfirm={async () => {
            const err = await patchBucket(
              { op: "lifecycle", rules: bucket.lifecycleRules.filter((r) => r.id !== lcDeleting.id) },
              "Couldn't delete lifecycle rule.",
            );
            if (!err) setLcDeleting(null);
          }}
        />
      )}

      {repEditing && (
        <ReplicationRuleModal
          sourceBucket={bucket.name}
          sourceAccountId={bucket.ownerId}
          buckets={buckets}
          initial={repEditing.mode === "edit" ? repEditing.rule : null}
          existingRules={bucket.replicationRules}
          busy={busy}
          onClose={() => setRepEditing(null)}
          onSave={async (rule) => {
            const next =
              repEditing.mode === "edit"
                ? bucket.replicationRules.map((r) => (r.id === repEditing.rule.id ? rule : r))
                : [...bucket.replicationRules, rule];
            const err = await patchBucket({ op: "replication", rules: next }, "Couldn't save replication rule.");
            if (!err) {
              setRepEditing(null);
              setBatchPrompt(true);
            }
            return err;
          }}
        />
      )}

      {repDeleting && (
        <ConfirmDeleteModal
          title={`Delete replication rule: ${repDeleting.id}`}
          body={`Delete replication rule "${repDeleting.id}" from ${bucket.name}?`}
          busy={busy}
          onClose={() => setRepDeleting(null)}
          onConfirm={async () => {
            const err = await patchBucket(
              { op: "replication", rules: bucket.replicationRules.filter((r) => r.id !== repDeleting.id) },
              "Couldn't delete replication rule.",
            );
            if (!err) setRepDeleting(null);
          }}
        />
      )}

      {batchPrompt && (
        <Modal
          title="Replicate existing objects?"
          onClose={() => setBatchPrompt(false)}
          footer={
            <>
              <button type="button" className={btn} onClick={() => setBatchPrompt(false)}>
                No, do not replicate existing objects
              </button>
              <Link
                href={`/console/s3/batch-operations/create?operation=Replicate&bucket=${encodeURIComponent(bucket.name)}`}
                className={btnPrimary}
              >
                Yes, replicate existing objects
              </Link>
            </>
          }
        >
          <p className="text-sm text-[#414d5c]">
            Your replication rule has been saved. Standard S3 replication applies only to <b>newly uploaded objects</b>.
          </p>
          <p className="mt-2 text-sm text-[#414d5c]">
            To replicate existing objects in <b>{bucket.name}</b>, create a one-time <b>S3 Batch Operations</b>{" "}
            replication job.
          </p>
        </Modal>
      )}

      {invEditing && (
        <InventoryConfigModal
          buckets={buckets}
          initial={invEditing.mode === "edit" ? invEditing.cfg : null}
          existingConfigs={bucket.inventoryConfigs}
          busy={busy}
          onClose={() => setInvEditing(null)}
          onSave={async (cfg) => {
            const next =
              invEditing.mode === "edit"
                ? bucket.inventoryConfigs.map((c) => (c.id === invEditing.cfg.id ? cfg : c))
                : [...bucket.inventoryConfigs, cfg];
            const err = await patchBucket({ op: "inventory", configs: next }, "Couldn't save inventory configuration.");
            if (!err) setInvEditing(null);
            return err;
          }}
        />
      )}

      {invDeleting && (
        <ConfirmDeleteModal
          title={`Delete inventory configuration: ${invDeleting.id}`}
          body={`Delete inventory configuration "${invDeleting.id}" from ${bucket.name}?`}
          busy={busy}
          onClose={() => setInvDeleting(null)}
          onConfirm={async () => {
            const err = await patchBucket(
              { op: "inventory", configs: bucket.inventoryConfigs.filter((c) => c.id !== invDeleting.id) },
              "Couldn't delete inventory configuration.",
            );
            if (!err) setInvDeleting(null);
          }}
        />
      )}

      {mpuAborting && (
        <ConfirmDeleteModal
          title={
            mpuAborting === "all"
              ? `Abort all incomplete multipart uploads (${mpus.length})`
              : `Abort multipart upload: ${mpuAborting.key}`
          }
          body={
            mpuAborting === "all"
              ? `Abort all ${mpus.length} incomplete multipart upload${mpus.length === 1 ? "" : "s"} in ${bucket.name} and delete their uploaded parts? This cannot be undone.`
              : `Abort multipart upload ${mpuAborting.uploadId} for "${mpuAborting.key}" and free its uploaded parts?`
          }
          busy={busy}
          onClose={() => setMpuAborting(null)}
          onConfirm={() => abortMpu(mpuAborting)}
        />
      )}
    </div>
  );
}

function StatusText({ enabled }: { enabled: boolean }) {
  return enabled ? (
    <span className="inline-flex items-center gap-1 text-xs font-bold text-[#00802f]">
      <CheckCircle2 size={14} aria-hidden /> Enabled
    </span>
  ) : (
    <span className="inline-flex items-center gap-1 text-xs font-bold text-muted">
      <MinusCircle size={14} aria-hidden /> Disabled
    </span>
  );
}

function ConfirmDeleteModal({
  title,
  body,
  busy,
  onClose,
  onConfirm,
}: {
  title: string;
  body: string;
  busy: boolean;
  onClose: () => void;
  onConfirm: () => void;
}) {
  return (
    <Modal
      title={title}
      onClose={onClose}
      footer={
        <>
          <button type="button" className={btn} onClick={onClose}>
            Cancel
          </button>
          <button type="button" className={btnPrimary} disabled={busy} onClick={onConfirm}>
            {busy ? "Deleting…" : "Delete"}
          </button>
        </>
      }
    >
      <p className="flex items-start gap-2 text-sm text-[#414d5c]">
        <AlertTriangle size={16} className="mt-0.5 shrink-0 text-[#d4a017]" aria-hidden />
        <span>{body}</span>
      </p>
    </Modal>
  );
}
