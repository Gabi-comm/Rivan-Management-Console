"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import type {
  BucketOp,
  BucketView,
  EncryptionConfig,
  IntelligentTieringConfig,
  LoggingConfig,
} from "@/lib/s3-types";
import type { Tag } from "@/lib/vpc-plan";
import { ErrorAlert, Modal, send } from "@/components/vpc/ui";
import { btn, btnPrimary, field } from "@/components/vpc/styles";
import { EncryptionEditor, S3TagEditor } from "./S3Ui";

export function EditVersioningModal({ bucket, onClose }: { bucket: BucketView; onClose: () => void }) {
  const router = useRouter();
  const isUnversioned = bucket.versioning === "Unversioned";
  const locked = bucket.objectLock.enabled;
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
        <label className={`flex items-center gap-2 ${isUnversioned || locked ? "text-muted" : "cursor-pointer"}`}>
          <input
            type="radio"
            name="b-versioning"
            disabled={isUnversioned || locked}
            checked={status === "Suspended"}
            onChange={() => setStatus("Suspended")}
          />
          Suspend{" "}
          {locked ? (
            <span className="text-xs">(cannot suspend while Object Lock is enabled)</span>
          ) : isUnversioned ? (
            <span className="text-xs">(enable versioning first)</span>
          ) : null}
        </label>
      </fieldset>
      <p className="mt-4 text-xs text-muted">MFA delete: Disabled (not supported in lab environments).</p>
    </Modal>
  );
}

