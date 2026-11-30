"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useRef, useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  FileUp,
  FolderUp,
  Info,
  Trash2,
  UploadCloud,
  XCircle,
} from "lucide-react";
import type {
  BucketView,
  CannedAcl,
  ChecksumAlgorithm,
  CompleteMultipartInput,
  ObjectLockMode,
  StorageClass,
} from "@/lib/s3-types";
import type { Tag } from "@/lib/vpc-plan";
import { ErrorAlert, Panel } from "@/components/vpc/ui";
import { btn, btnPrimary, field } from "@/components/vpc/styles";
import {
  UploadPermissionsSection,
  UploadPropertiesSection,
  type UploadMetaRow,
} from "./UploadPropertiesSections";
import {
  bucketHref,
  canonicalSystemMetaKey,
  formatBytes,
  formatS3Error,
  objectTypeLabel,
} from "./format";

type QueuedFile = {
  id: string;
  file: File;
  relativePath: string;
  status: "pending" | "uploading" | "succeeded" | "failed" | "cancelled";
  progress: number;
  partStatus?: string;
  error?: string;
};

const MIN_PART_BYTES = 5 * 1024 * 1024;
const MULTIPART_THRESHOLD = 16 * 1024 * 1024;

type DropEntry = {
  isFile: boolean;
  isDirectory: boolean;
  name: string;
  file?: (cb: (f: File) => void, err?: (e: unknown) => void) => void;
  createReader?: () => { readEntries: (cb: (entries: DropEntry[]) => void, err?: (e: unknown) => void) => void };
};

async function collectEntryFiles(entry: DropEntry, basePath = ""): Promise<{ file: File; relativePath: string }[]> {
  if (entry.isFile && entry.file) {
    return new Promise((resolve) => {
      entry.file!(
        (file) => resolve([{ file, relativePath: basePath ? `${basePath}/${file.name}` : file.name }]),
        () => resolve([]),
      );
    });
  }
  if (entry.isDirectory && entry.createReader) {
    const reader = entry.createReader();
    const children: DropEntry[] = [];
    while (true) {
      const batch = await new Promise<DropEntry[]>((resolve) => {
        reader.readEntries(
          (entries) => resolve(entries),
          () => resolve([]),
        );
      });
      if (batch.length === 0) break;
      children.push(...batch);
    }
    const nextBase = basePath ? `${basePath}/${entry.name}` : entry.name;
    const out: { file: File; relativePath: string }[] = [];
    for (const child of children) {
      out.push(...(await collectEntryFiles(child, nextBase)));
    }
    return out;
  }
  return [];
}

