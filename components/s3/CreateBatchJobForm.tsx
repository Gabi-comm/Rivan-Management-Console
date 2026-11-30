"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, type ReactNode } from "react";
import { REGIONS } from "@/lib/regions";
import type {
  BatchManifest,
  BatchOperation,
  CannedAcl,
  CreateBatchJobInput,
  ObjectLockMode,
  ReplicationStatus,
  RestoreTier,
  StorageClass,
} from "@/lib/s3-types";
import type { Tag } from "@/lib/vpc-plan";
import { ErrorAlert, send } from "@/components/vpc/ui";
import { btn, btnPrimary, field } from "@/components/vpc/styles";
import { S3TagEditor } from "./S3Ui";
import { STORAGE_CLASSES } from "./format";

const OPERATION_TYPES: { value: BatchOperation["type"]; label: string; description: string }[] = [
  { value: "Copy", label: "Copy", description: "Copy objects to a destination bucket and optional prefix." },
  { value: "ReplaceTags", label: "Replace all object tags", description: "Replace tag sets on all matched objects." },
  { value: "DeleteTags", label: "Delete all object tags", description: "Remove all tags from matched objects." },
  { value: "ReplaceAcl", label: "Replace access control list (ACL)", description: "Apply a canned ACL to matched objects." },
  { value: "Restore", label: "Restore", description: "Initiate Glacier / Deep Archive restores." },
  { value: "ObjectLockRetention", label: "Object Lock retention", description: "Apply Governance or Compliance retention." },
  { value: "ObjectLockLegalHold", label: "Object Lock legal hold", description: "Turn legal hold On or Off." },
  { value: "Replicate", label: "Replication (Batch Replication)", description: "Replicate existing objects matching bucket replication rules." },
];

