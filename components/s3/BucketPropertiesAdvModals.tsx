"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { AlertTriangle } from "lucide-react";
import type {
  BucketOp,
  BucketView,
  NotificationConfig,
  ObjectLockConfig,
  ObjectLockMode,
  RoutingRule,
  S3EventType,
  WebsiteConfig,
} from "@/lib/s3-types";
import { ErrorAlert, Modal, send } from "@/components/vpc/ui";
import { btn, btnPrimary, field, fieldError } from "@/components/vpc/styles";

const EVENT_GROUPS: { group: string; events: S3EventType[] }[] = [
  {
    group: "Object creation",
    events: [
      "s3:ObjectCreated:*",
      "s3:ObjectCreated:Put",
      "s3:ObjectCreated:Post",
      "s3:ObjectCreated:Copy",
      "s3:ObjectCreated:CompleteMultipartUpload",
    ],
  },
  {
    group: "Object removal",
    events: ["s3:ObjectRemoved:*", "s3:ObjectRemoved:Delete", "s3:ObjectRemoved:DeleteMarkerCreated"],
  },
  {
    group: "Object restore",
    events: ["s3:ObjectRestore:*", "s3:ObjectRestore:Post", "s3:ObjectRestore:Completed", "s3:ObjectRestore:Delete"],
  },
  {
    group: "Replication, Lifecycle, Tagging & ACL",
    events: [
      "s3:Replication:*",
      "s3:LifecycleExpiration:*",
      "s3:LifecycleTransition",
      "s3:IntelligentTiering",
      "s3:ObjectTagging:*",
      "s3:ObjectAcl:Put",
    ],
  },
];