export function UploadClient({
  bucket,
  isOwner = true,
  initialPrefix,
  maxObjectBytes,
  maxPartBytes,
  quotaBytes,
  usedBytes,
  quotaSnapshot,
}: {
  bucket: BucketView;
  isOwner?: boolean;
  initialPrefix: string;
  maxObjectBytes: number;
  maxPartBytes: number;
  quotaBytes: number;
  usedBytes: number;
  quotaSnapshot?: { usedBytes: number };
}) {
  const router = useRouter();
  const [prefix, setPrefix] = useState(initialPrefix);
  const [files, setFiles] = useState<QueuedFile[]>([]);
  const [dragging, setDragging] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [finished, setFinished] = useState(false);
  const [globalError, setGlobalError] = useState<string | null>(null);

  const [permsOpen, setPermsOpen] = useState(false);
  const [propsOpen, setPropsOpen] = useState(false);
  const [cannedAcl, setCannedAcl] = useState<CannedAcl>("private");
  const [storageClass, setStorageClass] = useState<StorageClass>("STANDARD");
  const [encOverride, setEncOverride] = useState<"default" | "AES256" | "aws:kms" | "aws:kms:dsse">("default");
  const [checksumAlgo, setChecksumAlgo] = useState<"" | ChecksumAlgorithm>("");
  const [checksumExpected, setChecksumExpected] = useState("");
  const [tags, setTags] = useState<Tag[]>([]);
  const [metadata, setMetadata] = useState<UploadMetaRow[]>([]);
  const [lockMode, setLockMode] = useState<"" | ObjectLockMode>("");
  const [lockRetainUntil, setLockRetainUntil] = useState("");
  const [lockLegalHold, setLockLegalHold] = useState<"" | "ON" | "OFF">("");
  const [doNotOverwrite, setDoNotOverwrite] = useState(false);

  const [prevSnapshot, setPrevSnapshot] = useState(quotaSnapshot);
  const [prevUsedProp, setPrevUsedProp] = useState(usedBytes);
  const [uploadedDelta, setUploadedDelta] = useState(0);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const folderInputRef = useRef<HTMLInputElement>(null);
  const abortRef = useRef<{ cancelled: boolean; xhr: XMLHttpRequest | null; uploadId: string | null }>({
    cancelled: false,
    xhr: null,
    uploadId: null,
  });

  if (quotaSnapshot !== prevSnapshot || usedBytes !== prevUsedProp) {
    setPrevSnapshot(quotaSnapshot);
    setPrevUsedProp(usedBytes);
    setUploadedDelta(0);
  }

  const normalizedPrefix = prefix.trim().replace(/^\/+/, "");
  const effectivePrefix =
    normalizedPrefix && !normalizedPrefix.endsWith("/") ? `${normalizedPrefix}/` : normalizedPrefix;
  const effectiveUsedBytes = usedBytes + uploadedDelta;
  const remainingQuota = Math.max(0, quotaBytes - effectiveUsedBytes);
  const pendingTotalBytes = files
    .filter((f) => f.status !== "succeeded")
    .reduce((sum, f) => sum + f.file.size, 0);
  const exceedsQuota = pendingTotalBytes > remainingQuota;
  const oversizedCount = files.filter((f) => f.file.size > maxObjectBytes && f.status !== "succeeded").length;

  function addResolvedFiles(incoming: { file: File; relativePath: string }[]) {
    if (!incoming.length) return;
    setFinished(false);
    setGlobalError(null);
    setFiles((prev) => [
      ...prev,
      ...incoming.map(({ file, relativePath }, idx) => {
        const cleaned = relativePath.replace(/^\/+/, "") || file.name;
        return {
          id: `${Date.now()}-${idx}-${cleaned}-${file.size}`,
          file,
          relativePath: cleaned,
          status: "pending" as const,
          progress: 0,
          error:
            file.size > maxObjectBytes
              ? `File exceeds maximum object size (${formatBytes(maxObjectBytes)}).`
              : undefined,
        };
      }),
    ]);
  }

  function addFiles(list: FileList | File[], preserveRelative = false) {
    const incoming = Array.from(list).map((file) => {
      const relRaw =
        preserveRelative && "webkitRelativePath" in file && typeof file.webkitRelativePath === "string"
          ? file.webkitRelativePath
          : "";
      return { file, relativePath: relRaw || file.name };
    });
    addResolvedFiles(incoming);
  }

  async function handleDrop(e: React.DragEvent<HTMLDivElement>) {
    e.preventDefault();
    setDragging(false);
    if (uploading) return;
    const items = e.dataTransfer.items;
    if (items && items.length > 0 && "webkitGetAsEntry" in items[0]) {
      const entries: DropEntry[] = [];
      for (const item of Array.from(items)) {
        const entry = (item as DataTransferItem & { webkitGetAsEntry?: () => DropEntry | null }).webkitGetAsEntry?.();
        if (entry) entries.push(entry);
      }
      if (entries.length > 0) {
        const collected: { file: File; relativePath: string }[] = [];
        for (const entry of entries) {
          collected.push(...(await collectEntryFiles(entry)));
        }
        if (collected.length > 0) {
          addResolvedFiles(collected);
          return;
        }
      }
    }
    if (e.dataTransfer.files?.length) addFiles(e.dataTransfer.files, false);
  }

  function buildHeaders(file: File): Record<string, string> | { error: string } {
    const headers: Record<string, string> = {
      "Content-Type": file.type || "application/octet-stream",
      "x-rivan-storage-class": storageClass,
    };
    if (isOwner && bucket.objectOwnership !== "BucketOwnerEnforced" && cannedAcl !== "private") {
      headers["x-rivan-acl"] = cannedAcl;
    }
    if (encOverride !== "default") {
      headers["x-rivan-server-side-encryption"] = encOverride;
    }
    if (doNotOverwrite) {
      headers["If-None-Match"] = "*";
    }
    if (checksumAlgo) {
      headers["x-rivan-checksum-algorithm"] = checksumAlgo;
      if (checksumExpected.trim()) {
        headers[`x-rivan-checksum-${checksumAlgo.toLowerCase()}`] = checksumExpected.trim();
      }
    }
    const validTags = tags.filter((t) => t.key.trim() !== "");
    if (validTags.length > 0) {
      const qs = new URLSearchParams();
      for (const t of validTags) qs.append(t.key.trim(), t.value.trim());
      headers["x-rivan-tagging"] = qs.toString();
    }
    if (isOwner && bucket.objectLock.enabled) {
      if (lockMode) {
        if (!lockRetainUntil) {
          return { error: "Specify an Object Lock retain-until date when retention mode is selected." };
        }
        const d = new Date(lockRetainUntil);
        if (!Number.isFinite(d.getTime()) || d.getTime() <= Date.now()) {
          return { error: "Object Lock retain-until date must be in the future." };
        }
        headers["x-rivan-object-lock-mode"] = lockMode;
        headers["x-rivan-object-lock-retain-until-date"] = d.toISOString();
      }
      if (lockLegalHold) {
        headers["x-rivan-object-lock-legal-hold"] = lockLegalHold;
      }
    }
    for (const row of metadata) {
      const k = row.key.trim();
      const v = row.value.trim();
      if (!k || !v) continue;
      if (row.kind === "system") {
        const canonical = canonicalSystemMetaKey(k);
        if (!canonical) {
          return { error: `Unsupported system metadata key "${k}".` };
        }
        if (canonical === "x-amz-website-redirect-location") headers["x-rivan-website-redirect-location"] = v;
        else headers[canonical] = v;
      } else {
        const lower = k.toLowerCase().replace(/^x-rivan-meta-/, "");
        if (!/^[a-z0-9-]+$/.test(lower)) {
          return { error: `Metadata key "${k}" may only contain lowercase letters, numbers, and hyphens.` };
        }
        headers[`x-rivan-meta-${lower}`] = v;
      }
    }
    return headers;
  }

  function updateFile(id: string, patch: Partial<QueuedFile>) {
    setFiles((prev) => prev.map((f) => (f.id === id ? { ...f, ...patch } : f)));
  }

  function uploadSinglePut(item: QueuedFile, fullKey: string, headers: Record<string, string>): Promise<boolean> {
    return new Promise((resolve) => {
      const xhr = new XMLHttpRequest();
      abortRef.current.xhr = xhr;
      const url = `/api/s3/buckets/${encodeURIComponent(bucket.name)}/objects?key=${encodeURIComponent(fullKey)}`;
      xhr.open("PUT", url);
      for (const [k, v] of Object.entries(headers)) xhr.setRequestHeader(k, v);

      xhr.upload.onprogress = (ev) => {
        if (!ev.lengthComputable) return;
        updateFile(item.id, { status: "uploading", progress: Math.min(100, Math.round((ev.loaded / ev.total) * 100)) });
      };
      xhr.onload = () => {
        abortRef.current.xhr = null;
        if (xhr.status >= 200 && xhr.status < 300) {
          let writtenSize = item.file.size;
          try {
            const parsed = JSON.parse(xhr.responseText) as { sizeBytes?: number };
            if (typeof parsed.sizeBytes === "number") writtenSize = parsed.sizeBytes;
          } catch {
            // ignore
          }
          setUploadedDelta((prev) => prev + writtenSize);
          updateFile(item.id, { status: "succeeded", progress: 100, error: undefined, partStatus: undefined });
          resolve(true);
          return;
        }
        let serverErr: string | undefined;
        try {
          const parsed = JSON.parse(xhr.responseText) as { error?: string };
          if (parsed.error) serverErr = parsed.error;
        } catch {
          // ignore
        }
        const message = formatS3Error(xhr.status, serverErr, `Upload failed (HTTP ${xhr.status}).`);
        updateFile(item.id, { status: "failed", error: message, partStatus: undefined });
        resolve(false);
      };
      xhr.onabort = () => {
        abortRef.current.xhr = null;
        updateFile(item.id, { status: "cancelled", error: "Upload cancelled.", partStatus: undefined });
        resolve(false);
      };
      xhr.onerror = () => {
        abortRef.current.xhr = null;
        updateFile(item.id, { status: "failed", error: "Network error while uploading file.", partStatus: undefined });
        resolve(false);
      };
      updateFile(item.id, { status: "uploading", progress: 0, error: undefined, partStatus: undefined });
      xhr.send(item.file);
    });
  }

  async function uploadMultipart(item: QueuedFile, fullKey: string, headers: Record<string, string>): Promise<boolean> {
    const safeMaxPart = Math.max(MIN_PART_BYTES, maxPartBytes || MIN_PART_BYTES);
    const minForLimit = Math.ceil(item.file.size / 10000);
    const partSize = Math.min(
      safeMaxPart,
      Math.max(MIN_PART_BYTES, minForLimit, Math.min(safeMaxPart, 16 * 1024 * 1024)),
    );
    const totalParts = Math.ceil(item.file.size / partSize);

    updateFile(item.id, {
      status: "uploading",
      progress: 0,
      error: undefined,
      partStatus: `Initiating (${totalParts} parts)…`,
    });

    const initRes = await fetch(
      `/api/s3/buckets/${encodeURIComponent(bucket.name)}/multipart?key=${encodeURIComponent(fullKey)}`,
      { method: "POST", headers },
    );
    const initData = (await initRes.json().catch(() => ({}))) as { uploadId?: string; error?: string };
    if (!initRes.ok || !initData.uploadId) {
      updateFile(item.id, {
        status: "failed",
        error: formatS3Error(
          initRes.status,
          initData.error,
          `Couldn't start multipart upload (HTTP ${initRes.status}).`,
        ),
        partStatus: undefined,
      });
      return false;
    }

    const uploadId = initData.uploadId;
    abortRef.current.uploadId = uploadId;
    const completedParts: { partNumber: number; etag: string }[] = [];

    const abortOnServer = async () => {
      await fetch(
        `/api/s3/buckets/${encodeURIComponent(bucket.name)}/multipart?uploadId=${encodeURIComponent(uploadId)}`,
        { method: "DELETE" },
      ).catch(() => {});
      abortRef.current.uploadId = null;
    };

    let uploadedBytes = 0;
    for (let partNumber = 1; partNumber <= totalParts; partNumber++) {
      if (abortRef.current.cancelled) {
        await abortOnServer();
        updateFile(item.id, { status: "cancelled", error: "Upload aborted.", partStatus: undefined });
        return false;
      }
      const start = (partNumber - 1) * partSize;
      const chunk = item.file.slice(start, Math.min(item.file.size, start + partSize));

      const partResult = await new Promise<{ ok: boolean; etag?: string; error?: string; aborted?: boolean }>(
        (resolve) => {
          const xhr = new XMLHttpRequest();
          abortRef.current.xhr = xhr;
          xhr.open(
            "PUT",
            `/api/s3/buckets/${encodeURIComponent(bucket.name)}/multipart?uploadId=${encodeURIComponent(
              uploadId,
            )}&partNumber=${partNumber}`,
          );
          xhr.upload.onprogress = (ev) => {
            if (!ev.lengthComputable) return;
            const pct = Math.min(99, Math.round(((uploadedBytes + ev.loaded) / item.file.size) * 100));
            updateFile(item.id, { progress: pct, partStatus: `Part ${partNumber} of ${totalParts}` });
          };
          xhr.onload = () => {
            abortRef.current.xhr = null;
            if (xhr.status >= 200 && xhr.status < 300) {
              try {
                const parsed = JSON.parse(xhr.responseText) as { etag?: string };
                resolve({ ok: true, etag: parsed.etag ?? "" });
              } catch {
                resolve({ ok: true, etag: "" });
              }
              return;
            }
            let serverErr: string | undefined;
            try {
              const parsed = JSON.parse(xhr.responseText) as { error?: string };
              if (parsed.error) serverErr = parsed.error;
            } catch {
              // ignore
            }
            const msg = formatS3Error(xhr.status, serverErr, `Part ${partNumber} failed (HTTP ${xhr.status}).`);
            resolve({ ok: false, error: msg });
          };
          xhr.onabort = () => {
            abortRef.current.xhr = null;
            resolve({ ok: false, aborted: true });
          };
          xhr.onerror = () => {
            abortRef.current.xhr = null;
            resolve({ ok: false, error: `Network error uploading part ${partNumber}.` });
          };
          xhr.send(chunk);
        },
      );

      if (!partResult.ok) {
        await abortOnServer();
        updateFile(item.id, {
          status: partResult.aborted ? "cancelled" : "failed",
          error: partResult.aborted ? "Multipart upload aborted." : partResult.error,
          partStatus: undefined,
        });
        return false;
      }

      uploadedBytes += chunk.size;
      completedParts.push({ partNumber, etag: partResult.etag ?? "" });
    }

    updateFile(item.id, { progress: 99, partStatus: "Completing upload…" });
    const compRes = await fetch(
      `/api/s3/buckets/${encodeURIComponent(bucket.name)}/multipart?uploadId=${encodeURIComponent(uploadId)}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ parts: completedParts } satisfies CompleteMultipartInput),
      },
    );
    abortRef.current.uploadId = null;
    const compData = (await compRes.json().catch(() => ({}))) as { sizeBytes?: number; error?: string };
    if (!compRes.ok) {
      updateFile(item.id, {
        status: "failed",
        error: formatS3Error(
          compRes.status,
          compData.error,
          `Couldn't complete multipart upload (HTTP ${compRes.status}).`,
        ),
        partStatus: undefined,
      });
      return false;
    }

    setUploadedDelta((prev) => prev + (typeof compData.sizeBytes === "number" ? compData.sizeBytes : item.file.size));
    updateFile(item.id, { status: "succeeded", progress: 100, error: undefined, partStatus: `${totalParts} parts` });
    return true;
  }

  async function startUpload() {
    setGlobalError(null);
    const toUpload = files.filter((f) => f.status !== "succeeded");
    if (!toUpload.length) return;
    if (oversizedCount > 0) {
      setGlobalError(`Remove or replace files larger than ${formatBytes(maxObjectBytes)} before uploading.`);
      return;
    }
    if (exceedsQuota) {
      setGlobalError(
        `Selected files (${formatBytes(pendingTotalBytes)}) exceed your remaining account quota (${formatBytes(
          remainingQuota,
        )}).`,
      );
      return;
    }

    const sampleCheck = buildHeaders(toUpload[0].file);
    if ("error" in sampleCheck) {
      setGlobalError(sampleCheck.error);
      return;
    }

    abortRef.current = { cancelled: false, xhr: null, uploadId: null };
    setUploading(true);
    setFinished(false);
    let anySucceeded = false;
    const multipartCutoff = Math.min(maxPartBytes || MULTIPART_THRESHOLD, MULTIPART_THRESHOLD);

    for (const item of toUpload) {
      if (abortRef.current.cancelled) {
        updateFile(item.id, { status: "cancelled", error: "Upload cancelled." });
        continue;
      }
      const headers = buildHeaders(item.file);
      if ("error" in headers) {
        setGlobalError(headers.error);
        break;
      }
      const fullKey = `${effectivePrefix}${item.relativePath}`;
      const ok =
        item.file.size > multipartCutoff
          ? await uploadMultipart(item, fullKey, headers)
          : await uploadSinglePut(item, fullKey, headers);
      if (ok) anySucceeded = true;
    }

    setUploading(false);
    setFinished(true);
    if (anySucceeded) router.refresh();
  }

  function cancelUpload() {
    abortRef.current.cancelled = true;
    abortRef.current.xhr?.abort();
  }

  const succeededCount = files.filter((f) => f.status === "succeeded").length;
  const failedCount = files.filter((f) => f.status === "failed" || f.status === "cancelled").length;
  const backHref = bucketHref(bucket.name, { prefix: effectivePrefix || undefined });

  return (
    <div className="max-w-5xl space-y-5 px-4 pb-10 pt-3 sm:px-6">
      <div className="flex flex-wrap items-center gap-3">
        <div>
          <h1 className="text-2xl font-bold">Upload</h1>
          <p className="mt-0.5 text-sm text-[#414d5c]">
            Add files and folders to upload to <b>s3://{bucket.name}/{effectivePrefix}</b>
          </p>
        </div>
        <Link href={backHref} className={`${btn} ml-auto`}>
          Back to folder
        </Link>
      </div>

      {!isOwner && (
        <div
          role="note"
          className="flex items-start gap-2 rounded-xl border-l-4 border-link bg-[#f0f7ff] px-4 py-2.5 text-xs text-[#0f141a]"
        >
          <Info size={15} className="mt-0.5 shrink-0 text-link" aria-hidden />
          <span>
            <b>Shared with you</b> — Owned by account <code className="font-mono">{bucket.ownerId}</code>. Uploading
            requires cross-account <code>s3:PutObject</code> permission granted by the bucket owner.
          </span>
        </div>
      )}

      <ErrorAlert message={globalError} />

      {finished && (
        <div
          role="status"
          className={`flex flex-wrap items-center gap-3 rounded-xl border-l-4 px-4 py-3 text-sm ${
            failedCount === 0
              ? "border-[#00802f] bg-[#f2fcf3] text-[#00592b]"
              : "border-[#d4a017] bg-[#fffce9] text-[#664900]"
          }`}
        >
          {failedCount === 0 ? (
            <CheckCircle2 size={18} className="shrink-0" aria-hidden />
          ) : (
            <AlertTriangle size={18} className="shrink-0" aria-hidden />
          )}
          <div className="min-w-0 flex-1">
            <p className="font-bold">
              {failedCount === 0
                ? `Upload succeeded (${succeededCount} ${succeededCount === 1 ? "file" : "files"})`
                : `Upload finished: ${succeededCount} succeeded, ${failedCount} failed/cancelled`}
            </p>
          </div>
          <Link href={backHref} className={btnPrimary}>
            Return to folder
          </Link>
        </div>
      )}

      <Panel
        title="Files and folders"
        count={`(${files.length})`}
        actions={
          <>
            <button type="button" className={btn} disabled={uploading} onClick={() => fileInputRef.current?.click()}>
              <FileUp size={15} aria-hidden /> Add files
            </button>
            <button type="button" className={btn} disabled={uploading} onClick={() => folderInputRef.current?.click()}>
              <FolderUp size={15} aria-hidden /> Add folder
            </button>
            <button
              type="button"
              className={btn}
              disabled={uploading || files.length === 0}
              onClick={() => {
                setFiles([]);
                setFinished(false);
              }}
            >
              Clear list
            </button>
          </>
        }
      >
        <input
          ref={fileInputRef}
          type="file"
          multiple
          className="sr-only"
          aria-label="Choose files to upload"
          onChange={(e) => {
            if (e.target.files) addFiles(e.target.files, false);
            e.target.value = "";
          }}
        />
        <input
          ref={folderInputRef}
          type="file"
          multiple
          webkitdirectory=""
          className="sr-only"
          aria-label="Choose a folder to upload"
          onChange={(e) => {
            if (e.target.files) addFiles(e.target.files, true);
            e.target.value = "";
          }}
        />

        <div
          role="button"
          tabIndex={0}
          aria-label="Drop files here or press Enter to choose files"
          onClick={() => !uploading && fileInputRef.current?.click()}
          onKeyDown={(e) => {
            if ((e.key === "Enter" || e.key === " ") && !uploading) {
              e.preventDefault();
              fileInputRef.current?.click();
            }
          }}
          onDragOver={(e) => {
            e.preventDefault();
            if (!uploading) setDragging(true);
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={handleDrop}
          className={`mt-1 flex cursor-pointer flex-col items-center justify-center rounded-xl border-2 border-dashed px-4 py-8 text-center transition focus:outline-none focus:ring-2 focus:ring-link ${
            dragging
              ? "border-link bg-[#f0f7ff]"
              : "border-[#b4b4bb] bg-[#f9f9fa] hover:border-link hover:bg-[#f0f7ff]/50"
          }`}
        >
          <UploadCloud size={32} className="text-link" aria-hidden />
          <p className="mt-2 text-sm font-bold text-[#0f141a]">
            Drag and drop files or folders here, or use Add files / Add folder
          </p>
          <p className="mt-1 text-xs text-muted">
            Max per object: {formatBytes(maxObjectBytes)} (multipart automatically used above{" "}
            {formatBytes(Math.min(maxPartBytes || MULTIPART_THRESHOLD, MULTIPART_THRESHOLD))}) · Remaining quota:{" "}
            {formatBytes(remainingQuota)} of {formatBytes(quotaBytes)}
          </p>
        </div>

        {files.length > 0 && (
          <div className="mt-4 overflow-x-auto">
            <table className="w-full min-w-[640px] text-sm">
              <thead>
                <tr className="border-b border-[#c6c6cd] text-left">
                  <th className="py-2 pr-3 font-bold">Destination key</th>
                  <th className="py-2 pr-3 font-bold">Type</th>
                  <th className="py-2 pr-3 font-bold">Size</th>
                  <th className="w-56 py-2 pr-3 font-bold">Status</th>
                  <th className="w-16 py-2 text-right font-bold">Remove</th>
                </tr>
              </thead>
              <tbody>
                {files.map((item) => (
                  <tr key={item.id} className="border-b border-line last:border-0">
                    <td className="py-2.5 pr-3">
                      <div className="break-all font-medium text-[#0f141a]">{item.relativePath}</div>
                      <div className="break-all font-mono text-xs text-muted">
                        {effectivePrefix}
                        {item.relativePath}
                      </div>
                      {item.error && <p className="mt-0.5 text-xs text-[#db0000]">{item.error}</p>}
                    </td>
                    <td className="whitespace-nowrap py-2.5 pr-3 text-muted">
                      {objectTypeLabel(item.file.name, item.file.type)}
                    </td>
                    <td className="whitespace-nowrap py-2.5 pr-3">{formatBytes(item.file.size)}</td>
                    <td className="py-2.5 pr-3">
                      {item.status === "pending" && <span className="text-xs text-muted">Ready to upload</span>}
                      {item.status === "uploading" && (
                        <div>
                          <div className="flex justify-between text-xs">
                            <span className="font-medium text-link">{item.partStatus ?? "Uploading…"}</span>
                            <span>{item.progress}%</span>
                          </div>
                          <div
                            role="progressbar"
                            aria-label={`Upload progress for ${item.relativePath}`}
                            aria-valuenow={item.progress}
                            aria-valuemin={0}
                            aria-valuemax={100}
                            className="mt-1 h-2 w-full overflow-hidden rounded-full bg-[#e9ebed]"
                          >
                            <div
                              className="h-full rounded-full bg-link transition-all"
                              style={{ width: `${item.progress}%` }}
                            />
                          </div>
                        </div>
                      )}
                      {item.status === "succeeded" && (
                        <span className="inline-flex items-center gap-1 text-xs font-bold text-[#00802f]">
                          <CheckCircle2 size={14} aria-hidden /> Succeeded
                          {item.partStatus ? ` (${item.partStatus})` : ""}
                        </span>
                      )}
                      {(item.status === "failed" || item.status === "cancelled") && (
                        <span className="inline-flex items-center gap-1 text-xs font-bold text-[#db0000]">
                          <XCircle size={14} aria-hidden /> {item.status === "cancelled" ? "Cancelled" : "Failed"}
                        </span>
                      )}
                    </td>
                    <td className="py-2.5 text-right">
                      <button
                        type="button"
                        disabled={uploading || item.status === "succeeded"}
                        onClick={() => setFiles((prev) => prev.filter((f) => f.id !== item.id))}
                        aria-label={`Remove ${item.relativePath}`}
                        className="rounded p-1 text-muted hover:bg-black/5 hover:text-[#db0000] disabled:opacity-40"
                      >
                        <Trash2 size={15} />
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Panel>

      <Panel title="Destination">
        <label htmlFor="upload-prefix" className="block text-sm font-bold">
          Destination prefix <span className="font-normal italic text-muted">- optional</span>
        </label>
        <input
          id="upload-prefix"
          type="text"
          disabled={uploading}
          placeholder="folder/subfolder/"
          className={`${field} mt-1.5 max-w-lg`}
          value={prefix}
          onChange={(e) => setPrefix(e.target.value)}
        />
      </Panel>

      {isOwner && (
        <UploadPermissionsSection
          bucket={bucket}
          open={permsOpen}
          onToggle={() => setPermsOpen((o) => !o)}
          uploading={uploading}
          cannedAcl={cannedAcl}
          onCannedAclChange={setCannedAcl}
        />
      )}

      <UploadPropertiesSection
        bucket={bucket}
        isOwner={isOwner}
        open={propsOpen}
        onToggle={() => setPropsOpen((o) => !o)}
        uploading={uploading}
        storageClass={storageClass}
        onStorageClassChange={setStorageClass}
        encOverride={encOverride}
        onEncOverrideChange={setEncOverride}
        checksumAlgo={checksumAlgo}
        onChecksumAlgoChange={setChecksumAlgo}
        checksumExpected={checksumExpected}
        onChecksumExpectedChange={setChecksumExpected}
        lockMode={lockMode}
        onLockModeChange={setLockMode}
        lockRetainUntil={lockRetainUntil}
        onLockRetainUntilChange={setLockRetainUntil}
        lockLegalHold={lockLegalHold}
        onLockLegalHoldChange={setLockLegalHold}
        doNotOverwrite={doNotOverwrite}
        onDoNotOverwriteChange={setDoNotOverwrite}
        tags={tags}
        onTagsChange={setTags}
        metadata={metadata}
        onMetadataChange={setMetadata}
      />

      <div className="flex flex-wrap justify-end gap-2">
        {uploading ? (
          <button type="button" className={btn} onClick={cancelUpload}>
            Cancel upload (abort)
          </button>
        ) : (
          <Link href={backHref} className={`${btn} border-transparent`}>
            Cancel
          </Link>
        )}
        <button
          type="button"
          className={btnPrimary}
          disabled={
            uploading ||
            files.filter((f) => f.status !== "succeeded").length === 0 ||
            oversizedCount > 0 ||
            exceedsQuota
          }
          onClick={startUpload}
        >
          {uploading ? "Uploading…" : "Upload"}
        </button>
      </div>
    </div>
  );
}
