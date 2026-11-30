"use client";

import { useEffect, useState } from "react";
import { AlertTriangle, ExternalLink } from "lucide-react";
import type {
  DeleteObjectsInput,
  DeleteObjectsResult,
  FolderSize,
  ListObjectsResult,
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
  const [encOverride, setEncOverride] = useState<"default" | "AES256" | "aws:kms" | "aws:kms:dsse">("default");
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
      const headers: Record<string, string> = { "Content-Type": "application/x-directory" };
      if (encOverride !== "default") {
        headers["x-rivan-server-side-encryption"] = encOverride;
      }
      const res = await fetch(
        `/api/s3/buckets/${encodeURIComponent(bucket)}/objects?key=${encodeURIComponent(fullKey)}`,
        { method: "PUT", headers, body: "" },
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
      <fieldset className="mt-4 space-y-1.5 rounded-xl border border-line bg-[#f9f9fa] p-3 text-xs">
        <legend className="px-1 font-bold">Server-side encryption</legend>
        <label className="flex cursor-pointer items-center gap-2">
          <input
            type="radio"
            name="folder-enc"
            checked={encOverride === "default"}
            onChange={() => setEncOverride("default")}
          />
          Do not specify an encryption key (use bucket default)
        </label>
        <label className="flex cursor-pointer items-center gap-2">
          <input
            type="radio"
            name="folder-enc"
            checked={encOverride === "AES256"}
            onChange={() => setEncOverride("AES256")}
          />
          Amazon S3 managed keys (SSE-S3)
        </label>
        <label className="flex cursor-pointer items-center gap-2">
          <input
            type="radio"
            name="folder-enc"
            checked={encOverride === "aws:kms"}
            onChange={() => setEncOverride("aws:kms")}
          />
          AWS KMS key (SSE-KMS)
        </label>
        <label className="flex cursor-pointer items-center gap-2">
          <input
            type="radio"
            name="folder-enc"
            checked={encOverride === "aws:kms:dsse"}
            onChange={() => setEncOverride("aws:kms:dsse")}
          />
          Dual-layer AWS KMS (DSSE-KMS)
        </label>
      </fieldset>
    </Modal>
  );
}

async function listFolderEntries(
  bucket: string,
  rootPrefix: string,
  versions: boolean,
): Promise<{ entries: { key: string; versionId?: string | null }[]; error?: string }> {
  const entries: { key: string; versionId?: string | null }[] = [];
  const seen = new Set<string>();
  const queue = [rootPrefix];
  const visitedPrefixes = new Set<string>();

  while (queue.length > 0) {
    const currentPrefix = queue.shift()!;
    if (visitedPrefixes.has(currentPrefix)) continue;
    visitedPrefixes.add(currentPrefix);

    let token: string | null = null;
    do {
      const qs = new URLSearchParams({ prefix: currentPrefix, limit: "1000" });
      if (versions) qs.set("versions", "1");
      if (token) qs.set("token", token);
      const res = await fetch(`/api/s3/buckets/${encodeURIComponent(bucket)}/objects?${qs.toString()}`, {
        cache: "no-store",
      });
      const data = (await res.json().catch(() => ({}))) as Partial<ListObjectsResult> & { error?: string };
      if (!res.ok) {
        return {
          entries: [],
          error: formatS3Error(res.status, data.error, `Couldn't enumerate folder ${currentPrefix}.`),
        };
      }
      for (const f of data.folders ?? []) {
        if (!visitedPrefixes.has(f.prefix)) queue.push(f.prefix);
      }
      for (const obj of data.objects ?? []) {
        const dedupeKey = versions ? `${obj.key}\0${obj.versionId ?? "null"}` : obj.key;
        if (!seen.has(dedupeKey)) {
          seen.add(dedupeKey);
          entries.push(versions ? { key: obj.key, versionId: obj.versionId } : { key: obj.key });
        }
      }
      token = data.nextToken ?? null;
    } while (token);
  }

  return { entries };
}