export function EditNotificationModal({
  bucket,
  initial,
  onClose,
}: {
  bucket: BucketView;
  initial: NotificationConfig | null;
  onClose: () => void;
}) {
  const router = useRouter();
  const [id, setId] = useState(initial?.id ?? "");
  const [prefix, setPrefix] = useState(initial?.prefix ?? "");
  const [suffix, setSuffix] = useState(initial?.suffix ?? "");
  const [events, setEvents] = useState<S3EventType[]>(initial?.events ?? ["s3:ObjectCreated:*"]);
  const [destType, setDestType] = useState<"SNS" | "SQS" | "Lambda">(initial?.destination.type ?? "SNS");
  const [destArn, setDestArn] = useState(
    initial?.destination.arn ?? `arn:rivan:sns:${bucket.region}:${bucket.ownerId}:s3-events`,
  );
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  function toggleEvent(ev: S3EventType) {
    setEvents((prev) => (prev.includes(ev) ? prev.filter((x) => x !== ev) : [...prev, ev]));
  }

  async function save() {
    setError(null);
    const trimmedId = id.trim();
    if (!trimmedId) {
      setError("Enter an event name.");
      return;
    }
    if (bucket.notifications.some((n) => n.id === trimmedId && n.id !== initial?.id)) {
      setError(`An event notification named "${trimmedId}" already exists.`);
      return;
    }
    if (events.length === 0) {
      setError("Select at least one event type.");
      return;
    }
    if (!destArn.trim()) {
      setError("Enter a destination ARN.");
      return;
    }
    const item: NotificationConfig = {
      id: trimmedId,
      events,
      prefix: prefix.trim(),
      suffix: suffix.trim(),
      destination: { type: destType, arn: destArn.trim() },
    };
    const next = initial
      ? bucket.notifications.map((n) => (n.id === initial.id ? item : n))
      : [...bucket.notifications, item];
    setBusy(true);
    const res = await send(`/api/s3/buckets/${encodeURIComponent(bucket.name)}`, "PATCH", {
      op: "notifications",
      notifications: next,
      eventBridge: bucket.eventBridge,
    } satisfies BucketOp);
    setBusy(false);
    if (!res.ok) {
      setError(res.error ?? "Couldn't save event notification.");
      return;
    }
    router.refresh();
    onClose();
  }

  return (
    <Modal
      title={initial ? `Edit event notification: ${initial.id}` : "Create event notification"}
      onClose={onClose}
      wide
      footer={
        <>
          <button type="button" className={btn} onClick={onClose}>
            Cancel
          </button>
          <button type="button" className={btnPrimary} disabled={busy} onClick={save}>
            {busy ? "Saving…" : "Save changes"}
          </button>
        </>
      }
    >
      <ErrorAlert message={error} />
      <div className="space-y-4">
        <label className="block text-sm font-bold">
          Event name
          <input
            className={`${field} mt-1 font-normal`}
            value={id}
            placeholder="on-image-upload"
            onChange={(e) => setId(e.target.value)}
          />
        </label>
        <div className="grid gap-3 sm:grid-cols-2">
          <label className="block text-sm font-bold">
            Prefix <span className="font-normal italic text-muted">- optional</span>
            <input
              className={`${field} mt-1 font-normal`}
              value={prefix}
              placeholder="images/"
              onChange={(e) => setPrefix(e.target.value)}
            />
          </label>
          <label className="block text-sm font-bold">
            Suffix <span className="font-normal italic text-muted">- optional</span>
            <input
              className={`${field} mt-1 font-normal`}
              value={suffix}
              placeholder=".jpg"
              onChange={(e) => setSuffix(e.target.value)}
            />
          </label>
        </div>

        <fieldset className="space-y-3 rounded-xl border border-line bg-[#f9f9fa] p-3.5 text-xs">
          <legend className="px-1 text-sm font-bold">Event types</legend>
          {EVENT_GROUPS.map((g) => (
            <div key={g.group}>
              <div className="font-bold text-[#414d5c]">{g.group}</div>
              <div className="mt-1 grid gap-1.5 sm:grid-cols-2">
                {g.events.map((ev) => (
                  <label key={ev} className="flex cursor-pointer items-center gap-1.5">
                    <input type="checkbox" checked={events.includes(ev)} onChange={() => toggleEvent(ev)} />
                    <span className="font-mono">{ev}</span>
                  </label>
                ))}
              </div>
            </div>
          ))}
        </fieldset>

        <div className="grid gap-3 sm:grid-cols-3">
          <label className="block text-sm font-bold">
            Destination
            <select
              className={`${field} mt-1 font-normal`}
              value={destType}
              onChange={(e) => {
                const nextType = e.target.value as "SNS" | "SQS" | "Lambda";
                setDestType(nextType);
                if (!initial) {
                  const svc = nextType === "Lambda" ? "lambda" : nextType.toLowerCase();
                  setDestArn(`arn:rivan:${svc}:${bucket.region}:${bucket.ownerId}:s3-events`);
                }
              }}
            >
              <option value="SNS">SNS topic</option>
              <option value="SQS">SQS queue</option>
              <option value="Lambda">Lambda function</option>
            </select>
          </label>
          <label className="block text-sm font-bold sm:col-span-2">
            Destination ARN
            <input
              className={`${field} mt-1 font-mono text-xs font-normal`}
              value={destArn}
              onChange={(e) => setDestArn(e.target.value)}
            />
          </label>
        </div>
        <p className="text-xs text-muted">
          Matching events are recorded immediately in this bucket&apos;s Event history with the destination ARN.
        </p>
      </div>
    </Modal>
  );
}

export function EditTransferAccelModal({ bucket, onClose }: { bucket: BucketView; onClose: () => void }) {
  const router = useRouter();
  const hasDots = bucket.name.includes(".");
  const [status, setStatus] = useState<"Enabled" | "Suspended">(
    bucket.transferAcceleration === "Enabled" && !hasDots ? "Enabled" : "Suspended",
  );
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function save() {
    setBusy(true);
    setError(null);
    const res = await send(`/api/s3/buckets/${encodeURIComponent(bucket.name)}`, "PATCH", {
      op: "transfer-acceleration",
      status,
    } satisfies BucketOp);
    setBusy(false);
    if (!res.ok) {
      setError(res.error ?? "Couldn't update Transfer Acceleration.");
      return;
    }
    router.refresh();
    onClose();
  }

  return (
    <Modal
      title="Edit Transfer acceleration"
      onClose={onClose}
      footer={
        <>
          <button type="button" className={btn} onClick={onClose}>
            Cancel
          </button>
          <button type="button" className={btnPrimary} disabled={busy} onClick={save}>
            {busy ? "Saving…" : "Save changes"}
          </button>
        </>
      }
    >
      <ErrorAlert message={error} />
      <p className="text-sm text-[#414d5c]">
        Use an accelerated endpoint for faster long-distance transfers of objects into and out of your bucket.
      </p>
      {hasDots && (
        <div
          role="note"
          className="mt-3 rounded-lg border border-[#d4a017] bg-[#fffce9] p-3 text-xs text-[#664900]"
        >
          Transfer acceleration cannot be enabled on buckets with periods (<code>.</code>) in their names.
        </div>
      )}
      <fieldset className="mt-4 flex gap-6 text-sm">
        <legend className="sr-only">Transfer acceleration status</legend>
        <label className={`flex items-center gap-2 ${hasDots ? "text-muted" : "cursor-pointer"}`}>
          <input
            type="radio"
            name="ta-status"
            disabled={hasDots}
            checked={status === "Enabled"}
            onChange={() => setStatus("Enabled")}
          />
          Enable
        </label>
        <label className="flex cursor-pointer items-center gap-2">
          <input
            type="radio"
            name="ta-status"
            checked={status === "Suspended"}
            onChange={() => setStatus("Suspended")}
          />
          Suspended
        </label>
      </fieldset>
    </Modal>
  );
}

