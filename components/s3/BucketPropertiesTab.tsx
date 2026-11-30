"use client";

import { useRouter } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import {
  CheckCircle2,
  ExternalLink,
  Info,
  Lock,
  MinusCircle,
  Plus,
  RotateCw,
  Trash2,
} from "lucide-react";
import type {
  BucketOp,
  BucketView,
  IntelligentTieringConfig,
  NotificationConfig,
  S3EventRecord,
} from "@/lib/s3-types";
import { CopyButton, ErrorAlert, KeyValue, Modal, Panel, send, Toggle } from "@/components/vpc/ui";
import { btn, btnPrimary } from "@/components/vpc/styles";
import {
  EditBucketTagsModal,
  EditEncryptionModal,
  EditIntelligentTieringModal,
  EditLoggingModal,
  EditVersioningModal,
} from "./BucketPropertiesModals";
import {
  EditNotificationModal,
  EditObjectLockModal,
  EditRequesterPaysModal,
  EditTransferAccelModal,
  EditWebsiteModal,
} from "./BucketPropertiesAdvModals";
import { dash, encryptionLabel, formatBytes, regionLabel, when } from "./format";
import { useOrigin } from "./S3Ui";

export function BucketPropertiesTab({
  bucket,
  buckets,
}: {
  bucket: BucketView;
  buckets: { name: string; region: string }[];
}) {
  const router = useRouter();
  const [modal, setModal] = useState<
    | "versioning"
    | "tags"
    | "encryption"
    | "logging"
    | "transfer"
    | "object-lock"
    | "requester-pays"
    | "website"
    | null
  >(null);
  const [itModal, setItModal] = useState<{ open: true; initial: IntelligentTieringConfig | null } | null>(null);
  const [notifModal, setNotifModal] = useState<{ open: true; initial: NotificationConfig | null } | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<{ kind: "it" | "notif"; id: string } | null>(null);
  const [deleteBusy, setDeleteBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [ebBusy, setEbBusy] = useState(false);

  // Event history
  const [events, setEvents] = useState<S3EventRecord[]>([]);
  const [eventsLoading, setEventsLoading] = useState(true);
  const [eventsReloadKey, setEventsReloadKey] = useState(0);
  const [eventsError, setEventsError] = useState<string | null>(null);

  const loadEvents = useCallback(() => {
    setEventsLoading(true);
    setEventsReloadKey((k) => k + 1);
  }, []);

  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const res = await fetch(`/api/s3/buckets/${encodeURIComponent(bucket.name)}/events?limit=100`, {
          cache: "no-store",
        });
        const data = (await res.json().catch(() => null)) as S3EventRecord[] | { error?: string } | null;
        if (!active) return;
        if (!res.ok) {
          setEventsError((data && !Array.isArray(data) && data.error) || "Couldn't load event history.");
          return;
        }
        setEventsError(null);
        setEvents(Array.isArray(data) ? data : []);
      } catch {
        if (active) setEventsError("Network error while loading event history.");
      } finally {
        if (active) setEventsLoading(false);
      }
    })();
    return () => {
      active = false;
    };
  }, [bucket.name, eventsReloadKey]);

  async function toggleEventBridge(next: boolean) {
    setEbBusy(true);
    setActionError(null);
    const res = await send(`/api/s3/buckets/${encodeURIComponent(bucket.name)}`, "PATCH", {
      op: "notifications",
      notifications: bucket.notifications,
      eventBridge: next,
    } satisfies BucketOp);
    setEbBusy(false);
    if (!res.ok) {
      setActionError(res.error ?? "Couldn't update Amazon EventBridge setting.");
      return;
    }
    router.refresh();
  }

  async function deleteIntelligentTiering(id: string) {
    setDeleteBusy(true);
    setActionError(null);
    const res = await send(`/api/s3/buckets/${encodeURIComponent(bucket.name)}`, "PATCH", {
      op: "intelligent-tiering",
      configs: bucket.intelligentTiering.filter((c) => c.id !== id),
    } satisfies BucketOp);
    setDeleteBusy(false);
    if (!res.ok) {
      setActionError(res.error ?? "Couldn't delete Intelligent-Tiering configuration.");
      return;
    }
    setConfirmDelete(null);
    router.refresh();
  }

  async function deleteNotification(id: string) {
    setDeleteBusy(true);
    setActionError(null);
    const res = await send(`/api/s3/buckets/${encodeURIComponent(bucket.name)}`, "PATCH", {
      op: "notifications",
      notifications: bucket.notifications.filter((n) => n.id !== id),
      eventBridge: bucket.eventBridge,
    } satisfies BucketOp);
    setDeleteBusy(false);
    if (!res.ok) {
      setActionError(res.error ?? "Couldn't delete event notification.");
      return;
    }
    setConfirmDelete(null);
    router.refresh();
  }

  const origin = useOrigin();
  const fullWebsiteUrl =
    bucket.websiteUrl && origin && bucket.websiteUrl.startsWith("/")
      ? `${origin}${bucket.websiteUrl}`
      : bucket.websiteUrl;

  const accelerateEndpoint = `${bucket.name}.s3-accelerate.rivan.local`;

  return (
    <div className="space-y-4">
      <ErrorAlert message={actionError} />

      {/* 1. Bucket overview */}
      <Panel title="Bucket overview">
        <div className="mt-2 grid gap-x-6 gap-y-4 sm:grid-cols-2 lg:grid-cols-4">
          <KeyValue label="AWS Region">{regionLabel(bucket.region)}</KeyValue>
          <KeyValue label="Amazon Resource Name (ARN)">
            <span className="inline-flex items-start gap-1.5 break-all">
              <CopyButton value={bucket.arn} label="" />
              <span className="font-mono text-xs">{bucket.arn}</span>
            </span>
          </KeyValue>
          <KeyValue label="Creation date">{when(bucket.createdAt)}</KeyValue>
          <KeyValue label="Owner ID">
            <span className="inline-flex items-center gap-1.5 font-mono text-xs">
              <CopyButton value={bucket.ownerId} label="" />
              {bucket.ownerId}
            </span>
          </KeyValue>
          <KeyValue label="Canonical user ID">
            <span className="inline-flex items-start gap-1.5 break-all font-mono text-xs">
              <CopyButton value={bucket.canonicalUserId} label="" />
              <span className="truncate max-w-[200px]" title={bucket.canonicalUserId}>
                {bucket.canonicalUserId}
              </span>
            </span>
          </KeyValue>
        </div>
      </Panel>

      {/* 2. Bucket Versioning */}
      <Panel
        title="Bucket Versioning"
        actions={
          <button type="button" className={btn} onClick={() => setModal("versioning")}>
            Edit
          </button>
        }
      >
        <p className="text-sm text-[#414d5c]">
          Versioning keeps multiple variants of an object in the same bucket.
        </p>
        <div className="mt-3 grid gap-6 sm:grid-cols-2">
          <KeyValue label="Bucket Versioning">
            <span
              className={`font-semibold ${bucket.versioning === "Enabled" ? "text-[#00802f]" : "text-[#0f141a]"}`}
            >
              {bucket.versioning === "Unversioned" ? "Disabled" : bucket.versioning}
            </span>
          </KeyValue>
          <KeyValue label="MFA delete">
            <span className="text-muted">{bucket.mfaDelete}</span>
          </KeyValue>
        </div>
      </Panel>

      {/* 3. Tags */}
      <Panel
        title="Tags"
        count={`(${bucket.tags.length})`}
        actions={
          <button type="button" className={btn} onClick={() => setModal("tags")}>
            Edit
          </button>
        }
      >
        {bucket.tags.length === 0 ? (
          <p className="py-2 text-sm text-muted">No tags associated with this bucket.</p>
        ) : (
          <div className="mt-2 overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-line text-left">
                  <th className="py-2 pr-4 font-bold">Key</th>
                  <th className="py-2 pr-4 font-bold">Value</th>
                </tr>
              </thead>
              <tbody>
                {bucket.tags.map((t, i) => (
                  <tr key={`${t.key}-${i}`} className="border-b border-line last:border-0">
                    <td className="py-2 pr-4 font-medium">{t.key}</td>
                    <td className="py-2 pr-4">{t.value || dash}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Panel>

      {/* 4. Default encryption */}
      <Panel
        title="Default encryption"
        actions={
          <button type="button" className={btn} onClick={() => setModal("encryption")}>
            Edit
          </button>
        }
      >
        <div className="mt-2 grid gap-x-6 gap-y-4 sm:grid-cols-3">
          <KeyValue label="Encryption type">
            <span className="inline-flex items-start gap-1.5">
              <Lock size={15} className="mt-0.5 shrink-0 text-[#00802f]" aria-hidden />
              <span>{encryptionLabel(bucket.encryption)}</span>
            </span>
          </KeyValue>
          <KeyValue label="Encryption key ARN">
            <span className="break-all font-mono text-xs">{bucket.encryption.kmsKeyArn || dash}</span>
          </KeyValue>
          <KeyValue label="Bucket Key">
            {bucket.encryption.type === "SSE-KMS" ? (bucket.encryption.bucketKey ? "Enabled" : "Disabled") : dash}
          </KeyValue>
        </div>
      </Panel>

      {/* 5. Intelligent-Tiering Archive configurations */}
      <Panel
        title="Intelligent-Tiering Archive configurations"
        count={`(${bucket.intelligentTiering.length})`}
        actions={
          <button type="button" className={btn} onClick={() => setItModal({ open: true, initial: null })}>
            <Plus size={14} aria-hidden /> Create configuration
          </button>
        }
      >
        <p className="text-xs text-[#414d5c]">
          Configure automatic archiving to Archive Access (90–730 days) and Deep Archive Access (180–730 days) for
          objects in the S3 Intelligent-Tiering storage class.
        </p>
        {bucket.intelligentTiering.length === 0 ? (
          <p className="mt-3 text-sm text-muted">No Intelligent-Tiering archive configurations.</p>
        ) : (
          <div className="mt-3 overflow-x-auto">
            <table className="w-full min-w-[600px] text-sm">
              <thead>
                <tr className="border-b border-[#c6c6cd] text-left">
                  <th className="py-2 pr-4 font-bold">Configuration name</th>
                  <th className="py-2 pr-4 font-bold">Status</th>
                  <th className="py-2 pr-4 font-bold">Scope</th>
                  <th className="py-2 pr-4 font-bold">Archive tiers</th>
                  <th className="py-2 text-right font-bold">Actions</th>
                </tr>
              </thead>
              <tbody>
                {bucket.intelligentTiering.map((cfg) => (
                  <tr key={cfg.id} className="border-b border-line last:border-0">
                    <td className="py-2 pr-4 font-semibold">{cfg.id}</td>
                    <td className="py-2 pr-4">
                      {cfg.enabled ? (
                        <span className="inline-flex items-center gap-1 text-xs font-bold text-[#00802f]">
                          <CheckCircle2 size={13} aria-hidden /> Enabled
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1 text-xs text-muted">
                          <MinusCircle size={13} aria-hidden /> Disabled
                        </span>
                      )}
                    </td>
                    <td className="py-2 pr-4 text-xs">
                      {cfg.filter.prefix ? `Prefix: ${cfg.filter.prefix}` : "Whole bucket"}
                      {cfg.filter.tags.length > 0 ? ` · ${cfg.filter.tags.length} tag(s)` : ""}
                    </td>
                    <td className="py-2 pr-4 text-xs text-[#414d5c]">
                      {[
                        cfg.archiveAccessDays ? `Archive Access (${cfg.archiveAccessDays}d)` : "",
                        cfg.deepArchiveAccessDays ? `Deep Archive Access (${cfg.deepArchiveAccessDays}d)` : "",
                      ]
                        .filter(Boolean)
                        .join(", ") || dash}
                    </td>
                    <td className="whitespace-nowrap py-2 text-right">
                      <div className="inline-flex gap-2">
                        <button
                          type="button"
                          className={btn}
                          onClick={() => setItModal({ open: true, initial: cfg })}
                        >
                          Edit
                        </button>
                        <button
                          type="button"
                          className={btn}
                          onClick={() => setConfirmDelete({ kind: "it", id: cfg.id })}
                          aria-label={`Delete configuration ${cfg.id}`}
                        >
                          <Trash2 size={14} aria-hidden /> Delete
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Panel>

      {/* 6. Server access logging */}
      <Panel
        title="Server access logging"
        actions={
          <button type="button" className={btn} onClick={() => setModal("logging")}>
            Edit
          </button>
        }
      >
        <p className="text-xs text-[#414d5c]">
          Log requests for access to your bucket in AWS access log format to a target bucket in the same Region.
        </p>
        {bucket.logging ? (
          <div className="mt-3 grid gap-4 sm:grid-cols-3">
            <KeyValue label="Server access logging">
              <span className="font-semibold text-[#00802f]">Enabled</span>
            </KeyValue>
            <KeyValue label="Destination bucket">{bucket.logging.targetBucket}</KeyValue>
            <KeyValue label="Target prefix">
              <span className="font-mono text-xs">{bucket.logging.targetPrefix || dash}</span>
            </KeyValue>
          </div>
        ) : (
          <p className="mt-2 text-sm text-muted">Disabled</p>
        )}
      </Panel>

      {/* 7. Event notifications + EventBridge + Event history */}
      <Panel
        title="Event notifications"
        count={`(${bucket.notifications.length})`}
        actions={
          <button type="button" className={btn} onClick={() => setNotifModal({ open: true, initial: null })}>
            <Plus size={14} aria-hidden /> Create event notification
          </button>
        }
      >
        <p className="text-xs text-[#414d5c]">
          Receive notifications when certain events happen in your S3 bucket. Matching events are logged to the Event
          history below.
        </p>

        {bucket.notifications.length === 0 ? (
          <p className="mt-3 text-sm text-muted">No event notifications configured.</p>
        ) : (
          <div className="mt-3 overflow-x-auto">
            <table className="w-full min-w-[640px] text-sm">
              <thead>
                <tr className="border-b border-[#c6c6cd] text-left">
                  <th className="py-2 pr-4 font-bold">Event name</th>
                  <th className="py-2 pr-4 font-bold">Event types</th>
                  <th className="py-2 pr-4 font-bold">Filter</th>
                  <th className="py-2 pr-4 font-bold">Destination</th>
                  <th className="py-2 text-right font-bold">Actions</th>
                </tr>
              </thead>
              <tbody>
                {bucket.notifications.map((n) => (
                  <tr key={n.id} className="border-b border-line last:border-0">
                    <td className="py-2 pr-4 font-semibold">{n.id}</td>
                    <td className="py-2 pr-4 font-mono text-xs text-[#414d5c]">{n.events.join(", ")}</td>
                    <td className="py-2 pr-4 text-xs">
                      {[n.prefix ? `Prefix: ${n.prefix}` : "", n.suffix ? `Suffix: ${n.suffix}` : ""]
                        .filter(Boolean)
                        .join(", ") || "All objects"}
                    </td>
                    <td className="py-2 pr-4 text-xs">
                      <span className="font-bold">{n.destination.type}</span>
                      <div className="break-all font-mono text-[11px] text-muted">{n.destination.arn}</div>
                    </td>
                    <td className="whitespace-nowrap py-2 text-right">
                      <div className="inline-flex gap-2">
                        <button
                          type="button"
                          className={btn}
                          onClick={() => setNotifModal({ open: true, initial: n })}
                        >
                          Edit
                        </button>
                        <button
                          type="button"
                          className={btn}
                          onClick={() => setConfirmDelete({ kind: "notif", id: n.id })}
                          aria-label={`Delete notification ${n.id}`}
                        >
                          <Trash2 size={14} aria-hidden /> Delete
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        <div className="mt-4 flex flex-wrap items-center justify-between gap-3 border-t border-line pt-4">
          <div>
            <h3 className="text-sm font-bold">Amazon EventBridge</h3>
            <p className="text-xs text-[#414d5c]">
              Send notifications to Amazon EventBridge for all events in this bucket.
            </p>
          </div>
          <div className={ebBusy ? "pointer-events-none opacity-60" : ""}>
            <Toggle
              checked={bucket.eventBridge}
              onChange={toggleEventBridge}
              label={bucket.eventBridge ? "On" : "Off"}
            />
          </div>
        </div>

        {/* Event history */}
        <div className="mt-4 border-t border-line pt-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-bold">Event history ({events.length})</h3>
              <p className="text-xs text-[#414d5c]">Recent events matched by notifications or EventBridge.</p>
            </div>
            <button type="button" className={btn} disabled={eventsLoading} onClick={loadEvents}>
              <RotateCw size={14} className={eventsLoading ? "animate-spin" : ""} aria-hidden /> Refresh
            </button>
          </div>
          {eventsError && (
            <div className="mt-2">
              <ErrorAlert message={eventsError} />
            </div>
          )}
          {events.length === 0 && !eventsLoading ? (
            <p className="mt-2 text-xs text-muted">
              No events recorded yet. Enable EventBridge or create an event notification, then upload or modify objects.
            </p>
          ) : (
            <div className="mt-2 max-h-64 overflow-auto rounded-lg border border-line">
              <table className="w-full min-w-[680px] text-xs">
                <thead>
                  <tr className="border-b border-line bg-[#f9f9fa] text-left">
                    <th className="px-3 py-1.5 font-bold">Time</th>
                    <th className="px-3 py-1.5 font-bold">Event</th>
                    <th className="px-3 py-1.5 font-bold">Object key</th>
                    <th className="px-3 py-1.5 font-bold">Size</th>
                    <th className="px-3 py-1.5 font-bold">Requester</th>
                    <th className="px-3 py-1.5 font-bold">Destinations</th>
                  </tr>
                </thead>
                <tbody>
                  {events.map((ev) => (
                    <tr key={ev.id} className="border-b border-line last:border-0">
                      <td className="whitespace-nowrap px-3 py-1.5 text-muted">{when(ev.time)}</td>
                      <td className="whitespace-nowrap px-3 py-1.5 font-mono font-semibold">{ev.eventName}</td>
                      <td className="break-all px-3 py-1.5 font-mono">{ev.key}</td>
                      <td className="whitespace-nowrap px-3 py-1.5">
                        {ev.size !== null ? formatBytes(ev.size) : dash}
                      </td>
                      <td className="whitespace-nowrap px-3 py-1.5 font-mono text-muted">{ev.requester}</td>
                      <td className="break-all px-3 py-1.5 font-mono text-muted">
                        {ev.destinations.join(", ") || dash}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </Panel>

      {/* 8. Transfer acceleration */}
      <Panel
        title="Transfer acceleration"
        actions={
          <button type="button" className={btn} onClick={() => setModal("transfer")}>
            Edit
          </button>
        }
      >
        <div className="mt-2 grid gap-4 sm:grid-cols-2">
          <KeyValue label="Transfer acceleration">
            <span
              className={`font-semibold ${
                bucket.transferAcceleration === "Enabled" ? "text-[#00802f]" : "text-muted"
              }`}
            >
              {bucket.transferAcceleration ?? "Disabled"}
            </span>
          </KeyValue>
          {bucket.transferAcceleration === "Enabled" && (
            <KeyValue label="Accelerated endpoint">
              <span className="inline-flex items-center gap-1.5 font-mono text-xs">
                <CopyButton value={accelerateEndpoint} label="" />
                {accelerateEndpoint}
              </span>
            </KeyValue>
          )}
        </div>
      </Panel>

      {/* 9. Object Lock */}
      <Panel
        title="Object Lock"
        actions={
          <button type="button" className={btn} onClick={() => setModal("object-lock")}>
            Edit
          </button>
        }
      >
        <p className="text-xs text-[#414d5c]">
          Store objects using a write-once-read-many (WORM) model to prevent deletion or overwriting.
        </p>
        <div className="mt-3 grid gap-4 sm:grid-cols-3">
          <KeyValue label="Object Lock">
            <span className={`font-semibold ${bucket.objectLock.enabled ? "text-[#00802f]" : "text-muted"}`}>
              {bucket.objectLock.enabled ? "Enabled" : "Disabled"}
            </span>
          </KeyValue>
          <KeyValue label="Default retention">
            {bucket.objectLock.defaultRetention ? "Enabled" : "Disabled"}
          </KeyValue>
          <KeyValue label="Default retention mode / period">
            {bucket.objectLock.defaultRetention
              ? `${bucket.objectLock.defaultRetention.mode} · ${
                  bucket.objectLock.defaultRetention.years
                    ? `${bucket.objectLock.defaultRetention.years} year(s)`
                    : `${bucket.objectLock.defaultRetention.days} day(s)`
                }`
              : dash}
          </KeyValue>
        </div>
      </Panel>

      {/* 10. Requester pays */}
      <Panel
        title="Requester pays"
        actions={
          <button type="button" className={btn} onClick={() => setModal("requester-pays")}>
            Edit
          </button>
        }
      >
        <KeyValue label="Requester pays">
          <span className={`font-semibold ${bucket.requesterPays ? "text-[#00802f]" : "text-muted"}`}>
            {bucket.requesterPays ? "Enabled" : "Disabled"}
          </span>
        </KeyValue>
      </Panel>

      {/* 11. Static website hosting */}
      <Panel
        title="Static website hosting"
        actions={
          <button type="button" className={btn} onClick={() => setModal("website")}>
            Edit
          </button>
        }
      >
        {bucket.website ? (
          <div className="mt-2 space-y-4">
            {bucket.website.mode === "host" ? (
              <div className="grid gap-x-6 gap-y-4 sm:grid-cols-4">
                <KeyValue label="Static website hosting">
                  <span className="font-semibold text-[#00802f]">Enabled</span>
                </KeyValue>
                <KeyValue label="Hosting type">Bucket hosting</KeyValue>
                <KeyValue label="Index document">{bucket.website.indexDocument}</KeyValue>
                <KeyValue label="Error document">{bucket.website.errorDocument || dash}</KeyValue>
              </div>
            ) : (
              <div className="grid gap-x-6 gap-y-4 sm:grid-cols-3">
                <KeyValue label="Static website hosting">
                  <span className="font-semibold text-[#00802f]">Enabled</span>
                </KeyValue>
                <KeyValue label="Hosting type">Redirect requests for an object</KeyValue>
                <KeyValue label="Target host">
                  {bucket.website.protocol ? `${bucket.website.protocol}://` : ""}
                  {bucket.website.hostName}
                </KeyValue>
              </div>
            )}
            {bucket.website.mode === "host" && bucket.website.routingRules.length > 0 && (
              <KeyValue label="Redirection rules">
                <p>
                  {bucket.website.routingRules.length} rule{bucket.website.routingRules.length === 1 ? "" : "s"}{" "}
                  configured
                </p>
                <pre className="mt-1.5 max-h-48 overflow-auto rounded-lg border border-line bg-[#f9f9fa] p-2.5 font-mono text-xs text-[#0f141a]">
                  {JSON.stringify(bucket.website.routingRules, null, 2)}
                </pre>
              </KeyValue>
            )}
            {bucket.websiteUrl && (
              <KeyValue label="Bucket website endpoint">
                <div className="mt-1 flex flex-wrap items-center gap-2">
                  <a
                    href={bucket.websiteUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1 break-all font-mono text-xs text-link underline"
                  >
                    {fullWebsiteUrl} <ExternalLink size={12} aria-hidden />
                  </a>
                  <CopyButton value={fullWebsiteUrl ?? bucket.websiteUrl} label="Copy" />
                </div>
              </KeyValue>
            )}
            <div
              role="note"
              className="flex items-start gap-2.5 rounded-lg border-l-4 border-link bg-[#f0f7ff] px-3.5 py-2.5 text-xs text-[#0f141a]"
            >
              <Info size={15} className="mt-0.5 shrink-0 text-link" aria-hidden />
              <p>
                For visitors to load your static website without signing in, objects must be publicly readable through
                the bucket policy or ACLs (and Block Public Access settings must permit public access).
              </p>
            </div>
          </div>
        ) : (
          <p className="mt-1 text-sm text-muted">Disabled</p>
        )}
      </Panel>

      {/* Modals */}
      {modal === "versioning" && <EditVersioningModal bucket={bucket} onClose={() => setModal(null)} />}
      {modal === "tags" && <EditBucketTagsModal bucket={bucket} onClose={() => setModal(null)} />}
      {modal === "encryption" && <EditEncryptionModal bucket={bucket} onClose={() => setModal(null)} />}
      {modal === "logging" && <EditLoggingModal bucket={bucket} buckets={buckets} onClose={() => setModal(null)} />}
      {modal === "transfer" && <EditTransferAccelModal bucket={bucket} onClose={() => setModal(null)} />}
      {modal === "object-lock" && <EditObjectLockModal bucket={bucket} onClose={() => setModal(null)} />}
      {modal === "requester-pays" && <EditRequesterPaysModal bucket={bucket} onClose={() => setModal(null)} />}
      {modal === "website" && <EditWebsiteModal bucket={bucket} onClose={() => setModal(null)} />}
      {itModal && (
        <EditIntelligentTieringModal
          bucket={bucket}
          initial={itModal.initial}
          onClose={() => setItModal(null)}
        />
      )}
      {notifModal && (
        <EditNotificationModal
          bucket={bucket}
          initial={notifModal.initial}
          onClose={() => setNotifModal(null)}
        />
      )}
      {confirmDelete && (
        <Modal
          title={
            confirmDelete.kind === "it"
              ? `Delete Intelligent-Tiering configuration: ${confirmDelete.id}`
              : `Delete event notification: ${confirmDelete.id}`
          }
          onClose={() => setConfirmDelete(null)}
          footer={
            <>
              <button type="button" className={btn} onClick={() => setConfirmDelete(null)}>
                Cancel
              </button>
              <button
                type="button"
                className={btnPrimary}
                disabled={deleteBusy}
                onClick={() =>
                  confirmDelete.kind === "it"
                    ? deleteIntelligentTiering(confirmDelete.id)
                    : deleteNotification(confirmDelete.id)
                }
              >
                {deleteBusy ? "Deleting…" : "Delete"}
              </button>
            </>
          }
        >
          <p className="text-sm text-[#414d5c]">
            Delete {confirmDelete.kind === "it" ? "Intelligent-Tiering configuration" : "event notification"}{" "}
            <b>{confirmDelete.id}</b> from <b>{bucket.name}</b>?
          </p>
        </Modal>
      )}
    </div>
  );
}
