"use client";

import { useEffect, useState } from "react";
import { AlertTriangle, ExternalLink } from "lucide-react";
import type {
  DeleteObjectsInput,
  DeleteObjectsResult,
  FolderSize,
  ObjectOp,
  ObjectView,
  PresignInput,
  PresignResult,
  StorageClass,
} from "@/lib/s3-types";
import type { Tag } from "@/lib/vpc-plan";
import { CopyButton, ErrorAlert, Modal } from "@/components/vpc/ui";
import { btn, btnPrimary, field, fieldError } from "@/components/vpc/styles";
import { buildMetadataPayload, MetadataRowsEditor, S3TagEditor, useOrigin, type MetadataRow } from "./S3Ui";
import {
  dash,
  downloadObjectAs,
  findSystemMetadataValue,
  formatBytes,
  formatNumber,
  formatS3Error,
  normalizeSystemMetadata,
  s3Send,
  STORAGE_CLASSES,
  when,
} from "./format";

export type DeleteTarget = {
  key: string;
  versionId?: string | null;
  deleteMarker?: boolean;
  isFolder?: boolean;
};

export function CreateFolderModal({
  bucket,
  prefix,
  onClose,
  onCreated,
}: {
  bucket: string;
  prefix: string;
  onClose: () => void;
  onCreated: () => void;
}) {
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const cleaned = name.trim().replace(/^\/+|\/+$/g, "");
  const fullKey = cleaned ? `${prefix}${cleaned}/` : "";

  async function submit() {
    if (!cleaned) {
      setError("Enter a folder name.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(
        `/api/s3/buckets/${encodeURIComponent(bucket)}/objects?key=${encodeURIComponent(fullKey)}`,
        { method: "PUT", headers: { "Content-Type": "application/x-directory" }, body: "" },
      );
      const data = (await res.json().catch(() => ({}))) as { error?: string };
      setBusy(false);
      if (!res.ok) {
        setError(formatS3Error(res.status, data.error, "Couldn't create the folder."));
        return;
      }
      onCreated();
      onClose();
    } catch {
      setBusy(false);
      setError("Network error while creating folder.");
    }
  }

  return (
    <Modal
      title="Create folder"
      onClose={onClose}
      footer={
        <>
          <button type="button" className={btn} onClick={onClose}>
            Cancel
          </button>
          <button type="button" className={btnPrimary} disabled={busy || !cleaned} onClick={submit}>
            {busy ? "Creating…" : "Create folder"}
          </button>
        </>
      }
    >
      <ErrorAlert message={error} />
      <p className="text-sm text-[#414d5c]">
        Folders group objects under a common key prefix in <b>{bucket}</b>.
      </p>
      <label className="mt-4 block text-sm font-bold">
        Folder name
        <input
          className={`${field} mt-1.5 font-normal ${error ? fieldError : ""}`}
          value={name}
          placeholder="reports"
          onChange={(e) => setName(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && cleaned && !busy) {
              e.preventDefault();
              submit();
            }
          }}
        />
      </label>
      <p className="mt-2 break-all font-mono text-xs text-muted">
        Destination: s3://{bucket}/{fullKey || `${prefix}<folder>/`}
      </p>
    </Modal>
  );
}

