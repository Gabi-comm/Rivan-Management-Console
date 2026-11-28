"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useRef, useState } from "react";
import { AlertTriangle, CheckCircle2, FileUp, Trash2, UploadCloud, XCircle } from "lucide-react";
import type { BucketView, StorageClass } from "@/lib/s3-types";
import { ErrorAlert, Panel } from "@/components/vpc/ui";
import { btn, btnPrimary, field } from "@/components/vpc/styles";
import { bucketHref, formatBytes, objectTypeLabel, STORAGE_CLASSES } from "./format";

type QueuedFile = {
  id: string;
  file: File;
  status: "pending" | "uploading" | "succeeded" | "failed";
  progress: number;
  error?: string;
};

type MetaRow = { key: string; value: string };

export function UploadClient({
  bucket,
  initialPrefix,
  maxObjectBytes,
  quotaBytes,
  usedBytes,
  quotaSnapshot,
}: {
  bucket: BucketView;
  initialPrefix: string;
  maxObjectBytes: number;
  quotaBytes: number;
  usedBytes: number;
  quotaSnapshot?: { usedBytes: number };
}) {
  const router = useRouter();
  const [prefix, setPrefix] = useState(initialPrefix);
  const [storageClass, setStorageClass] = useState<StorageClass>("STANDARD");
  const [metadata, setMetadata] = useState<MetaRow[]>([]);
  const [files, setFiles] = useState<QueuedFile[]>([]);
  const [dragging, setDragging] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [finished, setFinished] = useState(false);
  const [globalError, setGlobalError] = useState<string | null>(null);
  const [prevSnapshot, setPrevSnapshot] = useState(quotaSnapshot);
  const [prevUsedProp, setPrevUsedProp] = useState(usedBytes);
  const [uploadedDelta, setUploadedDelta] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);

  if (quotaSnapshot !== prevSnapshot || usedBytes !== prevUsedProp) {
    setPrevSnapshot(quotaSnapshot);
    setPrevUsedProp(usedBytes);
    setUploadedDelta(0);
  }

  const normalizedPrefix = prefix.trim().replace(/^\/+/, "");
  const effectivePrefix = normalizedPrefix && !normalizedPrefix.endsWith("/") ? `${normalizedPrefix}/` : normalizedPrefix;
  const effectiveUsedBytes = usedBytes + uploadedDelta;
  const remainingQuota = Math.max(0, quotaBytes - effectiveUsedBytes);
  const pendingTotalBytes = files
    .filter((f) => f.status === "pending" || f.status === "failed")
    .reduce((sum, f) => sum + f.file.size, 0);
  const exceedsQuota = pendingTotalBytes > remainingQuota;
  const oversizedCount = files.filter((f) => f.file.size > maxObjectBytes && f.status !== "succeeded").length;

  function addFiles(list: FileList | File[]) {
    const incoming = Array.from(list);
    if (!incoming.length) return;
    setFinished(false);
    setGlobalError(null);
    setFiles((prev) => [
      ...prev,
      ...incoming.map((file, idx) => ({
        id: `${Date.now()}-${idx}-${file.name}-${file.size}`,
        file,
        status: "pending" as const,
        progress: 0,
        error:
          file.size > maxObjectBytes
            ? `File exceeds maximum object size (${formatBytes(maxObjectBytes)}).`
            : undefined,
      })),
    ]);
  }

  function removeFile(id: string) {
    setFiles((prev) => prev.filter((f) => f.id !== id));
  }

  function uploadOne(item: QueuedFile, fullKey: string, metaHeaders: [string, string][]): Promise<boolean> {
    return new Promise((resolve) => {
      const xhr = new XMLHttpRequest();
      const url = `/api/s3/buckets/${encodeURIComponent(bucket.name)}/objects?key=${encodeURIComponent(fullKey)}`;
      xhr.open("PUT", url);
      xhr.setRequestHeader("Content-Type", item.file.type || "application/octet-stream");
      xhr.setRequestHeader("x-rivan-storage-class", storageClass);
      for (const [k, v] of metaHeaders) {
        xhr.setRequestHeader(`x-rivan-meta-${k}`, v);
      }

      xhr.upload.onprogress = (ev) => {
        if (!ev.lengthComputable) return;
        const pct = Math.min(100, Math.round((ev.loaded / ev.total) * 100));
        setFiles((prev) =>
          prev.map((f) => (f.id === item.id ? { ...f, status: "uploading", progress: pct } : f)),
        );
      };

      xhr.onload = () => {
        if (xhr.status >= 200 && xhr.status < 300) {
          let writtenSize = item.file.size;
          try {
            const parsed = JSON.parse(xhr.responseText) as { sizeBytes?: number };
            if (typeof parsed.sizeBytes === "number" && Number.isFinite(parsed.sizeBytes)) {
              writtenSize = parsed.sizeBytes;
            }
          } catch {
            // Fall back to File.size
          }
          setUploadedDelta((prev) => prev + writtenSize);
          setFiles((prev) =>
            prev.map((f) =>
              f.id === item.id ? { ...f, status: "succeeded", progress: 100, error: undefined } : f,
            ),
          );
          resolve(true);
          return;
        }
        let message = `Upload failed (HTTP ${xhr.status}).`;
        try {
          const parsed = JSON.parse(xhr.responseText) as { error?: string };
          if (parsed.error) message = parsed.error;
        } catch {
          // Ignore parse errors
        }
        if (xhr.status === 413 && message === `Upload failed (HTTP 413).`) {
          message = "File exceeds the object size limit or account storage quota.";
        }
        setFiles((prev) =>
          prev.map((f) => (f.id === item.id ? { ...f, status: "failed", error: message } : f)),
        );
        resolve(false);
      };

      xhr.onerror = () => {
        setFiles((prev) =>
          prev.map((f) =>
            f.id === item.id
              ? { ...f, status: "failed", error: "Network error while uploading file." }
              : f,
          ),
        );
        resolve(false);
      };

      setFiles((prev) =>
        prev.map((f) => (f.id === item.id ? { ...f, status: "uploading", progress: 0, error: undefined } : f)),
      );
      xhr.send(item.file);
    });
  }

  async function startUpload() {
    setGlobalError(null);
    const toUpload = files.filter((f) => f.status !== "succeeded");
    if (!toUpload.length) return;

    if (oversizedCount > 0) {
      setGlobalError(
        `Remove or replace files larger than ${formatBytes(maxObjectBytes)} before uploading.`,
      );
      return;
    }
    if (exceedsQuota) {
      setGlobalError(
        `Selected files (${formatBytes(pendingTotalBytes)}) exceed your remaining account quota (${formatBytes(remainingQuota)}).`,
      );
      return;
    }

    const metaHeaders: [string, string][] = [];
    for (const row of metadata) {
      const k = row.key.trim().toLowerCase();
      if (!k) continue;
      if (!/^[a-z0-9-]+$/.test(k)) {
        setGlobalError(`Metadata key "${row.key}" may only contain lowercase letters, numbers, and hyphens.`);
        return;
      }
      metaHeaders.push([k, row.value.trim()]);
    }

    setUploading(true);
    setFinished(false);
    let anySucceeded = false;
    for (const item of toUpload) {
      const fullKey = `${effectivePrefix}${item.file.name}`;
      if (await uploadOne(item, fullKey, metaHeaders)) {
        anySucceeded = true;
      }
    }
    setUploading(false);
    setFinished(true);
    if (anySucceeded) {
      router.refresh();
    }
  }

  const succeededCount = files.filter((f) => f.status === "succeeded").length;
  const failedCount = files.filter((f) => f.status === "failed").length;
  const backHref = bucketHref(bucket.name, { prefix: effectivePrefix || undefined });

  return (
    <div className="max-w-5xl space-y-5 px-4 pb-10 pt-3 sm:px-6">
      <div className="flex flex-wrap items-center gap-3">
        <div>
          <h1 className="text-2xl font-bold">Upload</h1>
          <p className="mt-0.5 text-sm text-[#414d5c]">
            Add files to upload to <b>s3://{bucket.name}/{effectivePrefix}</b>
          </p>
        </div>
        <Link href={backHref} className={`${btn} ml-auto`}>
          Back to folder
        </Link>
      </div>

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
                : `Upload finished: ${succeededCount} succeeded, ${failedCount} failed`}
            </p>
            <p className="text-xs">
              {failedCount === 0
                ? "All files were written to Amazon S3."
                : "Review the failed files below and retry if needed."}
            </p>
          </div>
          <Link href={backHref} className={btnPrimary}>
            Return to folder
          </Link>
        </div>
      )}

      {/* Files drop zone + list */}
      <Panel
        title="Files"
        count={`(${files.length})`}
        actions={
          <>
            <button
              type="button"
              className={btn}
              disabled={uploading}
              onClick={() => inputRef.current?.click()}
            >
              <FileUp size={15} aria-hidden /> Add files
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
          ref={inputRef}
          type="file"
          multiple
          className="sr-only"
          aria-label="Choose files to upload"
          onChange={(e) => {
            if (e.target.files) addFiles(e.target.files);
            e.target.value = "";
          }}
        />

        <div
          role="button"
          tabIndex={0}
          aria-label="Drop files here or press Enter to choose files"
          onClick={() => !uploading && inputRef.current?.click()}
          onKeyDown={(e) => {
            if ((e.key === "Enter" || e.key === " ") && !uploading) {
              e.preventDefault();
              inputRef.current?.click();
            }
          }}
          onDragOver={(e) => {
            e.preventDefault();
            if (!uploading) setDragging(true);
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={(e) => {
            e.preventDefault();
            setDragging(false);
            if (!uploading && e.dataTransfer.files?.length) {
              addFiles(e.dataTransfer.files);
            }
          }}
          className={`mt-1 flex cursor-pointer flex-col items-center justify-center rounded-xl border-2 border-dashed px-4 py-8 text-center transition focus:outline-none focus:ring-2 focus:ring-link ${
            dragging
              ? "border-link bg-[#f0f7ff]"
              : "border-[#b4b4bb] bg-[#f9f9fa] hover:border-link hover:bg-[#f0f7ff]/50"
          }`}
        >
          <UploadCloud size={32} className="text-link" aria-hidden />
          <p className="mt-2 text-sm font-bold text-[#0f141a]">
            Drag and drop files here, or click to browse
          </p>
          <p className="mt-1 text-xs text-muted">
            Max per object: {formatBytes(maxObjectBytes)} · Remaining account quota: {formatBytes(remainingQuota)} of{" "}
            {formatBytes(quotaBytes)} ({formatBytes(effectiveUsedBytes)} used)
          </p>
        </div>

        {(oversizedCount > 0 || exceedsQuota) && (
          <div
            role="alert"
            className="mt-3 rounded-lg border border-[#db0000] bg-[#fff7f7] px-3.5 py-2.5 text-xs text-[#db0000]"
          >
            {oversizedCount > 0 && (
              <p>
                {oversizedCount} {oversizedCount === 1 ? "file exceeds" : "files exceed"} the{" "}
                {formatBytes(maxObjectBytes)} per-object limit.
              </p>
            )}
            {exceedsQuota && (
              <p>
                Total upload size ({formatBytes(pendingTotalBytes)}) exceeds remaining account quota (
                {formatBytes(remainingQuota)}).
              </p>
            )}
          </div>
        )}

        {files.length > 0 && (
          <div className="mt-4 overflow-x-auto">
            <table className="w-full min-w-[640px] text-sm">
              <thead>
                <tr className="border-b border-[#c6c6cd] text-left">
                  <th className="py-2 pr-3 font-bold">Name</th>
                  <th className="py-2 pr-3 font-bold">Type</th>
                  <th className="py-2 pr-3 font-bold">Size</th>
                  <th className="w-56 py-2 pr-3 font-bold">Status</th>
                  <th className="w-16 py-2 text-right font-bold">Action</th>
                </tr>
              </thead>
              <tbody>
                {files.map((item) => (
                  <tr key={item.id} className="border-b border-line last:border-0">
                    <td className="py-2.5 pr-3">
                      <div className="font-medium text-[#0f141a] break-all">{item.file.name}</div>
                      <div className="font-mono text-xs text-muted break-all">
                        {effectivePrefix}
                        {item.file.name}
                      </div>
                      {item.error && <p className="mt-0.5 text-xs text-[#db0000]">{item.error}</p>}
                    </td>
                    <td className="whitespace-nowrap py-2.5 pr-3 text-muted">
                      {objectTypeLabel(item.file.name, item.file.type)}
                    </td>
                    <td className="whitespace-nowrap py-2.5 pr-3">{formatBytes(item.file.size)}</td>
                    <td className="py-2.5 pr-3">
                      {item.status === "pending" && (
                        <span className="text-xs text-muted">Ready to upload</span>
                      )}
                      {item.status === "uploading" && (
                        <div>
                          <div className="flex justify-between text-xs">
                            <span className="font-medium text-link">Uploading…</span>
                            <span>{item.progress}%</span>
                          </div>
                          <div
                            role="progressbar"
                            aria-label={`Upload progress for ${item.file.name}`}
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
                        </span>
                      )}
                      {item.status === "failed" && (
                        <span className="inline-flex items-center gap-1 text-xs font-bold text-[#db0000]">
                          <XCircle size={14} aria-hidden /> Failed
                        </span>
                      )}
                    </td>
                    <td className="py-2.5 text-right">
                      <button
                        type="button"
                        disabled={uploading || item.status === "succeeded"}
                        onClick={() => removeFile(item.id)}
                        aria-label={`Remove ${item.file.name}`}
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

      {/* Destination & Properties */}
      <Panel title="Destination & properties">
        <div className="grid gap-5 md:grid-cols-2">
          <div>
            <label htmlFor="upload-prefix" className="block text-sm font-bold">
              Destination prefix <span className="font-normal italic text-muted">- optional</span>
            </label>
            <p className="mt-0.5 text-xs text-muted">
              Leave blank to upload to the bucket root, or enter a folder path like <code>logs/2026/</code>.
            </p>
            <input
              id="upload-prefix"
              type="text"
              disabled={uploading}
              placeholder="folder/subfolder/"
              className={`${field} mt-1.5`}
              value={prefix}
              onChange={(e) => setPrefix(e.target.value)}
            />
          </div>

          <div>
            <label htmlFor="upload-storage-class" className="block text-sm font-bold">
              Storage class
            </label>
            <p className="mt-0.5 text-xs text-muted">
              Choose the storage tier for all uploaded objects in this batch.
            </p>
            <select
              id="upload-storage-class"
              disabled={uploading}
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
          </div>
        </div>

        <div className="mt-5 border-t border-line pt-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-bold">
                User-defined metadata <span className="font-normal italic text-muted">- optional</span>
              </h3>
              <p className="text-xs text-muted">
                Sent as <code>x-rivan-meta-&lt;key&gt;</code> headers on each uploaded object.
              </p>
            </div>
            <button
              type="button"
              className={btn}
              disabled={uploading || metadata.length >= 20}
              onClick={() => setMetadata((m) => [...m, { key: "", value: "" }])}
            >
              Add metadata
            </button>
          </div>
          {metadata.length > 0 && (
            <div className="mt-3 space-y-2">
              {metadata.map((m, i) => (
                <div key={i} className="flex flex-wrap items-center gap-2">
                  <div className="flex min-w-[180px] flex-1 items-center gap-1">
                    <span className="whitespace-nowrap font-mono text-xs text-muted">x-rivan-meta-</span>
                    <input
                      aria-label={`Metadata ${i + 1} key`}
                      className={`${field} min-w-0 flex-1`}
                      placeholder="author"
                      disabled={uploading}
                      value={m.key}
                      onChange={(e) =>
                        setMetadata((rows) =>
                          rows.map((r, j) => (j === i ? { ...r, key: e.target.value } : r)),
                        )
                      }
                    />
                  </div>
                  <input
                    aria-label={`Metadata ${i + 1} value`}
                    className={`${field} min-w-[160px] flex-1`}
                    placeholder="Value"
                    disabled={uploading}
                    value={m.value}
                    onChange={(e) =>
                      setMetadata((rows) =>
                        rows.map((r, j) => (j === i ? { ...r, value: e.target.value } : r)),
                      )
                    }
                  />
                  <button
                    type="button"
                    className={btn}
                    disabled={uploading}
                    onClick={() => setMetadata((rows) => rows.filter((_, j) => j !== i))}
                  >
                    Remove
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>
      </Panel>

      <div className="flex flex-wrap justify-end gap-2">
        <Link href={backHref} className={`${btn} border-transparent`}>
          Cancel
        </Link>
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
