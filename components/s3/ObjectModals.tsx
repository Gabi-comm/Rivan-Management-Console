"use client";

import { useState } from "react";
import { AlertTriangle, ExternalLink } from "lucide-react";
import type {
  DeleteObjectsInput,
  DeleteObjectsResult,
  ObjectOp,
  PresignInput,
  PresignResult,
  StorageClass,
} from "@/lib/s3-types";
import type { Tag } from "@/lib/vpc-plan";
import { CopyButton, ErrorAlert, Modal, send } from "@/components/vpc/ui";
import { btn, btnPrimary, field, fieldError } from "@/components/vpc/styles";
import { S3TagEditor } from "./S3Ui";
import { dash, STORAGE_CLASSES, when } from "./format";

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
        setError(data.error ?? "Couldn't create the folder.");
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
      <p className="mt-2 font-mono text-xs text-muted break-all">
        Destination: s3://{bucket}/{fullKey || `${prefix}<folder>/`}
      </p>
    </Modal>
  );
}

export function DeleteObjectsModal({
  bucket,
  items,
  permanent,
  onClose,
  onDeleted,
}: {
  bucket: string;
  items: DeleteTarget[];
  /** True when unversioned or deleting explicit versionIds (requires typing "permanently delete"). */
  permanent: boolean;
  onClose: () => void;
  onDeleted: () => void;
}) {
  const [confirm, setConfirm] = useState("");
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
    };
    const res = await send(`/api/s3/buckets/${encodeURIComponent(bucket)}/objects`, "DELETE", body);
    setBusy(false);
    if (!res.ok) {
      setError(res.error ?? "Couldn't delete the selected objects.");
      return;
    }
    const result = res as unknown as DeleteObjectsResult;
    if (result.errors?.length) {
      setItemErrors(result.errors);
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
    const res = await send("/api/s3/presign", "POST", body);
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
    result && typeof window !== "undefined" && result.url.startsWith("/")
      ? `${window.location.origin}${result.url}`
      : result?.url ?? "";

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
        <div className="text-xs text-muted pb-2">Up to 7 days (168 hours) · Method: GET</div>
      </div>

      {result && (
        <div className="mt-4 rounded-xl border border-line bg-[#f9f9fa] p-3.5">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <span className="font-bold text-[#0f141a]">Presigned URL</span>
            <span className="text-muted">Expires {when(result.expiresAt)}</span>
          </div>
          <div className="mt-2 flex items-start gap-2 rounded-lg border border-line bg-white p-2.5 font-mono text-xs break-all">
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
  buckets,
  onClose,
  onCopied,
}: {
  sourceBucket: string;
  objectKey: string;
  versionId?: string | null;
  buckets: { name: string; region: string }[];
  onClose: () => void;
  onCopied: () => void;
}) {
  const [targetBucket, setTargetBucket] = useState(sourceBucket);
  const [targetKey, setTargetKey] = useState(objectKey);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit() {
    if (!targetBucket || !targetKey.trim()) {
      setError("Choose a destination bucket and key.");
      return;
    }
    setBusy(true);
    setError(null);
    const body: ObjectOp = {
      op: "copy",
      key: objectKey,
      ...(versionId !== undefined ? { versionId } : {}),
      targetBucket,
      targetKey: targetKey.trim().replace(/^\/+/, ""),
    };
    const res = await send(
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
      <div className="mt-4 space-y-4">
        <label className="block text-sm font-bold">
          Destination bucket
          <select
            className={`${field} mt-1 font-normal`}
            value={targetBucket}
            onChange={(e) => setTargetBucket(e.target.value)}
          >
            {buckets.map((b) => (
              <option key={b.name} value={b.name}>
                {b.name} ({b.region})
              </option>
            ))}
          </select>
        </label>
        <label className="block text-sm font-bold">
          Destination key (prefix + file name)
          <input
            className={`${field} mt-1 font-normal`}
            value={targetKey}
            onChange={(e) => setTargetKey(e.target.value)}
            placeholder="archive/file.txt"
          />
        </label>
      </div>
    </Modal>
  );
}

export function EditStorageClassModal({
  bucket,
  objectKey,
  current,
  onClose,
  onSaved,
}: {
  bucket: string;
  objectKey: string;
  current: StorageClass;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [storageClass, setStorageClass] = useState<StorageClass>(current);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit() {
    setBusy(true);
    setError(null);
    const body: ObjectOp = { op: "storage-class", key: objectKey, storageClass };
    const res = await send(`/api/s3/buckets/${encodeURIComponent(bucket)}/object-op`, "POST", body);
    setBusy(false);
    if (!res.ok) {
      setError(res.error ?? "Couldn't update storage class.");
      return;
    }
    onSaved();
    onClose();
  }

  return (
    <Modal
      title="Edit storage class"
      onClose={onClose}
      footer={
        <>
          <button type="button" className={btn} onClick={onClose}>
            Cancel
          </button>
          <button type="button" className={btnPrimary} disabled={busy} onClick={submit}>
            {busy ? "Saving…" : "Save changes"}
          </button>
        </>
      }
    >
      <ErrorAlert message={error} />
      <p className="text-sm text-[#414d5c]">
        Update the storage class for the latest version of <code className="break-all">{objectKey}</code>.
      </p>
      <fieldset className="mt-4 space-y-2">
        <legend className="sr-only">Storage class</legend>
        {STORAGE_CLASSES.map((sc) => (
          <label
            key={sc.value}
            className={`flex cursor-pointer items-start gap-2.5 rounded-xl border p-3 text-sm ${
              storageClass === sc.value ? "border-link bg-[#f0f7ff]" : "border-line hover:bg-[#f9f9fa]"
            }`}
          >
            <input
              type="radio"
              name="edit-storage-class"
              className="mt-0.5"
              checked={storageClass === sc.value}
              onChange={() => setStorageClass(sc.value)}
            />
            <span>
              <span className="font-bold">{sc.label}</span>
              <span className="mt-0.5 block text-xs text-[#414d5c]">{sc.description}</span>
            </span>
          </label>
        ))}
      </fieldset>
    </Modal>
  );
}

export function EditObjectTagsModal({
  bucket,
  objectKey,
  versionId,
  currentTags,
  onClose,
  onSaved,
}: {
  bucket: string;
  objectKey: string;
  versionId?: string | null;
  currentTags: Tag[];
  onClose: () => void;
  onSaved: () => void;
}) {
  const [tags, setTags] = useState<Tag[]>(currentTags.map((t) => ({ ...t })));
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit() {
    setBusy(true);
    setError(null);
    setErrors({});
    const body: ObjectOp = {
      op: "tags",
      key: objectKey,
      ...(versionId !== undefined ? { versionId } : {}),
      tags: tags.filter((t) => t.key.trim() !== "" || t.value.trim() !== ""),
    };
    const res = await send(`/api/s3/buckets/${encodeURIComponent(bucket)}/object-op`, "POST", body);
    setBusy(false);
    if (!res.ok) {
      setErrors(res.errors ?? {});
      setError(res.error ?? "Couldn't save tags.");
      return;
    }
    onSaved();
    onClose();
  }

  return (
    <Modal
      title="Edit object tags"
      onClose={onClose}
      wide
      footer={
        <>
          <button type="button" className={btn} onClick={onClose}>
            Cancel
          </button>
          <button type="button" className={btnPrimary} disabled={busy} onClick={submit}>
            {busy ? "Saving…" : "Save changes"}
          </button>
        </>
      }
    >
      <ErrorAlert message={error} />
      <p className="mb-3 text-sm text-[#414d5c]">
        Tags for <code className="break-all">{objectKey}</code>
        {versionId !== undefined && (
          <>
            {" "}
            (version <code className="font-mono">{versionId ?? "null"}</code>)
          </>
        )}
        .
      </p>
      <S3TagEditor tags={tags} onChange={setTags} errors={errors} max={10} />
    </Modal>
  );
}