export function EditObjectLockModal({ bucket, onClose }: { bucket: BucketView; onClose: () => void }) {
  const router = useRouter();
  const [enabled, setEnabled] = useState(bucket.objectLock.enabled);
  const [ackEnable, setAckEnable] = useState(false);
  const [useDefault, setUseDefault] = useState(!!bucket.objectLock.defaultRetention);
  const [mode, setMode] = useState<ObjectLockMode>(bucket.objectLock.defaultRetention?.mode ?? "GOVERNANCE");
  const [periodUnit, setPeriodUnit] = useState<"days" | "years">(
    bucket.objectLock.defaultRetention?.years ? "years" : "days",
  );
  const [periodValue, setPeriodValue] = useState(
    String(bucket.objectLock.defaultRetention?.years ?? bucket.objectLock.defaultRetention?.days ?? 30),
  );
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const canEnable = bucket.versioning === "Enabled";
  const enablingNow = !bucket.objectLock.enabled && enabled;

  async function save() {
    setError(null);
    if (enablingNow && !ackEnable) {
      setError("Acknowledge that enabling Object Lock is permanent.");
      return;
    }
    let defaultRetention: ObjectLockConfig["defaultRetention"] = null;
    if (enabled && useDefault) {
      const n = Number(periodValue);
      if (!Number.isInteger(n) || n < 1) {
        setError("Retention period must be a positive whole number.");
        return;
      }
      defaultRetention = {
        mode,
        days: periodUnit === "days" ? n : null,
        years: periodUnit === "years" ? n : null,
      };
    }

    setBusy(true);
    const res = await send(`/api/s3/buckets/${encodeURIComponent(bucket.name)}`, "PATCH", {
      op: "object-lock",
      config: { enabled, defaultRetention },
    } satisfies BucketOp);
    setBusy(false);
    if (!res.ok) {
      setError(res.error ?? "Couldn't update Object Lock configuration.");
      return;
    }
    router.refresh();
    onClose();
  }

  return (
    <Modal
      title="Edit Object Lock"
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
            disabled={busy || (!bucket.objectLock.enabled && !enabled)}
            onClick={save}
          >
            {busy ? "Saving…" : "Save changes"}
          </button>
        </>
      }
    >
      <ErrorAlert message={error} />

      {!bucket.objectLock.enabled ? (
        <div className="space-y-3">
          {!canEnable ? (
            <div className="rounded-lg border border-[#d4a017] bg-[#fffce9] p-3 text-sm text-[#664900]">
              Bucket Versioning must be <b>Enabled</b> before you can turn on Object Lock for an existing bucket.
            </div>
          ) : (
            <>
              <label className="flex cursor-pointer items-center gap-2 text-sm font-bold">
                <input type="checkbox" checked={enabled} onChange={(e) => setEnabled(e.target.checked)} />
                Enable Object Lock on this bucket
              </label>
              {enablingNow && (
                <div className="rounded-lg border border-[#d4a017] bg-[#fffce9] p-3 text-xs text-[#664900]">
                  <p className="flex items-start gap-2 font-bold">
                    <AlertTriangle size={15} className="mt-0.5 shrink-0" aria-hidden />
                    Enabling Object Lock is irreversible
                  </p>
                  <label className="mt-2 flex cursor-pointer items-start gap-2 text-sm font-medium text-[#0f141a]">
                    <input type="checkbox" checked={ackEnable} onChange={(e) => setAckEnable(e.target.checked)} />
                    <span>I acknowledge that Object Lock cannot be disabled once enabled.</span>
                  </label>
                </div>
              )}
            </>
          )}
        </div>
      ) : (
        <p className="text-sm text-[#414d5c]">
          Object Lock is <b>Enabled</b> on this bucket. Configure an optional default retention policy for newly
          uploaded objects.
        </p>
      )}

      {enabled && (
        <div className="mt-4 space-y-4 border-t border-line pt-4">
          <fieldset className="space-y-2 text-sm">
            <legend className="font-bold">Default retention</legend>
            <div className="flex gap-6">
              <label className="flex cursor-pointer items-center gap-2">
                <input type="radio" name="ol-def" checked={!useDefault} onChange={() => setUseDefault(false)} />
                Disable
              </label>
              <label className="flex cursor-pointer items-center gap-2">
                <input type="radio" name="ol-def" checked={useDefault} onChange={() => setUseDefault(true)} />
                Enable
              </label>
            </div>
          </fieldset>

          {useDefault && (
            <div className="space-y-3 rounded-xl border border-line bg-[#f9f9fa] p-3.5 text-sm">
              <fieldset className="space-y-2">
                <legend className="font-bold">Default retention mode</legend>
                <label className="flex cursor-pointer items-start gap-2">
                  <input
                    type="radio"
                    name="ol-mode"
                    className="mt-0.5"
                    checked={mode === "GOVERNANCE"}
                    onChange={() => setMode("GOVERNANCE")}
                  />
                  <span>
                    <b>Governance</b> — Users with <code>s3:BypassGovernanceRetention</code> can shorten or delete
                    locked versions.
                  </span>
                </label>
                <label className="flex cursor-pointer items-start gap-2">
                  <input
                    type="radio"
                    name="ol-mode"
                    className="mt-0.5"
                    checked={mode === "COMPLIANCE"}
                    onChange={() => setMode("COMPLIANCE")}
                  />
                  <span>
                    <b>Compliance</b> — No user, including the account owner, can overwrite or delete a protected
                    version until the retention period expires.
                  </span>
                </label>
              </fieldset>

              <div className="flex flex-wrap items-end gap-3">
                <label className="w-32 font-bold">
                  Retention period
                  <input
                    type="number"
                    min={1}
                    className={`${field} mt-1 font-normal`}
                    value={periodValue}
                    onChange={(e) => setPeriodValue(e.target.value)}
                  />
                </label>
                <label className="w-32 font-bold">
                  Unit
                  <select
                    className={`${field} mt-1 font-normal`}
                    value={periodUnit}
                    onChange={(e) => setPeriodUnit(e.target.value as "days" | "years")}
                  >
                    <option value="days">Days</option>
                    <option value="years">Years</option>
                  </select>
                </label>
              </div>
            </div>
          )}
        </div>
      )}
    </Modal>
  );
}