export function CreateBatchJobForm({
  defaultRegion,
  buckets,
  initialOperation,
  initialBucket,
}: {
  defaultRegion: string;
  buckets: { name: string; region: string }[];
  initialOperation?: string;
  initialBucket?: string;
}) {
  const router = useRouter();
  const validInitialOp = OPERATION_TYPES.some((o) => o.value === initialOperation)
    ? (initialOperation as BatchOperation["type"])
    : "Copy";

  const [region, setRegion] = useState(
    buckets.find((b) => b.name === initialBucket)?.region ?? defaultRegion,
  );
  const [manifestType, setManifestType] = useState<"Generated" | "CSV">("Generated");

  // CSV manifest
  const [csvBucket, setCsvBucket] = useState(initialBucket ?? buckets[0]?.name ?? "");
  const [csvKey, setCsvKey] = useState("manifests/objects.csv");

  // Generated manifest
  const [genBucket, setGenBucket] = useState(initialBucket ?? buckets[0]?.name ?? "");
  const [genPrefix, setGenPrefix] = useState("");
  const [genVersions, setGenVersions] = useState<"Current" | "All">("Current");
  const [genClasses, setGenClasses] = useState<StorageClass[]>([]);
  const [genCreatedAfter, setGenCreatedAfter] = useState("");
  const [genCreatedBefore, setGenCreatedBefore] = useState("");
  const [genRepStatus, setGenRepStatus] = useState<"" | ReplicationStatus | "NONE">("");

  // Operation
  const [opType, setOpType] = useState<BatchOperation["type"]>(validInitialOp);
  const [copyDestBucket, setCopyDestBucket] = useState(buckets[0]?.name ?? "");
  const [copyPrefix, setCopyPrefix] = useState("");
  const [copyClass, setCopyClass] = useState<"" | StorageClass>("");
  const [replaceTags, setReplaceTags] = useState<Tag[]>([{ key: "", value: "" }]);
  const [replaceAcl, setReplaceAcl] = useState<CannedAcl>("private");
  const [restoreDays, setRestoreDays] = useState("7");
  const [restoreTier, setRestoreTier] = useState<RestoreTier>("Standard");
  const [lockMode, setLockMode] = useState<ObjectLockMode>("GOVERNANCE");
  const [lockRetainUntil, setLockRetainUntil] = useState("");
  const [legalHold, setLegalHold] = useState(true);

  // Additional options
  const [description, setDescription] = useState(
    validInitialOp === "Replicate" && initialBucket ? `Batch replication for ${initialBucket}` : "",
  );
  const [priority, setPriority] = useState("10");
  const [requireConfirmation, setRequireConfirmation] = useState(true);
  const [enableReport, setEnableReport] = useState(true);
  const [reportBucket, setReportBucket] = useState(initialBucket ?? buckets[0]?.name ?? "");
  const [reportPrefix, setReportPrefix] = useState("batch-reports/");
  const [reportScope, setReportScope] = useState<"AllTasks" | "FailedTasksOnly">("AllTasks");

  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  function toggleGenClass(sc: StorageClass) {
    setGenClasses((prev) => (prev.includes(sc) ? prev.filter((x) => x !== sc) : [...prev, sc]));
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);

    const prio = Number(priority);
    if (!Number.isInteger(prio) || prio < 0 || prio > 2147483647) {
      setError("Priority must be a non-negative integer.");
      return;
    }

    let manifest: BatchManifest;
    if (manifestType === "CSV") {
      if (!csvBucket || !csvKey.trim()) {
        setError("Choose a manifest bucket and CSV object key.");
        return;
      }
      manifest = { type: "CSV", bucket: csvBucket, key: csvKey.trim() };
    } else {
      if (!genBucket) {
        setError("Choose a source bucket for the generated manifest.");
        return;
      }
      manifest = {
        type: "Generated",
        bucket: genBucket,
        prefix: genPrefix.trim(),
        includedVersions: genVersions,
        storageClasses: genClasses,
        createdAfter: genCreatedAfter ? new Date(genCreatedAfter).getTime() : null,
        createdBefore: genCreatedBefore ? new Date(genCreatedBefore).getTime() : null,
        replicationStatus: genRepStatus || null,
      };
    }

    let operation: BatchOperation;
    switch (opType) {
      case "Copy":
        if (!copyDestBucket) {
          setError("Choose a destination bucket for Copy.");
          return;
        }
        operation = {
          type: "Copy",
          destinationBucket: copyDestBucket,
          prefix: copyPrefix.trim(),
          storageClass: copyClass || null,
        };
        break;
      case "ReplaceTags": {
        const cleanTags = replaceTags.filter((t) => t.key.trim() !== "");
        if (cleanTags.length === 0) {
          setError("Add at least one tag to apply.");
          return;
        }
        operation = { type: "ReplaceTags", tags: cleanTags };
        break;
      }
      case "DeleteTags":
        operation = { type: "DeleteTags" };
        break;
      case "ReplaceAcl":
        operation = { type: "ReplaceAcl", acl: replaceAcl };
        break;
      case "Restore": {
        const d = Number(restoreDays);
        if (!Number.isInteger(d) || d < 1 || d > 365) {
          setError("Restore days must be between 1 and 365.");
          return;
        }
        operation = { type: "Restore", days: d, tier: restoreTier };
        break;
      }
      case "ObjectLockRetention": {
        const ts = new Date(lockRetainUntil).getTime();
        if (!Number.isFinite(ts) || ts <= Date.now()) {
          setError("Retain-until date must be in the future.");
          return;
        }
        operation = { type: "ObjectLockRetention", mode: lockMode, retainUntil: ts };
        break;
      }
      case "ObjectLockLegalHold":
        operation = { type: "ObjectLockLegalHold", legalHold };
        break;
      case "Replicate":
        operation = { type: "Replicate" };
        break;
    }

    if (enableReport && !reportBucket) {
      setError("Choose a bucket for the completion report.");
      return;
    }

    const body: CreateBatchJobInput = {
      region,
      description: description.trim() || `${opType} batch job`,
      priority: prio,
      operation,
      manifest,
      report: enableReport ? { bucket: reportBucket, prefix: reportPrefix.trim(), scope: reportScope } : null,
      requireConfirmation,
    };

    setBusy(true);
    const res = await send("/api/s3/batch-jobs", "POST", body);
    setBusy(false);
    if (!res.ok) {
      setError(res.error ?? "Couldn't create Batch Operations job.");
      window.scrollTo({ top: 0, behavior: "smooth" });
      return;
    }
    const data = res as Record<string, unknown>;
    const createdId = typeof data.id === "string" ? data.id : null;
    router.push(createdId ? `/console/s3/batch-operations/${encodeURIComponent(createdId)}` : "/console/s3/batch-operations");
    router.refresh();
  }

  return (
    <form onSubmit={submit} className="max-w-4xl space-y-5 px-4 pb-10 pt-3 sm:px-6" noValidate>
      <div>
        <h1 className="text-2xl font-bold">Create job</h1>
        <p className="mt-1 text-sm text-[#414d5c]">
          Configure a manifest, operation, and completion report for an Amazon S3 Batch Operations job.
        </p>
      </div>

      <ErrorAlert message={error} />

      {buckets.length === 0 && (
        <div
          role="note"
          className="rounded-xl border border-[#d4a017] bg-[#fffce9] px-4 py-3 text-sm text-[#664900]"
        >
          You don&apos;t have any buckets yet.{" "}
          <Link href="/console/s3/buckets/create" className="font-bold text-link underline">
            Create a bucket
          </Link>{" "}
          before creating a Batch Operations job.
        </div>
      )}

      {/* 1. Region & Manifest */}
      <Section title="1. Region and manifest">
        <label className="block text-sm font-bold">
          AWS Region
          <select
            className={`${field} mt-1 max-w-md font-normal`}
            value={region}
            onChange={(e) => setRegion(e.target.value)}
          >
            {REGIONS.map((r) => (
              <option key={r.code} value={r.code}>
                {r.group} ({r.name}) {r.code}
              </option>
            ))}
          </select>
        </label>

        <fieldset className="space-y-2 text-sm">
          <legend className="font-bold">Manifest format</legend>
          <div className="flex flex-wrap gap-6">
            <label className="flex cursor-pointer items-center gap-2">
              <input
                type="radio"
                name="manifest-type"
                checked={manifestType === "Generated"}
                onChange={() => setManifestType("Generated")}
              />
              Create manifest using S3 bucket filter (Generated)
            </label>
            <label className="flex cursor-pointer items-center gap-2">
              <input
                type="radio"
                name="manifest-type"
                checked={manifestType === "CSV"}
                onChange={() => setManifestType("CSV")}
              />
              CSV manifest object (<code>bucket,key[,versionId]</code>)
            </label>
          </div>
        </fieldset>

        {manifestType === "CSV" ? (
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="block text-sm font-bold">
              Manifest bucket
              <select
                className={`${field} mt-1 font-normal`}
                value={csvBucket}
                onChange={(e) => setCsvBucket(e.target.value)}
              >
                {buckets.map((b) => (
                  <option key={b.name} value={b.name}>
                    {b.name} ({b.region})
                  </option>
                ))}
              </select>
            </label>
            <label className="block text-sm font-bold">
              Manifest CSV key
              <input
                className={`${field} mt-1 font-normal`}
                value={csvKey}
                onChange={(e) => setCsvKey(e.target.value)}
              />
            </label>
          </div>
        ) : (
          <div className="space-y-3 rounded-xl border border-line bg-[#f9f9fa] p-4 text-sm">
            <div className="grid gap-3 sm:grid-cols-2">
              <label className="block text-xs font-bold">
                Source bucket
                <select
                  className={`${field} mt-1 font-normal`}
                  value={genBucket}
                  onChange={(e) => setGenBucket(e.target.value)}
                >
                  {buckets.map((b) => (
                    <option key={b.name} value={b.name}>
                      {b.name} ({b.region})
                    </option>
                  ))}
                </select>
              </label>
              <label className="block text-xs font-bold">
                Prefix filter <span className="font-normal italic text-muted">- optional</span>
                <input
                  className={`${field} mt-1 font-normal`}
                  value={genPrefix}
                  placeholder="All objects"
                  onChange={(e) => setGenPrefix(e.target.value)}
                />
              </label>
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
              <label className="block text-xs font-bold">
                Object versions
                <select
                  className={`${field} mt-1 font-normal`}
                  value={genVersions}
                  onChange={(e) => setGenVersions(e.target.value as "Current" | "All")}
                >
                  <option value="Current">Current versions only</option>
                  <option value="All">All versions</option>
                </select>
              </label>
              <label className="block text-xs font-bold">
                Replication status filter <span className="font-normal italic text-muted">- optional</span>
                <select
                  className={`${field} mt-1 font-normal`}
                  value={genRepStatus}
                  onChange={(e) => setGenRepStatus(e.target.value as "" | ReplicationStatus | "NONE")}
                >
                  <option value="">Any</option>
                  <option value="NONE">Not replicated (NONE)</option>
                  <option value="FAILED">FAILED</option>
                  <option value="PENDING">PENDING</option>
                  <option value="COMPLETED">COMPLETED</option>
                  <option value="REPLICA">REPLICA</option>
                </select>
              </label>
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
              <label className="block text-xs font-bold">
                Created after <span className="font-normal italic text-muted">- optional</span>
                <input
                  type="datetime-local"
                  className={`${field} mt-1 font-normal`}
                  value={genCreatedAfter}
                  onChange={(e) => setGenCreatedAfter(e.target.value)}
                />
              </label>
              <label className="block text-xs font-bold">
                Created before <span className="font-normal italic text-muted">- optional</span>
                <input
                  type="datetime-local"
                  className={`${field} mt-1 font-normal`}
                  value={genCreatedBefore}
                  onChange={(e) => setGenCreatedBefore(e.target.value)}
                />
              </label>
            </div>
            <div>
              <div className="text-xs font-bold">Storage classes filter (empty = all classes)</div>
              <div className="mt-1.5 flex flex-wrap gap-3 text-xs">
                {STORAGE_CLASSES.map((sc) => (
                  <label key={sc.value} className="inline-flex cursor-pointer items-center gap-1.5">
                    <input
                      type="checkbox"
                      checked={genClasses.includes(sc.value)}
                      onChange={() => toggleGenClass(sc.value)}
                    />
                    {sc.label}
                  </label>
                ))}
              </div>
            </div>
          </div>
        )}
      </Section>

      {/* 2. Choose operation */}
      <Section title="2. Choose operation">
        <div className="grid gap-2 sm:grid-cols-2">
          {OPERATION_TYPES.map((op) => (
            <label
              key={op.value}
              className={`flex cursor-pointer items-start gap-2.5 rounded-xl border p-3 text-sm ${
                opType === op.value ? "border-link bg-[#f0f7ff]" : "border-line hover:bg-[#f9f9fa]"
              }`}
            >
              <input
                type="radio"
                name="batch-op"
                className="mt-0.5"
                checked={opType === op.value}
                onChange={() => setOpType(op.value)}
              />
              <span>
                <span className="font-bold">{op.label}</span>
                <span className="mt-0.5 block text-xs text-[#414d5c]">{op.description}</span>
              </span>
            </label>
          ))}
        </div>

        {/* Operation-specific parameters */}
        <div className="rounded-xl border border-line bg-[#f9f9fa] p-4 text-sm">
          {opType === "Copy" && (
            <div className="grid gap-3 sm:grid-cols-3">
              <label className="block text-xs font-bold">
                Destination bucket
                <select
                  className={`${field} mt-1 font-normal`}
                  value={copyDestBucket}
                  onChange={(e) => setCopyDestBucket(e.target.value)}
                >
                  {buckets.map((b) => (
                    <option key={b.name} value={b.name}>
                      {b.name} ({b.region})
                    </option>
                  ))}
                </select>
              </label>
              <label className="block text-xs font-bold">
                Destination prefix (optional)
                <input
                  className={`${field} mt-1 font-normal`}
                  value={copyPrefix}
                  placeholder="backup/"
                  onChange={(e) => setCopyPrefix(e.target.value)}
                />
              </label>
              <label className="block text-xs font-bold">
                Storage class override
                <select
                  className={`${field} mt-1 font-normal`}
                  value={copyClass}
                  onChange={(e) => setCopyClass(e.target.value as "" | StorageClass)}
                >
                  <option value="">Keep source storage class</option>
                  {STORAGE_CLASSES.map((sc) => (
                    <option key={sc.value} value={sc.value}>
                      {sc.label}
                    </option>
                  ))}
                </select>
              </label>
            </div>
          )}

          {opType === "ReplaceTags" && <S3TagEditor tags={replaceTags} onChange={setReplaceTags} max={10} />}
          {opType === "DeleteTags" && (
            <p className="text-xs text-[#414d5c]">All existing tags will be removed from each matched object.</p>
          )}
          {opType === "ReplaceAcl" && (
            <label className="block text-xs font-bold">
              Canned ACL
              <select
                className={`${field} mt-1 max-w-md font-normal`}
                value={replaceAcl}
                onChange={(e) => setReplaceAcl(e.target.value as CannedAcl)}
              >
                <option value="private">private</option>
                <option value="public-read">public-read</option>
                <option value="public-read-write">public-read-write</option>
                <option value="authenticated-read">authenticated-read</option>
                <option value="bucket-owner-read">bucket-owner-read</option>
                <option value="bucket-owner-full-control">bucket-owner-full-control</option>
              </select>
            </label>
          )}
          {opType === "Restore" && (
            <div className="space-y-2">
              <div className="flex flex-wrap gap-4">
                <label className="w-40 text-xs font-bold">
                  Days available
                  <input
                    type="number"
                    min={1}
                    max={365}
                    className={`${field} mt-1 font-normal`}
                    value={restoreDays}
                    onChange={(e) => setRestoreDays(e.target.value)}
                  />
                </label>
                <label className="w-48 text-xs font-bold">
                  Retrieval tier
                  <select
                    className={`${field} mt-1 font-normal`}
                    value={restoreTier}
                    onChange={(e) => setRestoreTier(e.target.value as RestoreTier)}
                  >
                    <option value="Expedited">Expedited (Glacier Flexible only)</option>
                    <option value="Standard">Standard</option>
                    <option value="Bulk">Bulk</option>
                  </select>
                </label>
              </div>
              <p className="text-[11px] text-muted">
                Note: Glacier Deep Archive supports only Standard and Bulk retrieval tiers.
              </p>
            </div>
          )}
          {opType === "ObjectLockRetention" && (
            <div className="grid gap-3 sm:grid-cols-2">
              <label className="block text-xs font-bold">
                Retention mode
                <select
                  className={`${field} mt-1 font-normal`}
                  value={lockMode}
                  onChange={(e) => setLockMode(e.target.value as ObjectLockMode)}
                >
                  <option value="GOVERNANCE">Governance</option>
                  <option value="COMPLIANCE">Compliance</option>
                </select>
              </label>
              <label className="block text-xs font-bold">
                Retain until date
                <input
                  type="datetime-local"
                  className={`${field} mt-1 font-normal`}
                  value={lockRetainUntil}
                  onChange={(e) => setLockRetainUntil(e.target.value)}
                />
              </label>
            </div>
          )}
          {opType === "ObjectLockLegalHold" && (
            <fieldset className="flex gap-6 text-xs font-bold">
              <legend className="sr-only">Legal hold status</legend>
              <label className="flex cursor-pointer items-center gap-2">
                <input type="radio" name="batch-lh" checked={legalHold} onChange={() => setLegalHold(true)} />
                Legal hold: On
              </label>
              <label className="flex cursor-pointer items-center gap-2">
                <input type="radio" name="batch-lh" checked={!legalHold} onChange={() => setLegalHold(false)} />
                Legal hold: Off
              </label>
            </fieldset>
          )}
          {opType === "Replicate" && (
            <p className="text-xs text-[#414d5c]">
              Replicates existing objects in the source bucket according to the bucket&apos;s active replication rules.
            </p>
          )}
        </div>
      </Section>

      {/* 3. Additional options & Completion report */}
      <Section title="3. Additional options and completion report">
        <div className="grid gap-4 sm:grid-cols-3">
          <label className="block text-sm font-bold sm:col-span-2">
            Description <span className="font-normal italic text-muted">- optional</span>
            <input
              className={`${field} mt-1 font-normal`}
              value={description}
              placeholder="Tag Q4 archive objects"
              onChange={(e) => setDescription(e.target.value)}
            />
          </label>
          <label className="block text-sm font-bold">
            Priority
            <input
              type="number"
              min={0}
              className={`${field} mt-1 font-normal`}
              value={priority}
              onChange={(e) => setPriority(e.target.value)}
            />
          </label>
        </div>

        <label className="flex cursor-pointer items-start gap-2 text-sm">
          <input
            type="checkbox"
            className="mt-0.5"
            checked={requireConfirmation}
            onChange={(e) => setRequireConfirmation(e.target.checked)}
          />
          <span>
            <b>Require confirmation before running job</b> — Job pauses in &ldquo;Awaiting confirmation&rdquo; state so
            you can review its parameters before execution.
          </span>
        </label>

        <div className="space-y-3 border-t border-line pt-3">
          <label className="flex cursor-pointer items-center gap-2 text-sm font-bold">
            <input type="checkbox" checked={enableReport} onChange={(e) => setEnableReport(e.target.checked)} />
            Generate completion report
          </label>
          {enableReport && (
            <div className="grid gap-3 sm:grid-cols-3">
              <label className="block text-xs font-bold">
                Report destination bucket
                <select
                  className={`${field} mt-1 font-normal`}
                  value={reportBucket}
                  onChange={(e) => setReportBucket(e.target.value)}
                >
                  {buckets.map((b) => (
                    <option key={b.name} value={b.name}>
                      {b.name} ({b.region})
                    </option>
                  ))}
                </select>
              </label>
              <label className="block text-xs font-bold">
                Report prefix
                <input
                  className={`${field} mt-1 font-normal`}
                  value={reportPrefix}
                  onChange={(e) => setReportPrefix(e.target.value)}
                />
              </label>
              <label className="block text-xs font-bold">
                Completion report scope
                <select
                  className={`${field} mt-1 font-normal`}
                  value={reportScope}
                  onChange={(e) => setReportScope(e.target.value as "AllTasks" | "FailedTasksOnly")}
                >
                  <option value="AllTasks">All tasks</option>
                  <option value="FailedTasksOnly">Failed tasks only</option>
                </select>
              </label>
            </div>
          )}
        </div>
      </Section>

      <div className="flex flex-wrap justify-end gap-2">
        <Link href="/console/s3/batch-operations" className={`${btn} border-transparent`}>
          Cancel
        </Link>
        <button type="submit" className={btnPrimary} disabled={busy}>
          {busy ? "Creating job…" : "Create job"}
        </button>
      </div>
    </form>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="rounded-2xl border border-line bg-white shadow-sm">
      <h2 className="border-b border-line px-5 py-3.5 text-lg font-bold">{title}</h2>
      <div className="space-y-4 px-5 py-4">{children}</div>
    </section>
  );
}