export function EditBucketTagsModal({ bucket, onClose }: { bucket: BucketView; onClose: () => void }) {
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

export function EditEncryptionModal({ bucket, onClose }: { bucket: BucketView; onClose: () => void }) {
  const router = useRouter();
  const [enc, setEnc] = useState<EncryptionConfig>({ ...bucket.encryption });
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function save() {
    setBusy(true);
    setError(null);
    const body: BucketOp = { op: "encryption", encryption: enc };
    const res = await send(`/api/s3/buckets/${encodeURIComponent(bucket.name)}`, "PATCH", body);
    setBusy(false);
    if (!res.ok) {
      setError(res.error ?? "Couldn't update default encryption.");
      return;
    }
    router.refresh();
    onClose();
  }

  return (
    <Modal
      title="Edit default encryption"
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
      <EncryptionEditor
        value={enc}
        onChange={setEnc}
        region={bucket.region}
        accountId={bucket.ownerId}
        namePrefix="edit-bucket-enc"
      />
    </Modal>
  );
}

export function EditIntelligentTieringModal({
  bucket,
  initial,
  onClose,
}: {
  bucket: BucketView;
  initial: IntelligentTieringConfig | null;
  onClose: () => void;
}) {
  const router = useRouter();
  const [id, setId] = useState(initial?.id ?? "");
  const [enabled, setEnabled] = useState(initial?.enabled ?? true);
  const [prefix, setPrefix] = useState(initial?.filter.prefix ?? "");
  const [tags, setTags] = useState<Tag[]>(initial?.filter.tags.map((t) => ({ ...t })) ?? []);
  const [useArchive, setUseArchive] = useState(
    initial?.archiveAccessDays !== null && initial?.archiveAccessDays !== undefined,
  );
  const [archiveDays, setArchiveDays] = useState(String(initial?.archiveAccessDays ?? 90));
  const [useDeep, setUseDeep] = useState(
    initial?.deepArchiveAccessDays !== null && initial?.deepArchiveAccessDays !== undefined,
  );
  const [deepDays, setDeepDays] = useState(String(initial?.deepArchiveAccessDays ?? 180));
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function save() {
    setError(null);
    const trimmedId = id.trim();
    if (!trimmedId) {
      setError("Enter a configuration name.");
      return;
    }
    if (bucket.intelligentTiering.some((c) => c.id === trimmedId && c.id !== initial?.id)) {
      setError(`A configuration named "${trimmedId}" already exists.`);
      return;
    }
    if (!useArchive && !useDeep) {
      setError("Enable at least one archive tier (Archive Access or Deep Archive Access).");
      return;
    }
    const aDays = useArchive ? Number(archiveDays) : null;
    const dDays = useDeep ? Number(deepDays) : null;
    if (aDays !== null && (!Number.isInteger(aDays) || aDays < 90 || aDays > 730)) {
      setError("Archive Access tier days must be between 90 and 730.");
      return;
    }
    if (dDays !== null && (!Number.isInteger(dDays) || dDays < 180 || dDays > 730)) {
      setError("Deep Archive Access tier days must be between 180 and 730.");
      return;
    }
    if (aDays !== null && dDays !== null && dDays <= aDays) {
      setError("Deep Archive Access days must be greater than Archive Access days.");
      return;
    }

    const nextItem: IntelligentTieringConfig = {
      id: trimmedId,
      enabled,
      filter: {
        prefix: prefix.trim(),
        tags: tags.filter((t) => t.key.trim() !== ""),
      },
      archiveAccessDays: aDays,
      deepArchiveAccessDays: dDays,
    };
    const nextList = initial
      ? bucket.intelligentTiering.map((c) => (c.id === initial.id ? nextItem : c))
      : [...bucket.intelligentTiering, nextItem];

    setBusy(true);
    const res = await send(`/api/s3/buckets/${encodeURIComponent(bucket.name)}`, "PATCH", {
      op: "intelligent-tiering",
      configs: nextList,
    } satisfies BucketOp);
    setBusy(false);
    if (!res.ok) {
      setError(res.error ?? "Couldn't save Intelligent-Tiering configuration.");
      return;
    }
    router.refresh();
    onClose();
  }

  return (
    <Modal
      title={
        initial
          ? `Edit Intelligent-Tiering configuration: ${initial.id}`
          : "Create Intelligent-Tiering archive configuration"
      }
      onClose={onClose}
      wide
      footer={
        <>
          <button type="button" className={btn} onClick={onClose}>
            Cancel
          </button>
          <button type="button" className={btnPrimary} disabled={busy} onClick={save}>
            {busy ? "Saving…" : initial ? "Save changes" : "Create"}
          </button>
        </>
      }
    >
      <ErrorAlert message={error} />
      <div className="space-y-4">
        <label className="block text-sm font-bold">
          Configuration name
          <input
            className={`${field} mt-1 font-normal`}
            value={id}
            placeholder="archive-cold-data"
            onChange={(e) => setId(e.target.value)}
          />
        </label>

        <label className="flex cursor-pointer items-center gap-2 text-sm font-bold">
          <input type="checkbox" checked={enabled} onChange={(e) => setEnabled(e.target.checked)} />
          Status: Enabled
        </label>

        <label className="block text-sm font-bold">
          Prefix filter <span className="font-normal italic text-muted">- optional</span>
          <input
            className={`${field} mt-1 font-normal`}
            value={prefix}
            placeholder="analytics/"
            onChange={(e) => setPrefix(e.target.value)}
          />
        </label>

        <div>
          <div className="text-sm font-bold">Object tags filter - optional</div>
          <div className="mt-1.5">
            <S3TagEditor tags={tags} onChange={setTags} max={10} />
          </div>
        </div>

        <fieldset className="space-y-3 rounded-xl border border-line bg-[#f9f9fa] p-3.5 text-sm">
          <legend className="px-1 font-bold">Archive rule actions</legend>
          <div>
            <label className="flex cursor-pointer items-center gap-2 font-medium">
              <input type="checkbox" checked={useArchive} onChange={(e) => setUseArchive(e.target.checked)} />
              Archive Access tier
            </label>
            {useArchive && (
              <label className="ml-6 mt-2 flex items-center gap-2 text-xs text-[#414d5c]">
                Days until transition (90–730):
                <input
                  type="number"
                  min={90}
                  max={730}
                  className={`${field} w-28`}
                  value={archiveDays}
                  onChange={(e) => setArchiveDays(e.target.value)}
                />
              </label>
            )}
          </div>
          <div>
            <label className="flex cursor-pointer items-center gap-2 font-medium">
              <input type="checkbox" checked={useDeep} onChange={(e) => setUseDeep(e.target.checked)} />
              Deep Archive Access tier
            </label>
            {useDeep && (
              <label className="ml-6 mt-2 flex items-center gap-2 text-xs text-[#414d5c]">
                Days until transition (180–730):
                <input
                  type="number"
                  min={180}
                  max={730}
                  className={`${field} w-28`}
                  value={deepDays}
                  onChange={(e) => setDeepDays(e.target.value)}
                />
              </label>
            )}
          </div>
        </fieldset>
      </div>
    </Modal>
  );
}

export function EditLoggingModal({
  bucket,
  buckets,
  onClose,
}: {
  bucket: BucketView;
  buckets: { name: string; region: string }[];
  onClose: () => void;
}) {
  const router = useRouter();
  const eligible = buckets.filter((b) => b.region === bucket.region && b.name !== bucket.name);
  const [enabled, setEnabled] = useState(!!bucket.logging);
  const [targetBucket, setTargetBucket] = useState(bucket.logging?.targetBucket ?? eligible[0]?.name ?? "");
  const [targetPrefix, setTargetPrefix] = useState(bucket.logging?.targetPrefix ?? `logs/${bucket.name}/`);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function save() {
    setError(null);
    if (enabled && !targetBucket) {
      setError("Choose a destination bucket in the same AWS Region.");
      return;
    }
    const logging: LoggingConfig = enabled ? { targetBucket, targetPrefix: targetPrefix.trim() } : null;
    setBusy(true);
    const res = await send(`/api/s3/buckets/${encodeURIComponent(bucket.name)}`, "PATCH", {
      op: "logging",
      logging,
    } satisfies BucketOp);
    setBusy(false);
    if (!res.ok) {
      setError(res.error ?? "Couldn't update server access logging.");
      return;
    }
    router.refresh();
    onClose();
  }

  return (
    <Modal
      title="Edit server access logging"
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
        <legend className="font-bold">Server access logging</legend>
        <div className="flex gap-6">
          <label className="flex cursor-pointer items-center gap-2">
            <input type="radio" name="logging-on" checked={!enabled} onChange={() => setEnabled(false)} />
            Disable
          </label>
          <label className="flex cursor-pointer items-center gap-2">
            <input type="radio" name="logging-on" checked={enabled} onChange={() => setEnabled(true)} />
            Enable
          </label>
        </div>
      </fieldset>
      {enabled && (
        <div className="mt-4 space-y-4">
          <label className="block text-sm font-bold">
            Destination bucket (same Region: {bucket.region})
            {eligible.length === 0 ? (
              <p className="mt-1 text-xs font-normal text-[#b80000]">
                No other buckets exist in {bucket.region}. Create another bucket in this Region to receive access logs.
              </p>
            ) : (
              <select
                className={`${field} mt-1 font-normal`}
                value={targetBucket}
                onChange={(e) => setTargetBucket(e.target.value)}
              >
                {eligible.map((b) => (
                  <option key={b.name} value={b.name}>
                    {b.name}
                  </option>
                ))}
              </select>
            )}
          </label>
          <label className="block text-sm font-bold">
            Target prefix <span className="font-normal italic text-muted">- optional</span>
            <input
              className={`${field} mt-1 font-normal`}
              value={targetPrefix}
              placeholder="access-logs/"
              onChange={(e) => setTargetPrefix(e.target.value)}
            />
          </label>
        </div>
      )}
    </Modal>
  );
}