export function EditRequesterPaysModal({ bucket, onClose }: { bucket: BucketView; onClose: () => void }) {
  const router = useRouter();
  const [enabled, setEnabled] = useState(bucket.requesterPays);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function save() {
    setBusy(true);
    setError(null);
    const res = await send(`/api/s3/buckets/${encodeURIComponent(bucket.name)}`, "PATCH", {
      op: "requester-pays",
      enabled,
    } satisfies BucketOp);
    setBusy(false);
    if (!res.ok) {
      setError(res.error ?? "Couldn't update Requester pays.");
      return;
    }
    router.refresh();
    onClose();
  }

  return (
    <Modal
      title="Edit Requester pays"
      onClose={onClose}
      footer={
        <>
          <button type="button" className={btn} onClick={onClose}>
            Cancel
          </button>
          <button type="button" className={btnPrimary} disabled={busy} onClick={save}>
            {busy ? "Saving…" : "Save changes"}
          </button>
        </>
      }
    >
      <ErrorAlert message={error} />
      <p className="text-sm text-[#414d5c]">
        When Requester pays is enabled, the requester pays for requests and data transfer instead of the bucket owner.
        Anonymous access to this bucket is disabled while Requester pays is turned on.
      </p>
      <fieldset className="mt-4 flex gap-6 text-sm">
        <legend className="sr-only">Requester pays</legend>
        <label className="flex cursor-pointer items-center gap-2">
          <input type="radio" name="rp-on" checked={!enabled} onChange={() => setEnabled(false)} />
          Disable
        </label>
        <label className="flex cursor-pointer items-center gap-2">
          <input type="radio" name="rp-on" checked={enabled} onChange={() => setEnabled(true)} />
          Enable
        </label>
      </fieldset>
    </Modal>
  );
}