export function DeleteObjectsModal({
  bucket,
  items,
  permanent,
  versionsMode = false,
  objectLockEnabled = false,
  isOwner = true,
  onClose,
  onDeleted,
}: {
  bucket: string;
  items: DeleteTarget[];
  permanent: boolean;
  versionsMode?: boolean;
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

  const hasFolders = items.some((it) => it.isFolder);
  const needsTypedConfirm = permanent;
  const canSubmit = !busy && (!needsTypedConfirm || confirm === "permanently delete");

  async function submit() {
    setBusy(true);
    setError(null);
    setItemErrors([]);

    const resolved: { key: string; versionId?: string | null }[] = [];
    const seen = new Set<string>();
    const addEntry = (entry: { key: string; versionId?: string | null }) => {
      const k =
        entry.versionId !== undefined ? `${entry.key}\0${entry.versionId ?? "null"}` : `${entry.key}\0latest`;
      if (!seen.has(k)) {
        seen.add(k);
        resolved.push(entry);
      }
    };

    for (const it of items) {
      if (it.isFolder) {
        const listed = await listFolderEntries(bucket, it.key, versionsMode);
        if (listed.error) {
          setBusy(false);
          setError(listed.error);
          return;
        }
        for (const entry of listed.entries) addEntry(entry);
        // Also ensure the 0-byte folder placeholder key itself is included if present.
        if (!versionsMode) addEntry({ key: it.key });
      } else {
        addEntry(it.versionId !== undefined ? { key: it.key, versionId: it.versionId } : { key: it.key });
      }
    }

    if (resolved.length === 0) {
      setBusy(false);
      onDeleted();
      onClose();
      return;
    }

    let totalDeleted = 0;
    const allErrors: { key: string; message: string }[] = [];

    for (let i = 0; i < resolved.length; i += 1000) {
      const batch = resolved.slice(i, i + 1000);
      const body: DeleteObjectsInput = {
        objects: batch,
        ...(isOwner && bypassGovernance ? { bypassGovernanceRetention: true } : {}),
      };
      const res = await s3Send(`/api/s3/buckets/${encodeURIComponent(bucket)}/objects`, "DELETE", body);
      if (!res.ok) {
        setBusy(false);
        setError(res.error ?? "Couldn't delete the selected objects.");
        if (totalDeleted > 0) onDeleted();
        return;
      }
      const result = res as unknown as DeleteObjectsResult;
      totalDeleted += result.deleted?.length ?? 0;
      if (result.errors?.length) {
        allErrors.push(
          ...result.errors.map((e) => ({
            key: e.key,
            message:
              e.code === "AccessDenied" && !/access denied/i.test(e.message)
                ? `Access denied: ${e.message}`
                : e.message,
          })),
        );
      }
    }

    setBusy(false);
    if (allErrors.length) {
      setItemErrors(allErrors);
      if (totalDeleted === 0) return;
    }
    onDeleted();
    if (!allErrors.length) onClose();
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
          <p className="mt-1 text-xs">
            Once deleted, these items cannot be recovered.
            {hasFolders ? " All objects and nested subfolders inside selected folders will also be deleted." : ""}
          </p>
        </div>
      ) : (
        <p className="text-sm text-[#414d5c]">
          Versioning is enabled on <b>{bucket}</b>. Deleting without specifying a version ID adds a{" "}
          <b>delete marker</b> for each object
          {hasFolders ? " (including all objects inside selected folders)" : ""}; previous versions remain stored until
          permanently deleted.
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
  const [method, setMethod] = useState<"GET" | "PUT">("GET");
  const [amount, setAmount] = useState("15");
  const [unit, setUnit] = useState<"minutes" | "hours">("minutes");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<PresignResult | null>(null);
  const origin = useOrigin();

  const maxMinutes = 7 * 24 * 60;
  const maxHours = 7 * 24;
  const effectiveMethod = versionId !== undefined ? "GET" : method;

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
      ...(effectiveMethod === "GET" && versionId !== undefined ? { versionId } : {}),
      method: effectiveMethod,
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
        Anyone with this temporary <b>{effectiveMethod}</b> URL can{" "}
        {effectiveMethod === "PUT" ? "upload/overwrite" : "download"} <code className="break-all">{objectKey}</code>
        {effectiveMethod === "GET" && versionId !== undefined && (
          <>
            {" "}
            (version <code className="font-mono">{versionId ?? "null"}</code>)
          </>
        )}{" "}
        until it expires, even if the bucket is private.
      </p>

      <div className="mt-4 flex flex-wrap items-end gap-3">
        <label className="w-36 text-sm font-bold">
          HTTP method
          <select
            className={`${field} mt-1 font-normal`}
            value={effectiveMethod}
            disabled={versionId !== undefined}
            onChange={(e) => {
              setMethod(e.target.value as "GET" | "PUT");
              setResult(null);
            }}
          >
            <option value="GET">GET (download)</option>
            <option value="PUT">PUT (upload)</option>
          </select>
        </label>
        <label className="w-32 text-sm font-bold">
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
        <label className="w-32 text-sm font-bold">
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
        <div className="pb-2 text-xs text-muted">Up to 7 days (168 hours)</div>
      </div>

      {result && (
        <div className="mt-4 rounded-xl border border-line bg-[#f9f9fa] p-3.5">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <span className="font-bold text-[#0f141a]">Presigned {effectiveMethod} URL</span>
            <span className="text-muted">Expires {when(result.expiresAt)}</span>
          </div>
          <div className="mt-2 flex items-start gap-2 break-all rounded-lg border border-line bg-white p-2.5 font-mono text-xs">
            <span className="flex-1 select-all">{fullUrl}</span>
            <CopyButton value={fullUrl} label="Copy" />
          </div>
          {effectiveMethod === "GET" ? (
            <a
              href={fullUrl}
              target="_blank"
              rel="noreferrer"
              className="mt-2 inline-flex items-center gap-1 text-xs font-bold text-link hover:underline"
            >
              Open presigned URL <ExternalLink size={12} aria-hidden />
            </a>
          ) : (
            <p className="mt-2 font-mono text-[11px] text-muted">
              Example: curl -X PUT -T ./file.bin &quot;{fullUrl}&quot;
            </p>
          )}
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

export function RenameObjectModal({
  bucket,
  objectKey,
  onClose,
  onRenamed,
}: {
  bucket: string;
  objectKey: string;
  onClose: () => void;
  onRenamed: (newKey: string) => void;
}) {
  const lastSlash = objectKey.lastIndexOf("/");
  const parentPrefix = lastSlash >= 0 ? objectKey.slice(0, lastSlash + 1) : "";
  const currentName = lastSlash >= 0 ? objectKey.slice(lastSlash + 1) : objectKey;

  const [newName, setNewName] = useState(currentName);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const cleanedName = newName.trim().replace(/^\/+/, "");
  const nextKey = `${parentPrefix}${cleanedName}`;

  async function submit() {
    setError(null);
    if (!cleanedName) {
      setError("Enter a new object name.");
      return;
    }
    if (cleanedName.includes("/")) {
      setError('Object name cannot contain "/". Use Move to place the object in a different folder.');
      return;
    }
    if (nextKey === objectKey) {
      setError("New object name must differ from the current name.");
      return;
    }
    setBusy(true);
    const body: ObjectOp = {
      op: "move",
      key: objectKey,
      targetBucket: bucket,
      targetKey: nextKey,
    };
    const res = await s3Send(`/api/s3/buckets/${encodeURIComponent(bucket)}/object-op`, "POST", body);
    setBusy(false);
    if (!res.ok) {
      setError(res.error ?? "Couldn't rename the object.");
      return;
    }
    onRenamed(nextKey);
    onClose();
  }

  return (
    <Modal
      title="Rename object"
      onClose={onClose}
      footer={
        <>
          <button type="button" className={btn} onClick={onClose}>
            Cancel
          </button>
          <button
            type="button"
            className={btnPrimary}
            disabled={busy || !cleanedName || nextKey === objectKey}
            onClick={submit}
          >
            {busy ? "Renaming…" : "Save changes"}
          </button>
        </>
      }
    >
      <ErrorAlert message={error} />
      <div className="rounded-lg border border-[#d4a017] bg-[#fffce9] p-3 text-xs text-[#664900]">
        <p className="flex items-start gap-2 font-bold">
          <AlertTriangle size={15} className="mt-0.5 shrink-0" aria-hidden />
          Renaming copies the object and deletes the original
        </p>
        <p className="mt-1">
          In Amazon S3, renaming copies the latest version of this object to the new key and deletes the original key
          (adding a delete marker if versioning is enabled).
        </p>
      </div>
      <div className="mt-4 space-y-3 text-sm">
        <div>
          <div className="text-xs font-bold text-muted">Current key</div>
          <div className="mt-0.5 break-all font-mono text-xs text-[#0f141a]">
            s3://{bucket}/{objectKey}
          </div>
        </div>
        <label className="block font-bold">
          New object name
          <input
            className={`${field} mt-1 font-normal`}
            value={newName}
            onChange={(e) => setNewName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && cleanedName && nextKey !== objectKey && !busy) {
                e.preventDefault();
                submit();
              }
            }}
          />
        </label>
        <p className="break-all font-mono text-xs text-muted">
          New key: s3://{bucket}/{nextKey}
        </p>
      </div>
    </Modal>
  );
}

export function BulkCopyMoveModal({
  mode,
  sourceBucket,
  objects,
  buckets,
  onClose,
  onDone,
}: {
  mode: "copy" | "move";
  sourceBucket: string;
  objects: ObjectView[];
  buckets: { name: string; region: string }[];
  onClose: () => void;
  onDone: () => void;
}) {
  const bucketOptions = buckets.some((b) => b.name === sourceBucket)
    ? buckets
    : [{ name: sourceBucket, region: "current bucket" }, ...buckets];
  const defaultDest = buckets.some((b) => b.name === sourceBucket)
    ? sourceBucket
    : (buckets[0]?.name ?? sourceBucket);

  const [targetBucket, setTargetBucket] = useState(defaultDest);
  const [targetPrefix, setTargetPrefix] = useState("");
  const [overrideClass, setOverrideClass] = useState(false);
  const [storageClass, setStorageClass] = useState<StorageClass>("STANDARD");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [failures, setFailures] = useState<string[]>([]);

  const cleanedPrefix = targetPrefix.trim().replace(/^\/+/, "");
  const effectivePrefix = cleanedPrefix && !cleanedPrefix.endsWith("/") ? `${cleanedPrefix}/` : cleanedPrefix;

  async function submit() {
    setError(null);
    setFailures([]);
    setBusy(true);
    const errs: string[] = [];
    let succeeded = 0;

    for (const obj of objects) {
      const baseName = obj.key.split("/").pop() || obj.key;
      const targetKey = `${effectivePrefix}${baseName}`;
      if (mode === "move" && targetBucket === sourceBucket && targetKey === obj.key) {
        errs.push(`${obj.key}: destination is identical to source.`);
        continue;
      }
      const body: ObjectOp =
        mode === "copy"
          ? {
              op: "copy",
              key: obj.key,
              targetBucket,
              targetKey,
              ...(overrideClass ? { storageClass } : {}),
            }
          : {
              op: "move",
              key: obj.key,
              targetBucket,
              targetKey,
            };
      const res = await s3Send(`/api/s3/buckets/${encodeURIComponent(sourceBucket)}/object-op`, "POST", body);
      if (!res.ok) {
        errs.push(`${obj.key}: ${res.error ?? `Couldn't ${mode} object.`}`);
      } else {
        succeeded++;
      }
    }

    setBusy(false);
    if (errs.length > 0) {
      setFailures(errs);
      if (succeeded > 0) onDone();
      return;
    }
    onDone();
    onClose();
  }

  return (
    <Modal
      title={mode === "copy" ? `Copy ${objects.length} objects` : `Move ${objects.length} objects`}
      onClose={onClose}
      wide
      footer={
        <>
          <button type="button" className={btn} onClick={onClose}>
            Cancel
          </button>
          <button type="button" className={btnPrimary} disabled={busy} onClick={submit}>
            {busy ? (mode === "copy" ? "Copying…" : "Moving…") : mode === "copy" ? "Copy" : "Move"}
          </button>
        </>
      }
    >
      <ErrorAlert message={error} />
      {failures.length > 0 && (
        <div role="alert" className="mb-3 rounded-lg border border-[#db0000] bg-[#fff7f7] p-3 text-xs text-[#db0000]">
          <p className="font-bold">Some objects could not be processed:</p>
          <ul className="mt-1 list-disc pl-4">
            {failures.map((f, i) => (
              <li key={i}>{f}</li>
            ))}
          </ul>
        </div>
      )}
      <p className="text-sm text-[#414d5c]">
        {mode === "copy"
          ? `Copy ${objects.length} selected objects to a destination bucket and optional folder prefix.`
          : `Move ${objects.length} selected objects to a destination bucket and optional folder prefix (copies latest versions and deletes the originals).`}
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
          Destination prefix <span className="font-normal italic text-muted">- optional</span>
          <input
            className={`${field} mt-1 font-normal`}
            value={targetPrefix}
            placeholder="archive/2026/"
            onChange={(e) => setTargetPrefix(e.target.value)}
          />
        </label>
        {mode === "copy" && (
          <div className="rounded-xl border border-line bg-[#f9f9fa] p-3">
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
        )}
        <div className="max-h-36 overflow-y-auto rounded-lg border border-line bg-[#f9f9fa] p-2.5 font-mono text-xs text-muted">
          {objects.map((o) => {
            const base = o.key.split("/").pop() || o.key;
            return (
              <div key={`${o.key}:${o.versionId ?? "null"}`} className="truncate">
                {o.key} → s3://{targetBucket}/{effectivePrefix}
                {base}
              </div>
            );
          })}
        </div>
      </div>
    </Modal>
  );
}
