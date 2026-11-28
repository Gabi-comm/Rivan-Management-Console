"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  ExternalLink,
  Info,
  Lock,
  MinusCircle,
  Plus,
  Shield,
  Trash2,
} from "lucide-react";
import type {
  BlockPublicAccess,
  BucketOp,
  BucketView,
  LifecycleRule,
  S3MetricPoint,
  WebsiteConfig,
} from "@/lib/s3-types";
import type { Tag } from "@/lib/vpc-plan";
import { LineChart } from "@/components/charts/LineChart";
import { CopyButton, ErrorAlert, KeyValue, Modal, Panel, send } from "@/components/vpc/ui";
import { btn, btnPrimary, field, fieldError } from "@/components/vpc/styles";
import { AccessBadge, anyPublicAllowed, BlockPublicAccessEditor, BPA_FIELDS, S3TagEditor } from "./S3Ui";
import { dash, formatBytes, regionLabel, scaleByteSeries, when } from "./format";

export type GatewayEndpointInfo = {
  id: string;
  vpcId: string;
  vpcName: string;
  routeTableIds: string[];
};

/* ==================== Properties Tab ==================== */

export function BucketPropertiesTab({ bucket }: { bucket: BucketView }) {
  const [modal, setModal] = useState<"versioning" | "tags" | "website" | null>(null);

  const fullWebsiteUrl =
    bucket.websiteUrl && typeof window !== "undefined" && bucket.websiteUrl.startsWith("/")
      ? `${window.location.origin}${bucket.websiteUrl}`
      : bucket.websiteUrl;

  return (
    <div className="space-y-4">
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
        </div>
      </Panel>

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
        <div className="mt-3">
          <KeyValue label="Bucket Versioning">
            <span
              className={`font-semibold ${
                bucket.versioning === "Enabled" ? "text-[#00802f]" : "text-[#0f141a]"
              }`}
            >
              {bucket.versioning === "Unversioned" ? "Disabled" : bucket.versioning}
            </span>
          </KeyValue>
        </div>
      </Panel>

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
          <p className="py-3 text-sm text-muted">No tags associated with this bucket.</p>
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

      <Panel title="Default encryption">
        <div className="mt-2 flex items-start gap-3 text-sm">
          <Lock size={17} className="mt-0.5 shrink-0 text-[#00802f]" aria-hidden />
          <div>
            <p className="font-bold">Server-side encryption with Amazon S3 managed keys (SSE-S3)</p>
            <p className="mt-0.5 text-xs text-[#414d5c]">
              Encryption type: {bucket.encryption}. All new objects uploaded to this bucket are encrypted at rest.
            </p>
          </div>
        </div>
      </Panel>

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
            <div className="grid gap-x-6 gap-y-4 sm:grid-cols-3">
              <KeyValue label="Static website hosting">
                <span className="font-semibold text-[#00802f]">Enabled</span>
              </KeyValue>
              <KeyValue label="Index document">{bucket.website.indexDocument}</KeyValue>
              <KeyValue label="Error document">{bucket.website.errorDocument || dash}</KeyValue>
            </div>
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
                For visitors to load your static website without signing in, objects must be publicly readable
                through the bucket policy (and Block Public Access settings must allow public bucket policies).
              </p>
            </div>
          </div>
        ) : (
          <p className="mt-1 text-sm text-muted">Disabled</p>
        )}
      </Panel>

      {modal === "versioning" && (
        <EditVersioningModal bucket={bucket} onClose={() => setModal(null)} />
      )}
      {modal === "tags" && (
        <EditBucketTagsModal bucket={bucket} onClose={() => setModal(null)} />
      )}
      {modal === "website" && (
        <EditWebsiteModal bucket={bucket} onClose={() => setModal(null)} />
      )}
    </div>
  );
}