const ROUTING_RULES_EXAMPLE = JSON.stringify(
  [
    {
      Condition: { KeyPrefixEquals: "docs/" },
      Redirect: { ReplaceKeyPrefixWith: "documents/", HttpRedirectCode: "301" },
    },
  ],
  null,
  2,
);

function formatRoutingRulesForEditor(rules: RoutingRule[] | undefined): string {
  if (!rules || rules.length === 0) return "";
  return JSON.stringify(
    rules.map((r) => ({
      ...(r.condition
        ? {
            Condition: {
              ...(r.condition.keyPrefixEquals !== undefined ? { KeyPrefixEquals: r.condition.keyPrefixEquals } : {}),
              ...(r.condition.httpErrorCodeReturnedEquals !== undefined
                ? { HttpErrorCodeReturnedEquals: r.condition.httpErrorCodeReturnedEquals }
                : {}),
            },
          }
        : {}),
      Redirect: {
        ...(r.redirect.hostName ? { HostName: r.redirect.hostName } : {}),
        ...(r.redirect.protocol ? { Protocol: r.redirect.protocol } : {}),
        ...(r.redirect.replaceKeyPrefixWith !== undefined
          ? { ReplaceKeyPrefixWith: r.redirect.replaceKeyPrefixWith }
          : {}),
        ...(r.redirect.replaceKeyWith !== undefined ? { ReplaceKeyWith: r.redirect.replaceKeyWith } : {}),
        ...(r.redirect.httpRedirectCode ? { HttpRedirectCode: r.redirect.httpRedirectCode } : {}),
      },
    })),
    null,
    2,
  );
}

