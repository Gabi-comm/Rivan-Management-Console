"use client";

import { useState } from "react";
import type { EncryptionConfig, ObjectOp, ObjectView, StorageClass } from "@/lib/s3-types";
import type { Tag } from "@/lib/vpc-plan";
import { ErrorAlert, Modal } from "@/components/vpc/ui";
import { btn, btnPrimary } from "@/components/vpc/styles";
import {
  buildMetadataPayload,
  EncryptionEditor,
  MetadataRowsEditor,
  S3TagEditor,
  StorageClassTable,
  type MetadataRow,
} from "./S3Ui";
import { findSystemMetadataValue, normalizeSystemMetadata, s3Send } from "./format";

export {
  EditObjectAclModal,
  EditObjectLegalHoldModal,
  EditObjectRetentionModal,
  InitiateRestoreModal,
  MakePublicAclModal,
} from "./ObjectLockRestoreModals";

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
    const res = await s3Send(`/api/s3/buckets/${encodeURIComponent(bucket)}/object-op`, "POST", body);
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
        Update the storage class for the latest version of <code className="break-all">{objectKey}</code>.
      </p>
      <StorageClassTable value={storageClass} onChange={setStorageClass} name="edit-object-sc" />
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
    const res = await s3Send(`/api/s3/buckets/${encodeURIComponent(bucket)}/object-op`, "POST", body);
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

export function EditObjectEncryptionModal({
  bucket,
  region,
  accountId,
  objectKey,
  current,
  onClose,
  onSaved,
}: {
  bucket: string;
  region: string;
  accountId: string;
  objectKey: string;
  current: EncryptionConfig;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [enc, setEnc] = useState<EncryptionConfig>({ ...current });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit() {
    setBusy(true);
    setError(null);
    const body: ObjectOp = { op: "encryption", key: objectKey, encryption: enc };
    const res = await s3Send(`/api/s3/buckets/${encodeURIComponent(bucket)}/object-op`, "POST", body);
    setBusy(false);
    if (!res.ok) {
      setError(res.error ?? "Couldn't update server-side encryption.");
      return;
    }
    onSaved();
    onClose();
  }

  return (
    <Modal
      title="Edit server-side encryption"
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
      <p className="mb-3 text-xs text-[#414d5c]">
        Editing server-side encryption rewrites <code className="break-all">{objectKey}</code> (creating a new version
        if versioning is enabled).
      </p>
      <EncryptionEditor
        value={enc}
        onChange={setEnc}
        region={region}
        accountId={accountId}
        namePrefix="edit-obj-enc"
      />
    </Modal>
  );
}

export function EditObjectMetadataModal({
  bucket,
  obj,
  onClose,
  onSaved,
}: {
  bucket: string;
  obj: ObjectView;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [rows, setRows] = useState<MetadataRow[]>(() => {
    const ct = findSystemMetadataValue(obj.systemMetadata, "Content-Type") ?? obj.contentType;
    const sys: MetadataRow[] = [
      { kind: "system", key: "Content-Type", value: ct },
      ...normalizeSystemMetadata(obj.systemMetadata)
        .filter(([k]) => k.toLowerCase() !== "content-type")
        .map(([key, value]) => ({ kind: "system" as const, key, value })),
    ];
    const usr: MetadataRow[] = Object.entries(obj.metadata ?? {}).map(([key, value]) => ({
      kind: "user" as const,
      key,
      value,
    }));
    return [...sys, ...usr];
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit() {
    setError(null);
    const built = buildMetadataPayload(rows);
    if ("error" in built) {
      setError(built.error);
      return;
    }

    setBusy(true);
    const body: ObjectOp = {
      op: "metadata",
      key: obj.key,
      metadata: built.metadata,
      systemMetadata: built.systemMetadata,
    };
    const res = await s3Send(`/api/s3/buckets/${encodeURIComponent(bucket)}/object-op`, "POST", body);
    setBusy(false);
    if (!res.ok) {
      setError(res.error ?? "Couldn't save metadata.");
      return;
    }
    onSaved();
    onClose();
  }

  return (
    <Modal
      title="Edit metadata"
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
      <p className="mb-3 text-xs text-[#414d5c]">
        Editing metadata creates a new copy of <code className="break-all">{obj.key}</code> (new version if versioning
        is enabled).
      </p>

      <MetadataRowsEditor rows={rows} onChange={setRows} disabled={busy} />
    </Modal>
  );
}
