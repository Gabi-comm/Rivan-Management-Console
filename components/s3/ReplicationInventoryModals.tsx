"use client";

import { useState } from "react";
import type {
  InventoryConfig,
  InventoryField,
  ReplicationRule,
  StorageClass,
} from "@/lib/s3-types";
import type { Tag } from "@/lib/vpc-plan";
import { ErrorAlert, Modal } from "@/components/vpc/ui";
import { btn, btnPrimary, field } from "@/components/vpc/styles";
import { S3TagEditor } from "./S3Ui";
import { STORAGE_CLASSES } from "./format";

export function ReplicationRuleModal({
  sourceBucket,
  sourceAccountId,
  buckets,
  initial,
  existingRules,
  busy,
  onClose,
  onSave,
}: {
  sourceBucket: string;
  sourceAccountId: string;
  buckets: { name: string; region: string }[];
  initial: ReplicationRule | null;
  existingRules: ReplicationRule[];
  busy: boolean;
  onClose: () => void;
  onSave: (rule: ReplicationRule) => Promise<string | null>;
}) {
  const ownBuckets = buckets.filter((b) => b.name !== sourceBucket);
  const initialCrossAccount = initial ? initial.destinationAccountId !== sourceAccountId && initial.destinationAccountId !== "" : false;

  const nextDefaultPriority = Math.max(0, ...existingRules.map((r) => r.priority)) + 1;
  const [id, setId] = useState(initial?.id ?? "");
  const [enabled, setEnabled] = useState(initial?.enabled ?? true);
  const [priority, setPriority] = useState(String(initial?.priority ?? nextDefaultPriority));
  const [scope, setScope] = useState<"all" | "filter">(
    initial && (initial.filter.prefix || initial.filter.tags.length > 0) ? "filter" : "all",
  );
  const [prefix, setPrefix] = useState(initial?.filter.prefix ?? "");
  const [tags, setTags] = useState<Tag[]>(initial?.filter.tags.map((t) => ({ ...t })) ?? []);
  const [destMode, setDestMode] = useState<"same" | "other">(initialCrossAccount ? "other" : "same");
  const [destBucketOwn, setDestBucketOwn] = useState(
    !initialCrossAccount ? (initial?.destinationBucket ?? ownBuckets[0]?.name ?? "") : ownBuckets[0]?.name ?? "",
  );
  const [destBucketOther, setDestBucketOther] = useState(initialCrossAccount ? (initial?.destinationBucket ?? "") : "");
  const [destAccountId, setDestAccountId] = useState(
    initialCrossAccount ? (initial?.destinationAccountId ?? "") : sourceAccountId,
  );
  const [changeStorageClass, setChangeStorageClass] = useState(!!initial?.storageClass);
  const [storageClass, setStorageClass] = useState<StorageClass>(initial?.storageClass ?? "STANDARD_IA");
  const [rtc, setRtc] = useState(initial?.rtc ?? false);
  const [replicateDeleteMarkers, setReplicateDeleteMarkers] = useState(initial?.replicateDeleteMarkers ?? false);
  const [ownerOverride, setOwnerOverride] = useState(initial?.ownerOverride ?? false);
  const [localError, setLocalError] = useState<string | null>(null);

  async function handleSave() {
    setLocalError(null);
    const trimmedId = id.trim();
    if (!trimmedId) {
      setLocalError("Enter a replication rule name.");
      return;
    }
    if (existingRules.some((r) => r.id === trimmedId && r.id !== initial?.id)) {
      setLocalError(`A replication rule named "${trimmedId}" already exists.`);
      return;
    }
    const prio = Number(priority);
    if (!Number.isInteger(prio) || prio < 1) {
      setLocalError("Priority must be a positive integer.");
      return;
    }
    if (existingRules.some((r) => r.priority === prio && r.id !== initial?.id)) {
      setLocalError(`Another replication rule already uses priority ${prio}. Priorities must be unique.`);
      return;
    }
    const destinationBucket = (destMode === "same" ? destBucketOwn : destBucketOther).trim();
    if (!destinationBucket) {
      setLocalError("Choose or enter a destination bucket.");
      return;
    }
    if (destinationBucket === sourceBucket) {
      setLocalError("Destination bucket cannot be the same as the source bucket.");
      return;
    }

    const rule: ReplicationRule = {
      id: trimmedId,
      priority: prio,
      enabled,
      filter:
        scope === "filter"
          ? { prefix: prefix.trim(), tags: tags.filter((t) => t.key.trim() !== "") }
          : { prefix: "", tags: [] },
      destinationBucket,
      destinationAccountId: destMode === "other" ? destAccountId.trim() : sourceAccountId,
      storageClass: changeStorageClass ? storageClass : null,
      replicateDeleteMarkers,
      ownerOverride: destMode === "other" ? ownerOverride : false,
      rtc,
    };

    const err = await onSave(rule);
    if (err) setLocalError(err);
  }

  return (
    <Modal
      title={initial ? `Edit replication rule: ${initial.id}` : "Create replication rule"}
      onClose={onClose}
      wide
      footer={
        <>
          <button type="button" className={btn} onClick={onClose}>
            Cancel
          </button>
          <button type="button" className={btnPrimary} disabled={busy} onClick={handleSave}>
            {busy ? "Saving…" : "Save"}
          </button>
        </>
      }
    >
      <ErrorAlert message={localError} />
      <div className="space-y-4 text-sm">
        <div className="grid gap-3 sm:grid-cols-3">
          <label className="block font-bold sm:col-span-2">
            Replication rule name
            <input
              className={`${field} mt-1 font-normal`}
              value={id}
              placeholder="replicate-to-dr"
              onChange={(e) => setId(e.target.value)}
            />
          </label>
          <label className="block font-bold">
            Priority
            <input
              type="number"
              min={1}
              className={`${field} mt-1 font-normal`}
              value={priority}
              onChange={(e) => setPriority(e.target.value)}
            />
          </label>
        </div>

        <label className="flex cursor-pointer items-center gap-2 font-bold">
          <input type="checkbox" checked={enabled} onChange={(e) => setEnabled(e.target.checked)} />
          Status: Enabled
        </label>

        {/* Source scope */}
        <fieldset className="space-y-2.5 rounded-xl border border-line bg-[#f9f9fa] p-3.5">
          <legend className="px-1 font-bold">Source bucket scope</legend>
          <label className="flex cursor-pointer items-center gap-2">
            <input type="radio" name="rep-scope" checked={scope === "all"} onChange={() => setScope("all")} />
            Apply to all objects in the bucket
          </label>
          <label className="flex cursor-pointer items-center gap-2">
            <input type="radio" name="rep-scope" checked={scope === "filter"} onChange={() => setScope("filter")} />
            Limit the scope of this rule using one or more filters
          </label>
          {scope === "filter" && (
            <div className="space-y-3 border-t border-line pt-2.5">
              <label className="block text-xs font-bold">
                Prefix <span className="font-normal italic text-muted">- optional</span>
                <input
                  className={`${field} mt-1 font-normal`}
                  value={prefix}
                  placeholder="critical/"
                  onChange={(e) => setPrefix(e.target.value)}
                />
              </label>
              <div>
                <div className="text-xs font-bold">Tags - optional</div>
                <div className="mt-1">
                  <S3TagEditor tags={tags} onChange={setTags} max={10} />
                </div>
              </div>
            </div>
          )}
        </fieldset>

        {/* Destination */}
        <fieldset className="space-y-3 rounded-xl border border-line bg-[#f9f9fa] p-3.5">
          <legend className="px-1 font-bold">Destination</legend>
          <div className="flex flex-wrap gap-5">
            <label className="flex cursor-pointer items-center gap-2">
              <input
                type="radio"
                name="rep-dest"
                checked={destMode === "same"}
                onChange={() => setDestMode("same")}
              />
              Choose a bucket in this account
            </label>
            <label className="flex cursor-pointer items-center gap-2">
              <input
                type="radio"
                name="rep-dest"
                checked={destMode === "other"}
                onChange={() => setDestMode("other")}
              />
              Specify a bucket in another account
            </label>
          </div>

          {destMode === "same" ? (
            ownBuckets.length === 0 ? (
              <p className="text-xs text-[#b80000]">
                No other buckets in this account. Create another versioned bucket first or choose another account.
              </p>
            ) : (
              <label className="block text-xs font-bold">
                Destination bucket (must have versioning enabled)
                <select
                  className={`${field} mt-1 font-normal`}
                  value={destBucketOwn}
                  onChange={(e) => setDestBucketOwn(e.target.value)}
                >
                  {ownBuckets.map((b) => (
                    <option key={b.name} value={b.name}>
                      {b.name} ({b.region})
                    </option>
                  ))}
                </select>
              </label>
            )
          ) : (
            <div className="space-y-3">
              <div className="grid gap-3 sm:grid-cols-2">
                <label className="block text-xs font-bold">
                  Destination Account ID (12-digit)
                  <input
                    className={`${field} mt-1 font-mono text-xs font-normal`}
                    value={destAccountId}
                    placeholder="123456789012"
                    onChange={(e) => setDestAccountId(e.target.value)}
                  />
                </label>
                <label className="block text-xs font-bold">
                  Destination bucket name
                  <input
                    className={`${field} mt-1 font-normal`}
                    value={destBucketOther}
                    placeholder="partner-backup-bucket"
                    onChange={(e) => setDestBucketOther(e.target.value)}
                  />
                </label>
              </div>
              <label className="flex cursor-pointer items-start gap-2 text-xs">
                <input
                  type="checkbox"
                  className="mt-0.5"
                  checked={ownerOverride}
                  onChange={(e) => setOwnerOverride(e.target.checked)}
                />
                <span>
                  <b>Change object ownership to destination bucket owner</b> — Destination bucket policy must allow{" "}
                  <code>s3:ReplicateObject</code> and <code>s3:ReplicateDelete</code> from account{" "}
                  <code>{sourceAccountId}</code>.
                </span>
              </label>
            </div>
          )}
        </fieldset>

        {/* Additional replication options */}
        <div className="space-y-2.5 rounded-xl border border-line bg-[#f9f9fa] p-3.5">
          <div className="font-bold">Additional replication options</div>
          <div>
            <label className="flex cursor-pointer items-center gap-2 text-xs font-medium">
              <input
                type="checkbox"
                checked={changeStorageClass}
                onChange={(e) => setChangeStorageClass(e.target.checked)}
              />
              Change the storage class for the replicated objects
            </label>
            {changeStorageClass && (
              <select
                aria-label="Replica storage class"
                className={`${field} mt-1.5 max-w-md`}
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

          <label className="flex cursor-pointer items-center gap-2 text-xs font-medium">
            <input type="checkbox" checked={rtc} onChange={(e) => setRtc(e.target.checked)} />
            Replication Time Control (RTC) and replication metrics
          </label>

          <label className="flex cursor-pointer items-center gap-2 text-xs font-medium">
            <input
              type="checkbox"
              checked={replicateDeleteMarkers}
              onChange={(e) => setReplicateDeleteMarkers(e.target.checked)}
            />
            Delete marker replication
          </label>
        </div>
      </div>
    </Modal>
  );
}

const ALL_INVENTORY_FIELDS: InventoryField[] = [
  "Size",
  "LastModifiedDate",
  "StorageClass",
  "ETag",
  "IsMultipartUploaded",
  "ReplicationStatus",
  "EncryptionStatus",
  "ObjectLockRetainUntilDate",
  "ObjectLockMode",
  "ObjectLockLegalHoldStatus",
  "IntelligentTieringAccessTier",
  "ChecksumAlgorithm",
  "ObjectAccessControlList",
  "ObjectOwner",
];

export function InventoryConfigModal({
  buckets,
  initial,
  existingConfigs,
  busy,
  onClose,
  onSave,
}: {
  buckets: { name: string; region: string }[];
  initial: InventoryConfig | null;
  existingConfigs: InventoryConfig[];
  busy: boolean;
  onClose: () => void;
  onSave: (cfg: InventoryConfig) => Promise<string | null>;
}) {
  const [id, setId] = useState(initial?.id ?? "");
  const [enabled, setEnabled] = useState(initial?.enabled ?? true);
  const [prefix, setPrefix] = useState(initial?.prefix ?? "");
  const [destinationBucket, setDestinationBucket] = useState(
    initial?.destinationBucket ?? buckets[0]?.name ?? "",
  );
  const [destinationPrefix, setDestinationPrefix] = useState(initial?.destinationPrefix ?? "inventory/");
  const [frequency, setFrequency] = useState<"Daily" | "Weekly">(initial?.frequency ?? "Daily");
  const [includedVersions, setIncludedVersions] = useState<"Current" | "All">(initial?.includedVersions ?? "Current");
  const [fields, setFields] = useState<InventoryField[]>(
    initial?.fields ?? ["Size", "LastModifiedDate", "StorageClass", "ETag"],
  );
  const [localError, setLocalError] = useState<string | null>(null);

  function toggleField(f: InventoryField) {
    setFields((prev) => (prev.includes(f) ? prev.filter((x) => x !== f) : [...prev, f]));
  }

  async function handleSave() {
    setLocalError(null);
    const trimmedId = id.trim();
    if (!trimmedId) {
      setLocalError("Enter an inventory configuration name.");
      return;
    }
    if (existingConfigs.some((c) => c.id === trimmedId && c.id !== initial?.id)) {
      setLocalError(`An inventory configuration named "${trimmedId}" already exists.`);
      return;
    }
    if (!destinationBucket) {
      setLocalError("Choose a destination bucket.");
      return;
    }

    const cfg: InventoryConfig = {
      id: trimmedId,
      enabled,
      prefix: prefix.trim(),
      destinationBucket,
      destinationPrefix: destinationPrefix.trim(),
      frequency,
      includedVersions,
      format: "CSV",
      fields,
      lastDeliveredAt: initial?.lastDeliveredAt ?? null,
    };

    const err = await onSave(cfg);
    if (err) setLocalError(err);
  }

  return (
    <Modal
      title={initial ? `Edit inventory configuration: ${initial.id}` : "Create inventory configuration"}
      onClose={onClose}
      wide
      footer={
        <>
          <button type="button" className={btn} onClick={onClose}>
            Cancel
          </button>
          <button type="button" className={btnPrimary} disabled={busy} onClick={handleSave}>
            {busy ? "Saving…" : initial ? "Save changes" : "Create"}
          </button>
        </>
      }
    >
      <ErrorAlert message={localError} />
      <div className="space-y-4 text-sm">
        <label className="block font-bold">
          Inventory configuration name
          <input
            className={`${field} mt-1 font-normal`}
            value={id}
            placeholder="daily-audit-report"
            onChange={(e) => setId(e.target.value)}
          />
        </label>

        <label className="flex cursor-pointer items-center gap-2 font-bold">
          <input type="checkbox" checked={enabled} onChange={(e) => setEnabled(e.target.checked)} />
          Status: Enabled
        </label>

        <div className="grid gap-3 sm:grid-cols-2">
          <label className="block font-bold">
            Source prefix <span className="font-normal italic text-muted">- optional</span>
            <input
              className={`${field} mt-1 font-normal`}
              value={prefix}
              placeholder="Leave blank for whole bucket"
              onChange={(e) => setPrefix(e.target.value)}
            />
          </label>
          <label className="block font-bold">
            Object versions
            <select
              className={`${field} mt-1 font-normal`}
              value={includedVersions}
              onChange={(e) => setIncludedVersions(e.target.value as "Current" | "All")}
            >
              <option value="Current">Current versions only</option>
              <option value="All">Include all versions</option>
            </select>
          </label>
        </div>

        <div className="grid gap-3 sm:grid-cols-2">
          <label className="block font-bold">
            Destination bucket (this account)
            <select
              className={`${field} mt-1 font-normal`}
              value={destinationBucket}
              onChange={(e) => setDestinationBucket(e.target.value)}
            >
              {buckets.map((b) => (
                <option key={b.name} value={b.name}>
                  {b.name} ({b.region})
                </option>
              ))}
            </select>
          </label>
          <label className="block font-bold">
            Destination prefix
            <input
              className={`${field} mt-1 font-normal`}
              value={destinationPrefix}
              placeholder="inventory/"
              onChange={(e) => setDestinationPrefix(e.target.value)}
            />
          </label>
        </div>

        <div className="grid gap-3 sm:grid-cols-2">
          <label className="block font-bold">
            Frequency
            <select
              className={`${field} mt-1 font-normal`}
              value={frequency}
              onChange={(e) => setFrequency(e.target.value as "Daily" | "Weekly")}
            >
              <option value="Daily">Daily</option>
              <option value="Weekly">Weekly</option>
            </select>
          </label>
          <div className="block font-bold">
            Output format
            <div className="mt-2 text-xs font-normal text-[#414d5c]">CSV (gzipped) + manifest.json</div>
          </div>
        </div>

        <fieldset className="rounded-xl border border-line bg-[#f9f9fa] p-3.5">
          <legend className="px-1 font-bold">Additional metadata fields - optional</legend>
          <div className="mt-1 grid gap-1.5 text-xs sm:grid-cols-2">
            {ALL_INVENTORY_FIELDS.map((f) => (
              <label key={f} className="flex cursor-pointer items-center gap-2">
                <input type="checkbox" checked={fields.includes(f)} onChange={() => toggleField(f)} />
                <span>{f}</span>
              </label>
            ))}
          </div>
        </fieldset>
      </div>
    </Modal>
  );
}