export function EditWebsiteModal({ bucket, onClose }: { bucket: BucketView; onClose: () => void }) {
  const router = useRouter();
  const initialHost = bucket.website?.mode === "host" ? bucket.website : null;
  const initialRedirect = bucket.website?.mode === "redirect" ? bucket.website : null;

  const [enabled, setEnabled] = useState(!!bucket.website);
  const [mode, setMode] = useState<"host" | "redirect">(bucket.website?.mode ?? "host");
  const [indexDocument, setIndexDocument] = useState(initialHost?.indexDocument ?? "index.html");
  const [errorDocument, setErrorDocument] = useState(initialHost?.errorDocument ?? "");
  const [routingText, setRoutingText] = useState(() => formatRoutingRulesForEditor(initialHost?.routingRules));
  const [redirectHost, setRedirectHost] = useState(initialRedirect?.hostName ?? "");
  const [redirectProtocol, setRedirectProtocol] = useState<"" | "http" | "https">(initialRedirect?.protocol ?? "");
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function save() {
    setError(null);
    setErrors({});

    let website: WebsiteConfig | null = null;
    if (enabled) {
      if (mode === "host") {
        let routingRules: RoutingRule[] = [];
        if (routingText.trim()) {
          try {
            const parsed = JSON.parse(routingText);
            if (!Array.isArray(parsed)) {
              setError("Redirection rules must be a JSON array.");
              return;
            }
            routingRules = parsed as RoutingRule[];
          } catch {
            setError("Redirection rules must be valid JSON.");
            return;
          }
        }
        website = {
          mode: "host",
          indexDocument: indexDocument.trim(),
          errorDocument: errorDocument.trim() || null,
          routingRules,
        };
      } else {
        if (!redirectHost.trim()) {
          setError("Enter a target host name for redirection.");
          return;
        }
        website = {
          mode: "redirect",
          hostName: redirectHost.trim(),
          protocol: redirectProtocol || null,
        };
      }
    }

    setBusy(true);
    const res = await send(`/api/s3/buckets/${encodeURIComponent(bucket.name)}`, "PATCH", {
      op: "website",
      website,
    } satisfies BucketOp);
    setBusy(false);
    if (!res.ok) {
      setErrors(res.errors ?? {});
      setError(res.errors?.website ?? res.error ?? "Couldn't save static website hosting.");
      return;
    }
    router.refresh();
    onClose();
  }

  return (
    <Modal
      title="Edit static website hosting"
      onClose={onClose}
      wide
      footer={
        <>
          <button type="button" className={btn} onClick={onClose}>
            Cancel
          </button>
          <button type="button" className={btnPrimary} disabled={busy} onClick={save}>
            {busy ? "Saving…" : "Save changes"}
          </button>
        </>
      }
    >
      <ErrorAlert message={error} />
      <fieldset className="space-y-2 text-sm">
        <legend className="font-bold">Static website hosting</legend>
        <div className="flex gap-6">
          <label className="flex cursor-pointer items-center gap-2">
            <input type="radio" name="website-enabled" checked={!enabled} onChange={() => setEnabled(false)} />
            Disable
          </label>
          <label className="flex cursor-pointer items-center gap-2">
            <input type="radio" name="website-enabled" checked={enabled} onChange={() => setEnabled(true)} />
            Enable
          </label>
        </div>
      </fieldset>

      {enabled && (
        <div className="mt-4 space-y-4">
          <fieldset className="space-y-2 rounded-xl border border-line bg-[#f9f9fa] p-3 text-sm">
            <legend className="px-1 font-bold">Hosting type</legend>
            <label className="flex cursor-pointer items-center gap-2">
              <input type="radio" name="website-mode" checked={mode === "host"} onChange={() => setMode("host")} />
              Host a static website
            </label>
            <label className="flex cursor-pointer items-center gap-2">
              <input
                type="radio"
                name="website-mode"
                checked={mode === "redirect"}
                onChange={() => setMode("redirect")}
              />
              Redirect requests for an object
            </label>
          </fieldset>

          {mode === "host" ? (
            <>
              <label className="block text-sm font-bold">
                Index document
                <input
                  className={`${field} mt-1 font-normal ${errors.indexDocument ? fieldError : ""}`}
                  value={indexDocument}
                  placeholder="index.html"
                  onChange={(e) => setIndexDocument(e.target.value)}
                />
                {errors.indexDocument && (
                  <span className="mt-1 block text-xs font-normal text-[#db0000]">{errors.indexDocument}</span>
                )}
              </label>
              <label className="block text-sm font-bold">
                Error document <span className="font-normal italic text-muted">- optional</span>
                <input
                  className={`${field} mt-1 font-normal ${errors.errorDocument ? fieldError : ""}`}
                  value={errorDocument}
                  placeholder="error.html"
                  onChange={(e) => setErrorDocument(e.target.value)}
                />
                {errors.errorDocument && (
                  <span className="mt-1 block text-xs font-normal text-[#db0000]">{errors.errorDocument}</span>
                )}
              </label>
              <div>
                <div className="flex items-center justify-between gap-2">
                  <label htmlFor="s3-routing-rules" className="text-sm font-bold">
                    Redirection rules (JSON) <span className="font-normal italic text-muted">- optional</span>
                  </label>
                  <button
                    type="button"
                    className="text-xs font-bold text-link hover:underline"
                    onClick={() => setRoutingText(ROUTING_RULES_EXAMPLE)}
                  >
                    Insert example
                  </button>
                </div>
                <textarea
                  id="s3-routing-rules"
                  rows={6}
                  spellCheck={false}
                  className={`${field} mt-1 font-mono text-xs`}
                  placeholder="[]"
                  value={routingText}
                  onChange={(e) => setRoutingText(e.target.value)}
                />
              </div>
            </>
          ) : (
            <div className="space-y-4">
              <label className="block text-sm font-bold">
                Host name
                <input
                  className={`${field} mt-1 font-normal`}
                  value={redirectHost}
                  placeholder="example.com"
                  onChange={(e) => setRedirectHost(e.target.value)}
                />
              </label>
              <label className="block text-sm font-bold">
                Protocol <span className="font-normal italic text-muted">- optional</span>
                <select
                  className={`${field} mt-1 font-normal`}
                  value={redirectProtocol}
                  onChange={(e) => setRedirectProtocol(e.target.value as "" | "http" | "https")}
                >
                  <option value="">None (use request protocol)</option>
                  <option value="http">http</option>
                  <option value="https">https</option>
                </select>
              </label>
            </div>
          )}
        </div>
      )}
    </Modal>
  );
}