export function DeleteObjectsModal({
  bucket,
  items,
  permanent,
  objectLockEnabled = false,
  isOwner = true,
  onClose,
  onDeleted,
}: {
  bucket: string;
  items: DeleteTarget[];
  permanent: boolean;
  objectLockEnabled?: boolean;
  isOwner?: boolean;
  onClose: () => void;
  onDeleted: () => void;
}) {
  const [confirm, setConfirm] = useState("");
  const [bypassGovernance, setBypassGovernance] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [itemErrors, setItemErrors] = useState<{ key: string; message: string }[]>([]);

  const needsTypedConfirm = permanent;
  const canSubmit = !busy && (!needsTypedConfirm || confirm === "permanently delete");

  async function submit() {
    setBusy(true);
    setError(null);
    setItemErrors([]);
    const body: DeleteObjectsInput = {
      objects: items.map((it) =>
        it.versionId !== undefined ? { key: it.key, versionId: it.versionId } : { key: it.key },
      ),
      ...(isOwner && bypassGovernance ? { bypassGovernanceRetention: true } : {}),
    };
    const res = await s3Send(`/api/s3/buckets/${encodeURIComponent(bucket)}/objects`, "DELETE", body);
    setBusy(false);
    if (!res.ok) {
      setError(res.error ?? "Couldn't delete the selected objects.");
      return;
    }
    const result = res as unknown as DeleteObjectsResult;
    if (result.errors?.length) {
      setItemErrors(
        result.errors.map((e) => ({
          key: e.key,
          message:
            e.code === "AccessDenied" && !/access denied/i.test(e.message)
              ? `Access denied: ${e.message}`
              : e.message,
        })),
      );
      if (!result.deleted?.length) return;
    }
    onDeleted();
    if (!result.errors?.length) onClose();
  }

  return (
    <Modal
      title={permanent ? "Permanently delete objects" : "Delete objects"}
      onClose={onClose}
      wide
      footer={
        <>
          <button type="button" className={btn} onClick={onClose}>
            Cancel
          </button>
          <button type="button" className={btnPrimary} disabled={!canSubmit} onClick={submit}>
            {busy ? "Deleting…" : permanent ? "Permanently delete" : "Delete objects"}
          </button>
        </>
      }
    >
      <ErrorAlert message={error} />
      {itemErrors.length > 0 && (
        <div role="alert" className="mb-3 rounded-lg border border-[#db0000] bg-[#fff7f7] p-3 text-xs text-[#db0000]">
          <p className="font-bold">Some objects could not be deleted:</p>
          <ul className="mt-1 list-disc pl-4">
            {itemErrors.map((e, i) => (
              <li key={i}>
                <code>{e.key}</code>: {e.message}
              </li>
            ))}
          </ul>
        </div>
      )}

      {permanent ? (
        <div className="rounded-lg border border-[#d4a017] bg-[#fffce9] p-3 text-sm text-[#664900]">
          <p className="flex items-start gap-2 font-bold">
            <AlertTriangle size={16} className="mt-0.5 shrink-0" aria-hidden />
            This action permanently deletes the specified objects or versions.
          </p>
          <p className="mt-1 text-xs">Once deleted, these items cannot be recovered.</p>
        </div>
      ) : (
        <p className="text-sm text-[#414d5c]">
          Versioning is enabled on <b>{bucket}</b>. Deleting without specifying a version ID adds a{" "}
          <b>delete marker</b> for each object; previous versions remain stored until permanently deleted.
        </p>
      )}

      <div className="mt-3 max-h-48 overflow-y-auto rounded-lg border border-line">
        <table className="w-full text-xs">
          <thead>
            <tr className="border-b border-line bg-[#f9f9fa] text-left">
              <th className="px-3 py-1.5 font-bold">Key</th>
              {items.some((i) => i.versionId !== undefined) && (
                <th className="px-3 py-1.5 font-bold">Version ID</th>
              )}
            </tr>
          </thead>
          <tbody>
            {items.map((it, idx) => (
              <tr key={`${it.key}:${it.versionId ?? ""}:${idx}`} className="border-b border-line last:border-0">
                <td className="break-all px-3 py-1.5 font-mono">{it.key}</td>
                {items.some((i) => i.versionId !== undefined) && (
                  <td className="whitespace-nowrap px-3 py-1.5 font-mono text-muted">
                    {it.versionId === undefined ? dash : (it.versionId ?? "null")}
                  </td>
                )}
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {isOwner && objectLockEnabled && permanent && (
        <label className="mt-3 flex cursor-pointer items-start gap-2 rounded-lg border border-line bg-[#f9f9fa] p-3 text-xs">
          <input
            type="checkbox"
            className="mt-0.5"
            checked={bypassGovernance}
            onChange={(e) => setBypassGovernance(e.target.checked)}
          />
          <span>
            <b className="text-[#0f141a]">Bypass governance retention</b> — Permanently delete object versions protected
            by Object Lock in Governance mode (Compliance mode and Legal Hold cannot be bypassed).
          </span>
        </label>
      )}

      {needsTypedConfirm && (
        <label className="mt-4 block text-sm">
          To confirm deletion, type <b>permanently delete</b>:
          <input
            className={`${field} mt-1.5`}
            value={confirm}
            onChange={(e) => setConfirm(e.target.value)}
            placeholder="permanently delete"
          />
        </label>
      )}
    </Modal>
  );
}

export function PresignModal({
  bucket,
  objectKey,
  versionId,
  onClose,
}: {
  bucket: string;
  objectKey: string;
  versionId?: string | null;
  onClose: () => void;
}) {
  const [amount, setAmount] = useState("15");
  const [unit, setUnit] = useState<"minutes" | "hours">("minutes");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<PresignResult | null>(null);
  const origin = useOrigin();

  const maxMinutes = 7 * 24 * 60;
  const maxHours = 7 * 24;

  async function generate() {
    const n = Number(amount);
    if (!Number.isFinite(n) || n <= 0) {
      setError("Enter a positive duration.");
      return;
    }
    const seconds = Math.round(unit === "minutes" ? n * 60 : n * 3600);
    if (seconds > 7 * 24 * 3600) {
      setError("Maximum expiration is 7 days (168 hours or 10,080 minutes).");
      return;
    }

    setBusy(true);
    setError(null);
    const body: PresignInput = {
      bucket,
      key: objectKey,
      ...(versionId !== undefined ? { versionId } : {}),
      method: "GET",
      expiresInSeconds: seconds,
    };
    const res = await s3Send("/api/s3/presign", "POST", body);
    setBusy(false);
    if (!res.ok) {
      setError(res.error ?? "Couldn't create a presigned URL.");
      return;
    }
    const data = res as Record<string, unknown>;
    setResult({
      url: String(data.url ?? ""),
      expiresAt: Number(data.expiresAt ?? Date.now() + seconds * 1000),
    });
  }

  const fullUrl =
    result && origin && result.url.startsWith("/") ? `${origin}${result.url}` : result?.url ?? "";

  return (
    <Modal
      title="Share with a presigned URL"
      onClose={onClose}
      wide
      footer={
        <>
          <button type="button" className={btn} onClick={onClose}>
            Close
          </button>
          <button type="button" className={btnPrimary} disabled={busy} onClick={generate}>
            {busy ? "Creating…" : result ? "Regenerate URL" : "Create presigned URL"}
          </button>
        </>
      }
    >
      <ErrorAlert message={error} />
      <p className="text-sm text-[#414d5c]">
        Anyone with this temporary <b>GET</b> URL can download <code className="break-all">{objectKey}</code>
        {versionId !== undefined && (
          <>
            {" "}
            (version <code className="font-mono">{versionId ?? "null"}</code>)
          </>
        )}{" "}
        until it expires, even if the bucket is private.
      </p>

      <div className="mt-4 flex flex-wrap items-end gap-3">
        <label className="w-36 text-sm font-bold">
          Expires in
          <input
            type="number"
            min={1}
            max={unit === "minutes" ? maxMinutes : maxHours}
            className={`${field} mt-1 font-normal`}
            value={amount}
            onChange={(e) => setAmount(e.target.value)}
          />
        </label>
        <label className="w-36 text-sm font-bold">
          Unit
          <select
            className={`${field} mt-1 font-normal`}
            value={unit}
            onChange={(e) => setUnit(e.target.value as "minutes" | "hours")}
          >
            <option value="minutes">Minutes</option>
            <option value="hours">Hours</option>
          </select>
        </label>
        <div className="pb-2 text-xs text-muted">Up to 7 days (168 hours) · Method: GET</div>
      </div>

      {result && (
        <div className="mt-4 rounded-xl border border-line bg-[#f9f9fa] p-3.5">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <span className="font-bold text-[#0f141a]">Presigned URL</span>
            <span className="text-muted">Expires {when(result.expiresAt)}</span>
          </div>
          <div className="mt-2 flex items-start gap-2 break-all rounded-lg border border-line bg-white p-2.5 font-mono text-xs">
            <span className="flex-1 select-all">{fullUrl}</span>
            <CopyButton value={fullUrl} label="Copy" />
          </div>
          <a
            href={fullUrl}
            target="_blank"
            rel="noreferrer"
            className="mt-2 inline-flex items-center gap-1 text-xs font-bold text-link hover:underline"
          >
            Open presigned URL <ExternalLink size={12} aria-hidden />
          </a>
        </div>
      )}
    </Modal>
  );
}

export function CopyObjectModal({
  sourceBucket,
  objectKey,
  versionId,
  sourceObject,
  buckets,
  onClose,
  onCopied,
}: {
  sourceBucket: string;
  objectKey: string;
  versionId?: string | null;
  sourceObject?: ObjectView;
  buckets: { name: string; region: string }[];
  onClose: () => void;
  onCopied: () => void;
}) {
  const bucketOptions = buckets.some((b) => b.name === sourceBucket)
    ? buckets
    : [{ name: sourceBucket, region: "current bucket" }, ...buckets];
  const defaultDest = buckets.some((b) => b.name === sourceBucket)
    ? sourceBucket
    : (buckets[0]?.name ?? sourceBucket);

  const [targetBucket, setTargetBucket] = useState(defaultDest);
  const [targetKey, setTargetKey] = useState(objectKey);
  const [overrideClass, setOverrideClass] = useState(false);
  const [storageClass, setStorageClass] = useState<StorageClass>("STANDARD");
  const [metadataDirective, setMetadataDirective] = useState<"COPY" | "REPLACE">("COPY");
  const [replaceRows, setReplaceRows] = useState<MetadataRow[]>(() => {
    if (!sourceObject) return [{ kind: "system", key: "Content-Type", value: "application/octet-stream" }];
    const ct = findSystemMetadataValue(sourceObject.systemMetadata, "Content-Type") ?? sourceObject.contentType;
    const sys: MetadataRow[] = [
      { kind: "system", key: "Content-Type", value: ct },
      ...normalizeSystemMetadata(sourceObject.systemMetadata)
        .filter(([k]) => k.toLowerCase() !== "content-type")
        .map(([key, value]) => ({ kind: "system" as const, key, value })),
    ];
    const usr: MetadataRow[] = Object.entries(sourceObject.metadata ?? {}).map(([key, value]) => ({
      kind: "user" as const,
      key,
      value,
    }));
    return [...sys, ...usr];
  });
  const [overrideTags, setOverrideTags] = useState(false);
  const [tags, setTags] = useState<Tag[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit() {
    if (!targetBucket || !targetKey.trim()) {
      setError("Choose a destination bucket and key.");
      return;
    }
    let replaced: { metadata: Record<string, string>; systemMetadata: Record<string, string> } | null = null;
    if (metadataDirective === "REPLACE") {
      const built = buildMetadataPayload(replaceRows);
      if ("error" in built) {
        setError(built.error);
        return;
      }
      replaced = built;
    }
    setBusy(true);
    setError(null);
    const body: ObjectOp = {
      op: "copy",
      key: objectKey,
      ...(versionId !== undefined ? { versionId } : {}),
      targetBucket,
      targetKey: targetKey.trim().replace(/^\/+/, ""),
      ...(overrideClass ? { storageClass } : {}),
      metadataDirective,
      ...(replaced ? { metadata: replaced.metadata, systemMetadata: replaced.systemMetadata } : {}),
      ...(overrideTags ? { tags: tags.filter((t) => t.key.trim() !== "") } : {}),
    };
    const res = await s3Send(
      `/api/s3/buckets/${encodeURIComponent(sourceBucket)}/object-op`,
      "POST",
      body,
    );
    setBusy(false);
    if (!res.ok) {
      setError(res.error ?? "Couldn't copy the object.");
      return;
    }
    onCopied();
    onClose();
  }

  return (
    <Modal
      title="Copy object"
      onClose={onClose}
      wide
      footer={
        <>
          <button type="button" className={btn} onClick={onClose}>
            Cancel
          </button>
          <button type="button" className={btnPrimary} disabled={busy || !targetKey.trim()} onClick={submit}>
            {busy ? "Copying…" : "Copy"}
          </button>
        </>
      }
    >
      <ErrorAlert message={error} />
      <p className="text-sm text-[#414d5c]">
        Source: <code className="break-all">s3://{sourceBucket}/{objectKey}</code>
        {versionId !== undefined && (
          <>
            {" "}
            (version <code className="font-mono">{versionId ?? "null"}</code>)
          </>
        )}
      </p>
      <div className="mt-4 space-y-4 text-sm">
        <label className="block font-bold">
          Destination bucket
          <select
            className={`${field} mt-1 font-normal`}
            value={targetBucket}
            onChange={(e) => setTargetBucket(e.target.value)}
          >
            {bucketOptions.map((b) => (
              <option key={b.name} value={b.name}>
                {b.name} ({b.region})
              </option>
            ))}
          </select>
        </label>
        <label className="block font-bold">
          Destination key (prefix + file name)
          <input
            className={`${field} mt-1 font-normal`}
            value={targetKey}
            onChange={(e) => setTargetKey(e.target.value)}
            placeholder="archive/file.txt"
          />
        </label>

        <div className="space-y-3 rounded-xl border border-line bg-[#f9f9fa] p-3.5">
          <div>
            <label className="flex cursor-pointer items-center gap-2 text-xs font-bold">
              <input
                type="checkbox"
                checked={overrideClass}
                onChange={(e) => setOverrideClass(e.target.checked)}
              />
              Specify destination storage class
            </label>
            {overrideClass && (
              <select
                aria-label="Destination storage class"
                className={`${field} mt-1.5`}
                value={storageClass}
                onChange={(e) => setStorageClass(e.target.value as StorageClass)}
              >
                {STORAGE_CLASSES.map((sc) => (
                  <option key={sc.value} value={sc.value}>
                    {sc.label}
                  </option>
                ))}
              </select>
            )}
          </div>

          <fieldset className="space-y-1.5 text-xs">
            <legend className="font-bold">Metadata</legend>
            <label className="flex cursor-pointer items-center gap-2">
              <input
                type="radio"
                name="copy-meta-dir"
                checked={metadataDirective === "COPY"}
                onChange={() => setMetadataDirective("COPY")}
              />
              Copy existing metadata from source object
            </label>
            <label className="flex cursor-pointer items-center gap-2">
              <input
                type="radio"
                name="copy-meta-dir"
                checked={metadataDirective === "REPLACE"}
                onChange={() => setMetadataDirective("REPLACE")}
              />
              Replace existing metadata with new metadata
            </label>
            {metadataDirective === "REPLACE" && (
              <div className="pt-2">
                <MetadataRowsEditor rows={replaceRows} onChange={setReplaceRows} disabled={busy} />
              </div>
            )}
          </fieldset>

          <div>
            <label className="flex cursor-pointer items-center gap-2 text-xs font-bold">
              <input
                type="checkbox"
                checked={overrideTags}
                onChange={(e) => setOverrideTags(e.target.checked)}
              />
              Specify new object tags on copy
            </label>
            {overrideTags && (
              <div className="mt-2">
                <S3TagEditor tags={tags} onChange={setTags} max={10} />
              </div>
            )}
          </div>
        </div>
      </div>
    </Modal>
  );
}

export function MoveObjectModal({
  sourceBucket,
  objectKey,
  buckets,
  onClose,
  onMoved,
}: {
  sourceBucket: string;
  objectKey: string;
  buckets: { name: string; region: string }[];
  onClose: () => void;
  onMoved: (targetBucket: string, targetKey: string) => void;
}) {
  const bucketOptions = buckets.some((b) => b.name === sourceBucket)
    ? buckets
    : [{ name: sourceBucket, region: "current bucket" }, ...buckets];
  const defaultDest = buckets.some((b) => b.name === sourceBucket)
    ? sourceBucket
    : (buckets[0]?.name ?? sourceBucket);
  const [targetBucket, setTargetBucket] = useState(defaultDest);
  const [targetKey, setTargetKey] = useState(objectKey);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit() {
    const cleanedKey = targetKey.trim().replace(/^\/+/, "");
    if (!targetBucket || !cleanedKey) {
      setError("Choose a destination bucket and key.");
      return;
    }
    if (targetBucket === sourceBucket && cleanedKey === objectKey) {
      setError("Destination must differ from the source location.");
      return;
    }
    setBusy(true);
    setError(null);
    const body: ObjectOp = {
      op: "move",
      key: objectKey,
      targetBucket,
      targetKey: cleanedKey,
    };
    const res = await s3Send(
      `/api/s3/buckets/${encodeURIComponent(sourceBucket)}/object-op`,
      "POST",
      body,
    );
    setBusy(false);
    if (!res.ok) {
      setError(res.error ?? "Couldn't move the object.");
      return;
    }
    onMoved(targetBucket, cleanedKey);
    onClose();
  }

  return (
    <Modal
      title="Move object"
      onClose={onClose}
      footer={
        <>
          <button type="button" className={btn} onClick={onClose}>
            Cancel
          </button>
          <button type="button" className={btnPrimary} disabled={busy || !targetKey.trim()} onClick={submit}>
            {busy ? "Moving…" : "Move"}
          </button>
        </>
      }
    >
      <ErrorAlert message={error} />
      <p className="text-sm text-[#414d5c]">
        Copies the latest version of <code className="break-all">s3://{sourceBucket}/{objectKey}</code> to the
        destination and deletes the source object.
      </p>
      <div className="mt-4 space-y-4 text-sm">
        <label className="block font-bold">
          Destination bucket
          <select
            className={`${field} mt-1 font-normal`}
            value={targetBucket}
            onChange={(e) => setTargetBucket(e.target.value)}
          >
            {bucketOptions.map((b) => (
              <option key={b.name} value={b.name}>
                {b.name} ({b.region})
              </option>
            ))}
          </select>
        </label>
        <label className="block font-bold">
          Destination key
          <input
            className={`${field} mt-1 font-normal`}
            value={targetKey}
            onChange={(e) => setTargetKey(e.target.value)}
          />
        </label>
      </div>
    </Modal>
  );
}

export function DownloadAsModal({
  downloadUrl,
  defaultFileName,
  onClose,
}: {
  downloadUrl: string;
  defaultFileName: string;
  onClose: () => void;
}) {
  const [filename, setFilename] = useState(defaultFileName);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit() {
    const clean = filename.trim();
    if (!clean) {
      setError("Enter a file name.");
      return;
    }
    setBusy(true);
    setError(null);
    const res = await downloadObjectAs(downloadUrl, clean);
    setBusy(false);
    if (!res.ok) {
      setError(res.error ?? "Download failed.");
      return;
    }
    onClose();
  }

  return (
    <Modal
      title="Download as"
      onClose={onClose}
      footer={
        <>
          <button type="button" className={btn} onClick={onClose}>
            Cancel
          </button>
          <button type="button" className={btnPrimary} disabled={busy || !filename.trim()} onClick={submit}>
            {busy ? "Downloading…" : "Download"}
          </button>
        </>
      }
    >
      <ErrorAlert message={error} />
      <label className="block text-sm font-bold">
        Save file as
        <input
          className={`${field} mt-1.5 font-normal`}
          value={filename}
          onChange={(e) => setFilename(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && filename.trim() && !busy) {
              e.preventDefault();
              submit();
            }
          }}
        />
      </label>
    </Modal>
  );
}

export function CalculateSizeModal({
  bucket,
  folderPrefixes,
  selectedObjects,
  fallbackPrefix,
  onClose,
}: {
  bucket: string;
  folderPrefixes: string[];
  selectedObjects: { key: string; sizeBytes: number }[];
  fallbackPrefix: string;
  onClose: () => void;
}) {
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [totalObjects, setTotalObjects] = useState(0);
  const [totalBytes, setTotalBytes] = useState(0);

  useEffect(() => {
    let active = true;
    async function compute() {
      setLoading(true);
      setError(null);
      try {
        const prefixesToQuery =
          folderPrefixes.length > 0 || selectedObjects.length > 0
            ? folderPrefixes
            : [fallbackPrefix];

        let objCount = selectedObjects.length;
        let byteCount = selectedObjects.reduce((s, o) => s + o.sizeBytes, 0);

        for (const p of prefixesToQuery) {
          const qs = new URLSearchParams();
          if (p) qs.set("prefix", p);
          const res = await fetch(
            `/api/s3/buckets/${encodeURIComponent(bucket)}/folder-size?${qs.toString()}`,
            { cache: "no-store" },
          );
          const data = (await res.json().catch(() => ({}))) as Partial<FolderSize> & { error?: string };
          if (!res.ok) {
            if (active) setError(formatS3Error(res.status, data.error, "Couldn't calculate total size."));
            return;
          }
          objCount += Number(data.objects ?? 0);
          byteCount += Number(data.bytes ?? 0);
        }

        if (active) {
          setTotalObjects(objCount);
          setTotalBytes(byteCount);
        }
      } catch {
        if (active) setError("Network error while calculating size.");
      } finally {
        if (active) setLoading(false);
      }
    }
    compute();
    return () => {
      active = false;
    };
  }, [bucket, fallbackPrefix, folderPrefixes, selectedObjects]);

  const scopeLabel =
    folderPrefixes.length === 0 && selectedObjects.length === 0
      ? fallbackPrefix
        ? `s3://${bucket}/${fallbackPrefix}`
        : `s3://${bucket}/`
      : `${folderPrefixes.length} folder(s) and ${selectedObjects.length} object(s)`;

  return (
    <Modal
      title="Calculate total size"
      onClose={onClose}
      footer={
        <button type="button" className={btnPrimary} onClick={onClose}>
          Close
        </button>
      }
    >
      <ErrorAlert message={error} />
      <p className="text-xs text-[#414d5c]">
        Scope: <code className="break-all font-mono">{scopeLabel}</code>
      </p>
      {loading ? (
        <p className="py-6 text-center text-sm text-muted">Calculating…</p>
      ) : !error ? (
        <div className="mt-4 grid gap-4 sm:grid-cols-2">
          <div className="rounded-xl border border-line bg-[#f9f9fa] p-4">
            <div className="text-xs font-bold uppercase tracking-wide text-muted">Total number of objects</div>
            <div className="mt-1 text-2xl font-bold text-[#0f141a]">{formatNumber(totalObjects)}</div>
          </div>
          <div className="rounded-xl border border-line bg-[#f9f9fa] p-4">
            <div className="text-xs font-bold uppercase tracking-wide text-muted">Total size</div>
            <div className="mt-1 text-2xl font-bold text-[#0f141a]">{formatBytes(totalBytes)}</div>
            <div className="mt-0.5 text-xs text-muted">{formatNumber(totalBytes)} bytes</div>
          </div>
        </div>
      ) : null}
    </Modal>
  );
}