function EditVersioningModal({ bucket, onClose }: { bucket: BucketView; onClose: () => void }) {
  const router = useRouter();
  const isUnversioned = bucket.versioning === "Unversioned";
  const [status, setStatus] = useState<"Enabled" | "Suspended">(
    bucket.versioning === "Suspended" ? "Suspended" : "Enabled",
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function save() {
    setBusy(true);
    setError(null);
    const body: BucketOp = { op: "versioning", status };
    const res = await send(`/api/s3/buckets/${encodeURIComponent(bucket.name)}`, "PATCH", body);
    setBusy(false);
    if (!res.ok) {
      setError(res.errors?.status ?? res.error ?? "Couldn't update versioning.");
      return;
    }
    router.refresh();
    onClose();
  }

  return (
    <Modal
      title="Edit Bucket Versioning"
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
        Once versioning is enabled for a bucket, it can be suspended but cannot return to an unversioned state.
      </p>
      <fieldset className="mt-4 space-y-2.5 text-sm">
        <legend className="font-bold">Bucket Versioning</legend>
        <label className="flex cursor-pointer items-center gap-2">
          <input
            type="radio"
            name="b-versioning"
            checked={status === "Enabled"}
            onChange={() => setStatus("Enabled")}
          />
          Enable
        </label>
        <label className={`flex items-center gap-2 ${isUnversioned ? "text-muted" : "cursor-pointer"}`}>
          <input
            type="radio"
            name="b-versioning"
            disabled={isUnversioned}
            checked={status === "Suspended"}
            onChange={() => setStatus("Suspended")}
          />
          Suspend {isUnversioned && <span className="text-xs">(enable versioning first)</span>}
        </label>
      </fieldset>
    </Modal>
  );
}

function EditBucketTagsModal({ bucket, onClose }: { bucket: BucketView; onClose: () => void }) {
  const router = useRouter();
  const [tags, setTags] = useState<Tag[]>(bucket.tags.map((t) => ({ ...t })));
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function save() {
    setBusy(true);
    setError(null);
    setErrors({});
    const body: BucketOp = {
      op: "tags",
      tags: tags.filter((t) => t.key.trim() !== "" || t.value.trim() !== ""),
    };
    const res = await send(`/api/s3/buckets/${encodeURIComponent(bucket.name)}`, "PATCH", body);
    setBusy(false);
    if (!res.ok) {
      setErrors(res.errors ?? {});
      setError(res.error ?? "Couldn't save tags.");
      return;
    }
    router.refresh();
    onClose();
  }

  return (
    <Modal
      title="Edit bucket tags"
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
      <S3TagEditor tags={tags} onChange={setTags} errors={errors} />
    </Modal>
  );
}

function EditWebsiteModal({ bucket, onClose }: { bucket: BucketView; onClose: () => void }) {
  const router = useRouter();
  const [enabled, setEnabled] = useState(!!bucket.website);
  const [indexDocument, setIndexDocument] = useState(bucket.website?.indexDocument ?? "index.html");
  const [errorDocument, setErrorDocument] = useState(bucket.website?.errorDocument ?? "");
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function save() {
    setBusy(true);
    setError(null);
    setErrors({});
    const website: WebsiteConfig | null = enabled
      ? {
          indexDocument: indexDocument.trim(),
          errorDocument: errorDocument.trim() || null,
        }
      : null;
    const body: BucketOp = { op: "website", website };
    const res = await send(`/api/s3/buckets/${encodeURIComponent(bucket.name)}`, "PATCH", body);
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
            <input
              type="radio"
              name="website-enabled"
              checked={!enabled}
              onChange={() => setEnabled(false)}
            />
            Disable
          </label>
          <label className="flex cursor-pointer items-center gap-2">
            <input
              type="radio"
              name="website-enabled"
              checked={enabled}
              onChange={() => setEnabled(true)}
            />
            Enable
          </label>
        </div>
      </fieldset>

      {enabled && (
        <div className="mt-4 space-y-4">
          <label className="block text-sm font-bold">
            Index document
            <input
              className={`${field} mt-1 font-normal ${errors.indexDocument ? fieldError : ""}`}
              value={indexDocument}
              placeholder="index.html"
              onChange={(e) => setIndexDocument(e.target.value)}
            />
            {errors.indexDocument && (
              <span className="mt-1 block text-xs font-normal text-[#db0000]">
                {errors.indexDocument}
              </span>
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
              <span className="mt-1 block text-xs font-normal text-[#db0000]">
                {errors.errorDocument}
              </span>
            )}
          </label>
        </div>
      )}
    </Modal>
  );
}

/* ==================== Permissions Tab ==================== */

function formatPolicyJson(raw: string | null): string {
  if (!raw) return "";
  try {
    return JSON.stringify(JSON.parse(raw), null, 2);
  } catch {
    return raw;
  }
}

export function BucketPermissionsTab({
  bucket,
  endpoints,
}: {
  bucket: BucketView;
  endpoints: GatewayEndpointInfo[];
}) {
  const router = useRouter();
  const [bpaModal, setBpaModal] = useState(false);
  const [policyText, setPolicyText] = useState(() => formatPolicyJson(bucket.policy));
  const [policyError, setPolicyError] = useState<string | null>(null);
  const [policySaved, setPolicySaved] = useState(false);
  const [policyBusy, setPolicyBusy] = useState(false);
  const [confirmDeletePolicy, setConfirmDeletePolicy] = useState(false);

  const publicReadExample = JSON.stringify(
    {
      Version: "2012-10-17",
      Statement: [
        {
          Sid: "PublicReadGetObject",
          Effect: "Allow",
          Principal: "*",
          Action: "s3:GetObject",
          Resource: `arn:rivan:s3:::${bucket.name}/*`,
        },
      ],
    },
    null,
    2,
  );

  const denyByIpExample = JSON.stringify(
    {
      Version: "2012-10-17",
      Statement: [
        {
          Sid: "DenyOutsideLabNetwork",
          Effect: "Deny",
          Principal: "*",
          Action: "s3:*",
          Resource: [`arn:rivan:s3:::${bucket.name}`, `arn:rivan:s3:::${bucket.name}/*`],
          Condition: {
            NotIpAddress: {
              "aws:SourceIp": ["10.0.0.0/8", "192.168.0.0/16"],
            },
          },
        },
      ],
    },
    null,
    2,
  );

  async function savePolicy() {
    setPolicyBusy(true);
    setPolicyError(null);
    setPolicySaved(false);
    const trimmed = policyText.trim();
    const body: BucketOp = { op: "policy", policy: trimmed ? trimmed : null };
    const res = await send(`/api/s3/buckets/${encodeURIComponent(bucket.name)}`, "PATCH", body);
    setPolicyBusy(false);
    if (!res.ok) {
      setPolicyError(res.errors?.policy ?? res.error ?? "Couldn't save bucket policy.");
      return;
    }
    setPolicyText(formatPolicyJson(trimmed || null));
    setPolicySaved(true);
    router.refresh();
  }

  async function deletePolicy() {
    setPolicyBusy(true);
    setPolicyError(null);
    setPolicySaved(false);
    const body: BucketOp = { op: "policy", policy: null };
    const res = await send(`/api/s3/buckets/${encodeURIComponent(bucket.name)}`, "PATCH", body);
    setPolicyBusy(false);
    if (!res.ok) {
      setPolicyError(res.error ?? "Couldn't delete bucket policy.");
      return;
    }
    setPolicyText("");
    setConfirmDeletePolicy(false);
    router.refresh();
  }

  return (
    <div className="space-y-4">
      <Panel title="Permissions overview">
        <div className="mt-2 flex flex-wrap items-center gap-3">
          <KeyValue label="Access">
            <div className="mt-1">
              <AccessBadge access={bucket.access} />
            </div>
          </KeyValue>
        </div>
      </Panel>

      <Panel
        title="Block public access (bucket settings)"
        actions={
          <button type="button" className={btn} onClick={() => setBpaModal(true)}>
            Edit
          </button>
        }
      >
        <div className="mt-2 space-y-2.5 text-sm">
          {BPA_FIELDS.map((item) => {
            const on = bucket.blockPublicAccess[item.key];
            return (
              <div
                key={item.key}
                className="flex flex-wrap items-start justify-between gap-2 border-b border-line pb-2.5 last:border-0 last:pb-0"
              >
                <div className="min-w-0 flex-1">
                  <p className="font-medium text-[#0f141a]">{item.label}</p>
                  <p className="text-xs text-muted">{item.description}</p>
                </div>
                <span
                  className={`inline-flex shrink-0 items-center gap-1 text-xs font-bold ${
                    on ? "text-[#00802f]" : "text-[#8a4b00]"
                  }`}
                >
                  {on ? (
                    <>
                      <CheckCircle2 size={14} aria-hidden /> On
                    </>
                  ) : (
                    <>
                      <MinusCircle size={14} aria-hidden /> Off
                    </>
                  )}
                </span>
              </div>
            );
          })}
        </div>
      </Panel>

      <Panel
        title="Bucket policy"
        actions={
          <>
            <button
              type="button"
              className={btn}
              onClick={() => {
                setPolicyText(publicReadExample);
                setPolicyError(null);
                setPolicySaved(false);
              }}
            >
              Example: Public read
            </button>
            <button
              type="button"
              className={btn}
              onClick={() => {
                setPolicyText(denyByIpExample);
                setPolicyError(null);
                setPolicySaved(false);
              }}
            >
              Example: Deny by IP
            </button>
            <button
              type="button"
              className={btn}
              disabled={!bucket.policy && !policyText.trim()}
              onClick={() => setConfirmDeletePolicy(true)}
            >
              Delete
            </button>
          </>
        }
      >
        <p className="text-xs text-[#414d5c]">
          The bucket policy, written in JSON, provides access to the objects stored in this bucket. Bucket ARN:{" "}
          <code className="font-mono">{bucket.arn}</code>
        </p>

        <div className="mt-3">
          <ErrorAlert message={policyError} />
          {policySaved && (
            <div
              role="status"
              className="mb-3 rounded-lg border border-[#00802f] bg-[#f2fcf3] px-3 py-2 text-sm text-[#00592b]"
            >
              Bucket policy saved.
            </div>
          )}
          <label htmlFor="s3-bucket-policy" className="sr-only">
            Bucket policy JSON
          </label>
          <textarea
            id="s3-bucket-policy"
            rows={12}
            spellCheck={false}
            className={`${field} font-mono text-xs leading-relaxed ${policyError ? fieldError : ""}`}
            placeholder={`{\n  "Version": "2012-10-17",\n  "Statement": []\n}`}
            value={policyText}
            onChange={(e) => {
              setPolicyText(e.target.value);
              setPolicySaved(false);
            }}
          />
        </div>
        <div className="mt-3 flex flex-wrap justify-end gap-2">
          <button
            type="button"
            className={btn}
            disabled={policyBusy}
            onClick={() => {
              setPolicyText(formatPolicyJson(bucket.policy));
              setPolicyError(null);
              setPolicySaved(false);
            }}
          >
            Reset
          </button>
          <button type="button" className={btnPrimary} disabled={policyBusy} onClick={savePolicy}>
            {policyBusy ? "Saving…" : "Save changes"}
          </button>
        </div>
      </Panel>

      <Panel title="Object Ownership">
        <div className="mt-2 flex items-start gap-3 text-sm">
          <Shield size={18} className="mt-0.5 shrink-0 text-link" aria-hidden />
          <div>
            <p className="font-bold">Bucket owner enforced ({bucket.objectOwnership})</p>
            <p className="mt-0.5 text-xs text-[#414d5c]">
              ACLs are disabled. All objects in this bucket are owned by this account, and access is controlled
              exclusively through policies.
            </p>
          </div>
        </div>
      </Panel>

      <Panel
        title="VPC gateway endpoints for S3"
        count={`(${endpoints.length})`}
        actions={
          <Link href="/console/vpc/endpoints" className={btn}>
            Manage VPC endpoints
          </Link>
        }
      >
        <p className="text-xs text-[#414d5c]">
          S3 Gateway VPC endpoints in <b>{bucket.region}</b> allow private traffic from your VPC route tables to
          reach Amazon S3 without traversing the internet.
        </p>
        {endpoints.length === 0 ? (
          <p className="mt-3 text-sm text-muted">
            No S3 gateway endpoints found in {bucket.region}.{" "}
            <Link href="/console/vpc/endpoints?create=1" className="text-link underline">
              Create one in the VPC console
            </Link>
            .
          </p>
        ) : (
          <div className="mt-3 overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-line text-left">
                  <th className="py-2 pr-4 font-bold">Endpoint ID</th>
                  <th className="py-2 pr-4 font-bold">VPC</th>
                  <th className="py-2 pr-4 font-bold">Route tables</th>
                </tr>
              </thead>
              <tbody>
                {endpoints.map((ep) => (
                  <tr key={ep.id} className="border-b border-line last:border-0">
                    <td className="whitespace-nowrap py-2 pr-4 font-mono text-xs">
                      <Link href="/console/vpc/endpoints" className="text-link underline">
                        {ep.id}
                      </Link>
                    </td>
                    <td className="whitespace-nowrap py-2 pr-4">
                      <Link href={`/console/vpc/vpcs/${ep.vpcId}`} className="text-link underline">
                        {ep.vpcId}
                        {ep.vpcName ? ` (${ep.vpcName})` : ""}
                      </Link>
                    </td>
                    <td className="py-2 pr-4 font-mono text-xs text-muted">
                      {ep.routeTableIds.length ? ep.routeTableIds.join(", ") : dash}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Panel>

      {bpaModal && <EditBpaModal bucket={bucket} onClose={() => setBpaModal(false)} />}

      {confirmDeletePolicy && (
        <Modal
          title="Delete bucket policy"
          onClose={() => setConfirmDeletePolicy(false)}
          footer={
            <>
              <button type="button" className={btn} onClick={() => setConfirmDeletePolicy(false)}>
                Cancel
              </button>
              <button
                type="button"
                className={btnPrimary}
                disabled={policyBusy}
                onClick={deletePolicy}
              >
                {policyBusy ? "Deleting…" : "Delete policy"}
              </button>
            </>
          }
        >
          <p className="text-sm text-[#414d5c]">
            Remove the bucket policy from <b>{bucket.name}</b>? Anonymous access granted by this policy will stop
            immediately.
          </p>
        </Modal>
      )}
    </div>
  );
}

function EditBpaModal({ bucket, onClose }: { bucket: BucketView; onClose: () => void }) {
  const router = useRouter();
  const [settings, setSettings] = useState<BlockPublicAccess>({ ...bucket.blockPublicAccess });
  const [acknowledged, setAcknowledged] = useState(false);
  const [ackError, setAckError] = useState<string | undefined>(undefined);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const needsAck = anyPublicAllowed(settings);

  async function save() {
    setAckError(undefined);
    if (needsAck && !acknowledged) {
      setAckError("Acknowledge that turning off Block Public Access might make this bucket public.");
      return;
    }
    setBusy(true);
    setError(null);
    const body: BucketOp = { op: "block-public-access", settings };
    const res = await send(`/api/s3/buckets/${encodeURIComponent(bucket.name)}`, "PATCH", body);
    setBusy(false);
    if (!res.ok) {
      setError(res.error ?? "Couldn't update Block Public Access settings.");
      return;
    }
    router.refresh();
    onClose();
  }

  return (
    <Modal
      title="Edit Block Public Access (bucket settings)"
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
      <BlockPublicAccessEditor
        value={settings}
        onChange={setSettings}
        acknowledged={acknowledged}
        onAcknowledgeChange={(v) => {
          setAcknowledged(v);
          if (v) setAckError(undefined);
        }}
        ackError={ackError}
      />
    </Modal>
  );
}

/* ==================== Metrics Tab ==================== */

export function BucketMetricsTab({
  bucket,
  points,
}: {
  bucket: BucketView;
  points: S3MetricPoint[];
}) {
  const scaled = scaleByteSeries([
    { label: "Total bucket size", color: "#0972d3", points: points.map((p) => ({ t: p.t, bytes: p.bytes })) },
  ]);

  return (
    <div className="space-y-4">
      <div className="grid gap-4 lg:grid-cols-2">
        <Panel title="Total bucket size">
          <p className="mb-3 text-xs text-muted">
            Current total across all stored versions: <b className="text-[#0f141a]">{formatBytes(bucket.sizeBytes)}</b>
          </p>
          <LineChart
            series={scaled.series}
            unit={scaled.unit}
            utc
            xAxis="date"
            integerY={scaled.unit === " B"}
            height={210}
            empty="Not enough daily metric points yet. Storage metrics are recorded daily."
          />
        </Panel>

        <Panel title="Total number of objects">
          <p className="mb-3 text-xs text-muted">
            Current object count: <b className="text-[#0f141a]">{bucket.objectCount.toLocaleString()}</b>
          </p>
          <LineChart
            series={[
              {
                label: "NumberOfObjects",
                color: "#2ea597",
                points: points.map((p) => ({ t: p.t, v: p.objects })),
              },
            ]}
            utc
            xAxis="date"
            integerY
            height={210}
            empty="Not enough daily metric points yet. Storage metrics are recorded daily."
          />
        </Panel>
      </div>
    </div>
  );
}

/* ==================== Management Tab ==================== */

export function BucketManagementTab({ bucket }: { bucket: BucketView }) {
  const router = useRouter();
  const [editing, setEditing] = useState<{ mode: "create" } | { mode: "edit"; rule: LifecycleRule } | null>(
    null,
  );
  const [deleting, setDeleting] = useState<LifecycleRule | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function saveRules(nextRules: LifecycleRule[]): Promise<string | null> {
    setBusy(true);
    setError(null);
    const body: BucketOp = { op: "lifecycle", rules: nextRules };
    const res = await send(`/api/s3/buckets/${encodeURIComponent(bucket.name)}`, "PATCH", body);
    setBusy(false);
    if (!res.ok) {
      const msg = res.error ?? "Couldn't save lifecycle rules.";
      setError(msg);
      return msg;
    }
    router.refresh();
    return null;
  }

  function describeRule(r: LifecycleRule): string {
    const parts: string[] = [];
    if (r.transitionToIaDays !== null) {
      parts.push(`Transition to Standard-IA after ${r.transitionToIaDays} day${r.transitionToIaDays === 1 ? "" : "s"}`);
    }
    if (r.expirationDays !== null) {
      parts.push(`Expire current versions after ${r.expirationDays} day${r.expirationDays === 1 ? "" : "s"}`);
    }
    if (r.noncurrentExpirationDays !== null) {
      parts.push(
        `Delete noncurrent versions after ${r.noncurrentExpirationDays} day${r.noncurrentExpirationDays === 1 ? "" : "s"}`,
      );
    }
    return parts.join("; ") || "No actions";
  }

  return (
    <div className="space-y-4">
      <Panel
        title="Lifecycle rules"
        count={`(${bucket.lifecycleRules.length})`}
        actions={
          <button
            type="button"
            className={btnPrimary}
            onClick={() => setEditing({ mode: "create" })}
          >
            <Plus size={15} aria-hidden /> Create lifecycle rule
          </button>
        }
      >
        <p className="text-xs text-[#414d5c]">
          Use lifecycle rules to automatically transition objects to cheaper storage classes or expire old versions.
        </p>
        <div className="mt-3">
          <ErrorAlert message={error} />
        </div>

        <div className="mt-2 overflow-x-auto">
          <table className="w-full min-w-[680px] text-sm">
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
                    <span
                      className={`inline-flex items-center gap-1 text-xs font-bold ${
                        rule.enabled ? "text-[#00802f]" : "text-muted"
                      }`}
                    >
                      {rule.enabled ? (
                        <>
                          <CheckCircle2 size={14} aria-hidden /> Enabled
                        </>
                      ) : (
                        <>
                          <MinusCircle size={14} aria-hidden /> Disabled
                        </>
                      )}
                    </span>
                  </td>
                  <td className="py-2.5 pr-4">
                    {rule.prefix ? (
                      <span>
                        Prefix: <code className="font-mono text-xs">{rule.prefix}</code>
                      </span>
                    ) : (
                      "Whole bucket"
                    )}
                  </td>
                  <td className="py-2.5 pr-4 text-xs text-[#414d5c]">{describeRule(rule)}</td>
                  <td className="whitespace-nowrap py-2.5 text-right">
                    <div className="inline-flex items-center gap-2">
                      <button
                        type="button"
                        className={btn}
                        onClick={() => setEditing({ mode: "edit", rule })}
                      >
                        Edit
                      </button>
                      <button
                        type="button"
                        className={btn}
                        aria-label={`Delete rule ${rule.id}`}
                        onClick={() => setDeleting(rule)}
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
            <div className="py-8 text-center text-sm">
              <p className="font-bold">No lifecycle rules</p>
              <p className="mt-1 text-muted">
                Create a lifecycle rule to automate transitions to Standard-IA and object expiration.
              </p>
            </div>
          )}
        </div>
      </Panel>

      {editing && (
        <LifecycleRuleModal
          initial={editing.mode === "edit" ? editing.rule : null}
          existingRules={bucket.lifecycleRules}
          busy={busy}
          onClose={() => setEditing(null)}
          onSave={async (rule) => {
            const next =
              editing.mode === "edit"
                ? bucket.lifecycleRules.map((r) => (r.id === editing.rule.id ? rule : r))
                : [...bucket.lifecycleRules, rule];
            const err = await saveRules(next);
            if (!err) setEditing(null);
            return err;
          }}
        />
      )}

      {deleting && (
        <Modal
          title={`Delete lifecycle rule: ${deleting.id}`}
          onClose={() => setDeleting(null)}
          footer={
            <>
              <button type="button" className={btn} onClick={() => setDeleting(null)}>
                Cancel
              </button>
              <button
                type="button"
                className={btnPrimary}
                disabled={busy}
                onClick={async () => {
                  const next = bucket.lifecycleRules.filter((r) => r.id !== deleting.id);
                  const err = await saveRules(next);
                  if (!err) setDeleting(null);
                }}
              >
                {busy ? "Deleting…" : "Delete rule"}
              </button>
            </>
          }
        >
          <p className="flex items-start gap-2 text-sm text-[#414d5c]">
            <AlertTriangle size={16} className="mt-0.5 shrink-0 text-[#d4a017]" aria-hidden />
            Delete lifecycle rule <b>{deleting.id}</b> from {bucket.name}?
          </p>
        </Modal>
      )}
    </div>
  );
}

function LifecycleRuleModal({
  initial,
  existingRules,
  busy,
  onClose,
  onSave,
}: {
  initial: LifecycleRule | null;
  existingRules: LifecycleRule[];
  busy: boolean;
  onClose: () => void;
  onSave: (rule: LifecycleRule) => Promise<string | null>;
}) {
  const [id, setId] = useState(initial?.id ?? "");
  const [enabled, setEnabled] = useState(initial?.enabled ?? true);
  const [prefix, setPrefix] = useState(initial?.prefix ?? "");
  const [useIa, setUseIa] = useState(initial?.transitionToIaDays !== null && initial?.transitionToIaDays !== undefined);
  const [iaDays, setIaDays] = useState(String(initial?.transitionToIaDays ?? 30));
  const [useExpire, setUseExpire] = useState(initial?.expirationDays !== null && initial?.expirationDays !== undefined);
  const [expireDays, setExpireDays] = useState(String(initial?.expirationDays ?? 90));
  const [useNoncurrent, setUseNoncurrent] = useState(
    initial?.noncurrentExpirationDays !== null && initial?.noncurrentExpirationDays !== undefined,
  );
  const [noncurrentDays, setNoncurrentDays] = useState(String(initial?.noncurrentExpirationDays ?? 30));
  const [localError, setLocalError] = useState<string | null>(null);

  async function handleSave() {
    setLocalError(null);
    const trimmedId = id.trim();
    if (!trimmedId) {
      setLocalError("Enter a lifecycle rule name.");
      return;
    }
    if (
      existingRules.some((r) => r.id === trimmedId && r.id !== initial?.id)
    ) {
      setLocalError(`A rule named "${trimmedId}" already exists.`);
      return;
    }
    if (!useIa && !useExpire && !useNoncurrent) {
      setLocalError("Select at least one lifecycle action.");
      return;
    }

    const parseDays = (raw: string, label: string): number | null => {
      const n = Number(raw);
      if (!Number.isInteger(n) || n < 1 || n > 36500) {
        setLocalError(`${label} must be a whole number of days (1 to 36500).`);
        return null;
      }
      return n;
    };

    const transitionToIaDays = useIa ? parseDays(iaDays, "Transition to Standard-IA days") : null;
    if (useIa && transitionToIaDays === null) return;
    const expirationDays = useExpire ? parseDays(expireDays, "Expire current versions days") : null;
    if (useExpire && expirationDays === null) return;
    const noncurrentExpirationDays = useNoncurrent
      ? parseDays(noncurrentDays, "Delete noncurrent versions days")
      : null;
    if (useNoncurrent && noncurrentExpirationDays === null) return;

    if (
      transitionToIaDays !== null &&
      expirationDays !== null &&
      expirationDays <= transitionToIaDays
    ) {
      setLocalError("Expiration days must be greater than transition to Standard-IA days.");
      return;
    }

    const err = await onSave({
      id: trimmedId,
      enabled,
      prefix: prefix.trim(),
      transitionToIaDays,
      expirationDays,
      noncurrentExpirationDays,
    });
    if (err) setLocalError(err);
  }

  return (
    <Modal
      title={initial ? `Edit lifecycle rule: ${initial.id}` : "Create lifecycle rule"}
      onClose={onClose}
      wide
      footer={
        <>
          <button type="button" className={btn} onClick={onClose}>
            Cancel
          </button>
          <button type="button" className={btnPrimary} disabled={busy} onClick={handleSave}>
            {busy ? "Saving…" : initial ? "Save changes" : "Create rule"}
          </button>
        </>
      }
    >
      <ErrorAlert message={localError} />
      <div className="space-y-4">
        <label className="block text-sm font-bold">
          Lifecycle rule name
          <input
            className={`${field} mt-1 font-normal`}
            value={id}
            placeholder="archive-logs"
            onChange={(e) => setId(e.target.value)}
          />
        </label>

        <label className="flex cursor-pointer items-center gap-2 text-sm font-bold">
          <input
            type="checkbox"
            checked={enabled}
            onChange={(e) => setEnabled(e.target.checked)}
          />
          Rule enabled
        </label>

        <label className="block text-sm font-bold">
          Prefix filter <span className="font-normal italic text-muted">- optional (empty = whole bucket)</span>
          <input
            className={`${field} mt-1 font-normal`}
            value={prefix}
            placeholder="logs/"
            onChange={(e) => setPrefix(e.target.value)}
          />
        </label>

        <fieldset className="space-y-3 rounded-xl border border-line bg-[#f9f9fa] p-3.5 text-sm">
          <legend className="px-1 text-sm font-bold">Lifecycle rule actions</legend>

          <div>
            <label className="flex cursor-pointer items-center gap-2 font-medium">
              <input
                type="checkbox"
                checked={useIa}
                onChange={(e) => setUseIa(e.target.checked)}
              />
              Move current versions of objects to Standard-IA
            </label>
            {useIa && (
              <label className="mt-2 ml-6 flex items-center gap-2 text-xs text-[#414d5c]">
                Days after object creation:
                <input
                  type="number"
                  min={1}
                  className={`${field} w-28`}
                  value={iaDays}
                  onChange={(e) => setIaDays(e.target.value)}
                />
              </label>
            )}
          </div>

          <div>
            <label className="flex cursor-pointer items-center gap-2 font-medium">
              <input
                type="checkbox"
                checked={useExpire}
                onChange={(e) => setUseExpire(e.target.checked)}
              />
              Expire current versions of objects
            </label>
            {useExpire && (
              <label className="mt-2 ml-6 flex items-center gap-2 text-xs text-[#414d5c]">
                Days after object creation:
                <input
                  type="number"
                  min={1}
                  className={`${field} w-28`}
                  value={expireDays}
                  onChange={(e) => setExpireDays(e.target.value)}
                />
              </label>
            )}
          </div>

          <div>
            <label className="flex cursor-pointer items-center gap-2 font-medium">
              <input
                type="checkbox"
                checked={useNoncurrent}
                onChange={(e) => setUseNoncurrent(e.target.checked)}
              />
              Permanently delete noncurrent versions of objects
            </label>
            {useNoncurrent && (
              <label className="mt-2 ml-6 flex items-center gap-2 text-xs text-[#414d5c]">
                Days after objects become noncurrent:
                <input
                  type="number"
                  min={1}
                  className={`${field} w-28`}
                  value={noncurrentDays}
                  onChange={(e) => setNoncurrentDays(e.target.value)}
                />
              </label>
            )}
          </div>
        </fieldset>
      </div>
    </Modal>
  );
}
