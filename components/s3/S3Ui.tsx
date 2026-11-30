"use client";

import { useEffect, useRef, useSyncExternalStore } from "react";
import { AlertTriangle, CheckCircle2, Globe, Lock, Plus, Shield, ShieldCheck, Trash2 } from "lucide-react";
import type {
  BlockPublicAccess,
  BucketAccess,
  EncryptionConfig,
  ObjectOwnership,
  StorageClass,
} from "@/lib/s3-types";
import type { Tag } from "@/lib/vpc-plan";
import { btn, field, fieldError } from "@/components/vpc/styles";
import {
  accessTone,
  canonicalSystemMetaKey,
  STORAGE_CLASSES,
  SYSTEM_METADATA_KEYS,
  type SystemMetadataKey,
} from "./format";

const emptySubscribe = () => () => {};

/** Hydration-safe window.location.origin (empty during SSR and initial hydration, populated after mount). */
export function useOrigin(): string {
  return useSyncExternalStore(
    emptySubscribe,
    () => window.location.origin,
    () => "",
  );
}

export function AccessBadge({ access }: { access: BucketAccess }) {
  const tone = accessTone(access);
  if (tone === "danger") {
    return (
      <span className="inline-flex items-center gap-1 rounded-full border border-[#f5b5b5] bg-[#fff2f2] px-2.5 py-0.5 text-xs font-bold text-[#b80000]">
        <Globe size={13} aria-hidden /> Public
      </span>
    );
  }
  if (tone === "warn") {
    return (
      <span className="inline-flex items-center gap-1 rounded-full border border-[#e7c66b] bg-[#fffce9] px-2.5 py-0.5 text-xs font-bold text-[#7a5b00]">
        <AlertTriangle size={13} aria-hidden /> Objects can be public
      </span>
    );
  }
  if (tone === "account") {
    return (
      <span className="inline-flex items-center gap-1 text-xs font-medium text-[#0f141a]">
        <Shield size={14} className="text-link" aria-hidden /> Only authorized users of this account
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1 text-xs font-medium text-[#006424]">
      <ShieldCheck size={14} aria-hidden /> Bucket and objects not public
    </span>
  );
}

export const BPA_FIELDS: { key: keyof BlockPublicAccess; label: string; description: string }[] = [
  {
    key: "blockPublicAcls",
    label: "Block public access to buckets and objects granted through new access control lists (ACLs)",
    description:
      "S3 will block public access permissions applied to newly added buckets or objects, and prevent the creation of new public access ACLs.",
  },
  {
    key: "ignorePublicAcls",
    label: "Block public access to buckets and objects granted through any access control lists (ACLs)",
    description: "S3 will ignore all ACLs that grant public access to buckets and objects.",
  },
  {
    key: "blockPublicPolicy",
    label: "Block public access to buckets and objects granted through new public bucket or access point policies",
    description: "S3 will block new bucket and access point policies that grant public access to buckets and objects.",
  },
  {
    key: "restrictPublicBuckets",
    label:
      "Block public and cross-account access to buckets and objects through any public bucket or access point policies",
    description:
      "S3 will ignore public and cross-account access for buckets or access points with policies that grant public access.",
  },
];

export function anyPublicAllowed(bpa: BlockPublicAccess): boolean {
  return !(bpa.blockPublicAcls && bpa.ignorePublicAcls && bpa.blockPublicPolicy && bpa.restrictPublicBuckets);
}

export function BlockPublicAccessEditor({
  value,
  onChange,
  acknowledged,
  onAcknowledgeChange,
  ackError,
  subjectLabel = "this bucket and the objects within",
  showAcknowledge = true,
}: {
  value: BlockPublicAccess;
  onChange: (next: BlockPublicAccess) => void;
  acknowledged: boolean;
  onAcknowledgeChange: (v: boolean) => void;
  ackError?: string;
  subjectLabel?: string;
  showAcknowledge?: boolean;
}) {
  const masterRef = useRef<HTMLInputElement>(null);
  const allOn = !anyPublicAllowed(value);
  const anyOn =
    value.blockPublicAcls || value.ignorePublicAcls || value.blockPublicPolicy || value.restrictPublicBuckets;

  useEffect(() => {
    if (masterRef.current) {
      masterRef.current.indeterminate = anyOn && !allOn;
    }
  }, [anyOn, allOn]);

  function setAll(on: boolean) {
    onChange({
      blockPublicAcls: on,
      ignorePublicAcls: on,
      blockPublicPolicy: on,
      restrictPublicBuckets: on,
    });
    if (on) onAcknowledgeChange(false);
  }

  return (
    <div className="space-y-3">
      <label className="flex cursor-pointer items-start gap-2.5 rounded-xl border border-line bg-[#f9f9fa] p-3 text-sm">
        <input
          ref={masterRef}
          type="checkbox"
          className="mt-0.5"
          checked={allOn}
          onChange={(e) => setAll(e.target.checked)}
        />
        <span>
          <span className="font-bold">Block all public access</span>
          <span className="mt-0.5 block text-xs text-[#414d5c]">
            Turning this setting on is the same as turning on all four settings below. Each of the following settings
            are independent of one another.
          </span>
        </span>
      </label>

      <div className="space-y-2.5 pl-4 sm:pl-6">
        {BPA_FIELDS.map((item) => (
          <label key={item.key} className="flex cursor-pointer items-start gap-2.5 text-sm">
            <input
              type="checkbox"
              className="mt-0.5"
              checked={value[item.key]}
              onChange={(e) => {
                const next = { ...value, [item.key]: e.target.checked };
                onChange(next);
                if (!anyPublicAllowed(next)) onAcknowledgeChange(false);
              }}
            />
            <span>
              <span className="font-medium text-[#0f141a]">{item.label}</span>
              <span className="mt-0.5 block text-xs text-muted">{item.description}</span>
            </span>
          </label>
        ))}
      </div>

      {!allOn && showAcknowledge && (
        <div
          role="alert"
          className="rounded-xl border border-[#d4a017] bg-[#fffce9] p-3.5 text-sm text-[#664900]"
        >
          <p className="flex items-start gap-2 font-bold">
            <AlertTriangle size={16} className="mt-0.5 shrink-0" aria-hidden />
            Turning off Block Public Access might allow public access
          </p>
          <p className="mt-1 text-xs leading-relaxed">
            Rivan recommends keeping all four Block Public Access settings turned on unless you specifically need
            anonymous read access or static website hosting.
          </p>
          <label className="mt-2.5 flex cursor-pointer items-start gap-2 text-sm font-medium text-[#0f141a]">
            <input
              type="checkbox"
              className="mt-0.5"
              checked={acknowledged}
              onChange={(e) => onAcknowledgeChange(e.target.checked)}
            />
            <span>
              I acknowledge that the current settings might result in {subjectLabel} becoming public.
            </span>
          </label>
          {ackError && <p className="mt-1.5 text-xs font-bold text-[#db0000]">{ackError}</p>}
        </div>
      )}
    </div>
  );
}

export function ObjectOwnershipEditor({
  value,
  onChange,
  acknowledged,
  onAcknowledgeChange,
  ackError,
}: {
  value: ObjectOwnership;
  onChange: (next: ObjectOwnership) => void;
  acknowledged: boolean;
  onAcknowledgeChange: (v: boolean) => void;
  ackError?: string;
}) {
  const aclsEnabled = value !== "BucketOwnerEnforced";

  return (
    <div className="space-y-3">
      <p className="text-xs text-[#414d5c]">
        Control ownership of objects written to this bucket from other AWS accounts and the use of access control lists
        (ACLs). Object ownership determines who can specify access to objects.
      </p>

      <div className="grid gap-3 md:grid-cols-2">
        <label
          className={`flex cursor-pointer items-start gap-2.5 rounded-xl border p-3.5 text-sm ${
            !aclsEnabled ? "border-link bg-[#f0f7ff]" : "border-line hover:bg-[#f9f9fa]"
          }`}
        >
          <input
            type="radio"
            name="object-ownership-mode"
            className="mt-0.5"
            checked={!aclsEnabled}
            onChange={() => {
              onChange("BucketOwnerEnforced");
              onAcknowledgeChange(false);
            }}
          />
          <span>
            <span className="font-bold">ACLs disabled (recommended)</span>
            <span className="mt-0.5 block text-xs text-[#414d5c]">
              All objects in this bucket are owned by this account. Access to this bucket and its objects is specified
              using only policies.
            </span>
          </span>
        </label>

        <label
          className={`flex cursor-pointer items-start gap-2.5 rounded-xl border p-3.5 text-sm ${
            aclsEnabled ? "border-link bg-[#f0f7ff]" : "border-line hover:bg-[#f9f9fa]"
          }`}
        >
          <input
            type="radio"
            name="object-ownership-mode"
            className="mt-0.5"
            checked={aclsEnabled}
            onChange={() => onChange("BucketOwnerPreferred")}
          />
          <span>
            <span className="font-bold">ACLs enabled</span>
            <span className="mt-0.5 block text-xs text-[#414d5c]">
              Objects in this bucket can be owned by other AWS accounts. Access to this bucket and its objects can be
              specified using ACLs.
            </span>
          </span>
        </label>
      </div>

      {aclsEnabled && (
        <div className="space-y-3 rounded-xl border border-line bg-[#f9f9fa] p-4">
          <fieldset className="space-y-2 text-sm">
            <legend className="font-bold">Object Ownership</legend>
            <label className="flex cursor-pointer items-start gap-2">
              <input
                type="radio"
                name="object-ownership-sub"
                className="mt-0.5"
                checked={value === "BucketOwnerPreferred"}
                onChange={() => onChange("BucketOwnerPreferred")}
              />
              <span>
                <span className="font-medium">Bucket owner preferred</span>
                <span className="block text-xs text-[#414d5c]">
                  If new objects written to this bucket specify the <code>bucket-owner-full-control</code> canned ACL,
                  they are owned by the bucket owner. Otherwise, they are owned by the object writer.
                </span>
              </span>
            </label>
            <label className="flex cursor-pointer items-start gap-2">
              <input
                type="radio"
                name="object-ownership-sub"
                className="mt-0.5"
                checked={value === "ObjectWriter"}
                onChange={() => onChange("ObjectWriter")}
              />
              <span>
                <span className="font-medium">Object writer</span>
                <span className="block text-xs text-[#414d5c]">
                  The AWS account that uploads an object owns the object, has full control over it, and can grant other
                  users access to it through ACLs.
                </span>
              </span>
            </label>
          </fieldset>

          <div className="rounded-lg border border-[#d4a017] bg-[#fffce9] p-3 text-xs text-[#664900]">
            <label className="flex cursor-pointer items-start gap-2 text-sm font-medium text-[#0f141a]">
              <input
                type="checkbox"
                className="mt-0.5"
                checked={acknowledged}
                onChange={(e) => onAcknowledgeChange(e.target.checked)}
              />
              <span>I acknowledge that ACLs will be restored.</span>
            </label>
            {ackError && <p className="mt-1 text-xs font-bold text-[#db0000]">{ackError}</p>}
          </div>
        </div>
      )}
    </div>
  );
}

export function EncryptionEditor({
  value,
  onChange,
  region,
  accountId,
  namePrefix = "enc",
}: {
  value: EncryptionConfig;
  onChange: (next: EncryptionConfig) => void;
  region?: string;
  accountId?: string;
  namePrefix?: string;
}) {
  const defaultKmsArn = `arn:rivan:kms:${region || "us-east-1"}:${accountId || "000000000000"}:alias/aws/s3`;
  const usesKms = value.type === "SSE-KMS" || value.type === "DSSE-KMS";

  function setType(type: EncryptionConfig["type"]) {
    if (type === "SSE-S3") {
      onChange({ type, kmsKeyArn: null, bucketKey: false });
    } else {
      onChange({
        type,
        kmsKeyArn: value.kmsKeyArn || defaultKmsArn,
        bucketKey: type === "SSE-KMS" ? value.bucketKey : false,
      });
    }
  }

  return (
    <div className="space-y-3">
      <fieldset className="space-y-2 text-sm">
        <legend className="font-bold">Encryption type</legend>
        <label
          className={`flex cursor-pointer items-start gap-2.5 rounded-xl border p-3 ${
            value.type === "SSE-S3" ? "border-link bg-[#f0f7ff]" : "border-line hover:bg-[#f9f9fa]"
          }`}
        >
          <input
            type="radio"
            name={`${namePrefix}-type`}
            className="mt-0.5"
            checked={value.type === "SSE-S3"}
            onChange={() => setType("SSE-S3")}
          />
          <span>
            <span className="font-bold">Server-side encryption with Amazon S3 managed keys (SSE-S3)</span>
            <span className="mt-0.5 block text-xs text-[#414d5c]">
              Every object is encrypted with a unique key using AES-256 encryption at rest.
            </span>
          </span>
        </label>

        <label
          className={`flex cursor-pointer items-start gap-2.5 rounded-xl border p-3 ${
            value.type === "SSE-KMS" ? "border-link bg-[#f0f7ff]" : "border-line hover:bg-[#f9f9fa]"
          }`}
        >
          <input
            type="radio"
            name={`${namePrefix}-type`}
            className="mt-0.5"
            checked={value.type === "SSE-KMS"}
            onChange={() => setType("SSE-KMS")}
          />
          <span>
            <span className="font-bold">Server-side encryption with AWS Key Management Service keys (SSE-KMS)</span>
            <span className="mt-0.5 block text-xs text-[#414d5c]">
              Uses the AWS managed KMS key (<code>alias/aws/s3</code>) for encryption at rest.
            </span>
          </span>
        </label>

        <label
          className={`flex cursor-pointer items-start gap-2.5 rounded-xl border p-3 ${
            value.type === "DSSE-KMS" ? "border-link bg-[#f0f7ff]" : "border-line hover:bg-[#f9f9fa]"
          }`}
        >
          <input
            type="radio"
            name={`${namePrefix}-type`}
            className="mt-0.5"
            checked={value.type === "DSSE-KMS"}
            onChange={() => setType("DSSE-KMS")}
          />
          <span>
            <span className="font-bold">
              Dual-layer server-side encryption with AWS Key Management Service keys (DSSE-KMS)
            </span>
            <span className="mt-0.5 block text-xs text-[#414d5c]">
              Applies two separate layers of encryption using AWS managed KMS keys (<code>alias/aws/s3</code>).
            </span>
          </span>
        </label>
      </fieldset>

      {usesKms && (
        <div className="space-y-3 rounded-xl border border-line bg-[#f9f9fa] p-3.5 text-sm">
          <div className="flex items-start gap-2">
            <Lock size={15} className="mt-0.5 shrink-0 text-link" aria-hidden />
            <div className="min-w-0">
              <div className="font-bold">AWS KMS key</div>
              <div className="text-xs text-[#414d5c]">
                AWS managed key (<code>aws/s3</code>)
              </div>
              <div className="mt-1 break-all font-mono text-xs text-muted">
                {value.kmsKeyArn || defaultKmsArn}
              </div>
            </div>
          </div>

          {value.type === "SSE-KMS" && (
            <fieldset className="border-t border-line pt-3">
              <legend className="font-bold">Bucket Key</legend>
              <p className="mt-0.5 text-xs text-[#414d5c]">
                Reduces the cost of SSE-KMS by decreasing request traffic from Amazon S3 to AWS KMS.
              </p>
              <div className="mt-2 flex gap-6">
                <label className="flex cursor-pointer items-center gap-2">
                  <input
                    type="radio"
                    name={`${namePrefix}-bucket-key`}
                    checked={!value.bucketKey}
                    onChange={() => onChange({ ...value, bucketKey: false })}
                  />
                  Disable
                </label>
                <label className="flex cursor-pointer items-center gap-2">
                  <input
                    type="radio"
                    name={`${namePrefix}-bucket-key`}
                    checked={value.bucketKey}
                    onChange={() => onChange({ ...value, bucketKey: true })}
                  />
                  Enable
                </label>
              </div>
            </fieldset>
          )}
        </div>
      )}
    </div>
  );
}

export function StorageClassTable({
  value,
  onChange,
  disabled = false,
  name = "storage-class-table",
}: {
  value: StorageClass;
  onChange: (next: StorageClass) => void;
  disabled?: boolean;
  name?: string;
}) {
  return (
    <div className="overflow-x-auto rounded-xl border border-line">
      <table className="w-full min-w-[640px] text-left text-xs sm:text-sm">
        <thead>
          <tr className="border-b border-[#c6c6cd] bg-[#f9f9fa]">
            <th className="w-10 py-2 pl-3" aria-label="Select" />
            <th className="px-3 py-2 font-bold">Storage class</th>
            <th className="px-3 py-2 font-bold">Designed for</th>
            <th className="whitespace-nowrap px-3 py-2 font-bold">AZs</th>
            <th className="whitespace-nowrap px-3 py-2 font-bold">Min duration</th>
            <th className="whitespace-nowrap px-3 py-2 font-bold">Min billable</th>
          </tr>
        </thead>
        <tbody>
          {STORAGE_CLASSES.map((sc) => {
            const on = value === sc.value;
            return (
              <tr
                key={sc.value}
                onClick={() => !disabled && onChange(sc.value)}
                className={`border-b border-line last:border-0 ${
                  disabled ? "opacity-60" : "cursor-pointer"
                } ${on ? "bg-[#f0f7ff]" : "hover:bg-[#f9f9fa]"}`}
              >
                <td className="py-2.5 pl-3 align-top">
                  <input
                    type="radio"
                    name={name}
                    disabled={disabled}
                    checked={on}
                    onChange={() => onChange(sc.value)}
                    onClick={(e) => e.stopPropagation()}
                    aria-label={sc.label}
                  />
                </td>
                <td className="px-3 py-2.5 align-top font-bold text-[#0f141a]">{sc.label}</td>
                <td className="px-3 py-2.5 align-top text-xs text-[#414d5c]">
                  <div>{sc.description}</div>
                  <div className="mt-0.5 text-[11px] text-muted">{sc.considerations}</div>
                </td>
                <td className="whitespace-nowrap px-3 py-2.5 align-top text-xs">{sc.availabilityZones}</td>
                <td className="whitespace-nowrap px-3 py-2.5 align-top text-xs">{sc.minStorageDuration}</td>
                <td className="whitespace-nowrap px-3 py-2.5 align-top text-xs">{sc.minBillableSize}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

export function S3TagEditor({
  tags,
  onChange,
  errors = {},
  max = 50,
  disabled = false,
}: {
  tags: Tag[];
  onChange: (next: Tag[]) => void;
  errors?: Record<string, string>;
  max?: number;
  disabled?: boolean;
}) {
  return (
    <div>
      {errors.tags && <p className="mb-2 text-sm text-[#db0000]">{errors.tags}</p>}
      <div className="space-y-2">
        {tags.map((t, i) => (
          <div key={i}>
            <div className="flex flex-wrap items-center gap-2">
              <input
                aria-label={`Tag ${i + 1} key`}
                disabled={disabled}
                className={`${field} min-w-[140px] flex-1 ${errors[`tag${i}`] ? fieldError : ""}`}
                placeholder="Key"
                value={t.key}
                onChange={(e) =>
                  onChange(tags.map((x, j) => (j === i ? { ...x, key: e.target.value } : x)))
                }
              />
              <input
                aria-label={`Tag ${i + 1} value`}
                disabled={disabled}
                className={`${field} min-w-[140px] flex-1`}
                placeholder="Value - optional"
                value={t.value}
                onChange={(e) =>
                  onChange(tags.map((x, j) => (j === i ? { ...x, value: e.target.value } : x)))
                }
              />
              <button
                type="button"
                className={btn}
                disabled={disabled}
                onClick={() => onChange(tags.filter((_, j) => j !== i))}
              >
                Remove
              </button>
            </div>
            {errors[`tag${i}`] && <p className="mt-1 text-xs text-[#db0000]">{errors[`tag${i}`]}</p>}
          </div>
        ))}
      </div>
      <button
        type="button"
        className={`${btn} mt-3`}
        disabled={disabled || tags.length >= max}
        onClick={() => onChange([...tags, { key: "", value: "" }])}
      >
        Add tag
      </button>
      <p className="mt-1 text-xs text-muted">You can add {Math.max(0, max - tags.length)} more tags.</p>
    </div>
  );
}

export function StatusPill({ ok, label }: { ok: boolean; label: string }) {
  return (
    <span className={`inline-flex items-center gap-1 text-sm ${ok ? "text-[#00802f]" : "text-muted"}`}>
      <CheckCircle2 size={14} aria-hidden className={ok ? "" : "opacity-50"} />
      {label}
    </span>
  );
}

export type MetadataRow = { kind: "system" | "user"; key: string; value: string };

/** Convert MetadataRow[] to canonical systemMetadata + lowercase user metadata maps. */
export function buildMetadataPayload(rows: MetadataRow[]):
  | { metadata: Record<string, string>; systemMetadata: Record<string, string> }
  | { error: string } {
  const systemMetadata: Record<string, string> = {};
  const metadata: Record<string, string> = {};
  for (const r of rows) {
    const k = r.key.trim();
    const v = r.value.trim();
    if (!k) continue;
    if (r.kind === "system") {
      const canonical = canonicalSystemMetaKey(k);
      if (!canonical) {
        return { error: `Unsupported system metadata key "${k}".` };
      }
      if (v) systemMetadata[canonical] = v;
    } else {
      const lower = k.toLowerCase().replace(/^x-rivan-meta-/, "");
      if (!/^[a-z0-9-]+$/.test(lower)) {
        return { error: `User metadata key "${k}" may only contain lowercase letters, numbers, and hyphens.` };
      }
      metadata[lower] = v;
    }
  }
  return { metadata, systemMetadata };
}

function nextDefaultSystemKey(rows: MetadataRow[]): SystemMetadataKey {
  const used = new Set(
    rows
      .filter((r) => r.kind === "system")
      .map((r) => canonicalSystemMetaKey(r.key)?.toLowerCase())
      .filter(Boolean),
  );
  return SYSTEM_METADATA_KEYS.find((k) => !used.has(k.toLowerCase())) ?? "Cache-Control";
}

export function MetadataRowsEditor({
  rows,
  onChange,
  disabled = false,
  max = 20,
}: {
  rows: MetadataRow[];
  onChange: (next: MetadataRow[]) => void;
  disabled?: boolean;
  max?: number;
}) {
  return (
    <div>
      {rows.length > 0 && (
        <div className="space-y-2">
          {rows.map((r, i) => {
            const canonicalKey = r.kind === "system" ? (canonicalSystemMetaKey(r.key) ?? SYSTEM_METADATA_KEYS[0]) : r.key;
            return (
              <div key={i} className="flex flex-wrap items-center gap-2">
                <select
                  aria-label={`Metadata ${i + 1} type`}
                  disabled={disabled}
                  className={`${field} w-36`}
                  value={r.kind}
                  onChange={(e) => {
                    const nextKind = e.target.value as "system" | "user";
                    onChange(
                      rows.map((x, j) =>
                        j === i
                          ? { ...x, kind: nextKind, key: nextKind === "system" ? nextDefaultSystemKey(rows) : "" }
                          : x,
                      ),
                    );
                  }}
                >
                  <option value="system">System defined</option>
                  <option value="user">User defined</option>
                </select>
                {r.kind === "system" ? (
                  <select
                    aria-label={`Metadata ${i + 1} key`}
                    disabled={disabled}
                    className={`${field} min-w-[160px] flex-1 font-mono text-xs`}
                    value={canonicalKey}
                    onChange={(e) =>
                      onChange(rows.map((x, j) => (j === i ? { ...x, key: e.target.value } : x)))
                    }
                  >
                    {SYSTEM_METADATA_KEYS.map((k) => (
                      <option key={k} value={k}>
                        {k}
                      </option>
                    ))}
                  </select>
                ) : (
                  <div className="flex min-w-[160px] flex-1 items-center gap-1">
                    <span className="whitespace-nowrap font-mono text-xs text-muted">x-rivan-meta-</span>
                    <input
                      aria-label={`Metadata ${i + 1} key`}
                      disabled={disabled}
                      className={`${field} min-w-0 flex-1 font-mono text-xs`}
                      placeholder="key"
                      value={r.key}
                      onChange={(e) =>
                        onChange(rows.map((x, j) => (j === i ? { ...x, key: e.target.value } : x)))
                      }
                    />
                  </div>
                )}
                <input
                  aria-label={`Metadata ${i + 1} value`}
                  disabled={disabled}
                  className={`${field} min-w-[160px] flex-1 font-mono text-xs`}
                  placeholder="Value"
                  value={r.value}
                  onChange={(e) =>
                    onChange(rows.map((x, j) => (j === i ? { ...x, value: e.target.value } : x)))
                  }
                />
                <button
                  type="button"
                  className={btn}
                  disabled={disabled}
                  onClick={() => onChange(rows.filter((_, j) => j !== i))}
                  aria-label={`Remove metadata row ${i + 1}`}
                >
                  <Trash2 size={14} aria-hidden />
                </button>
              </div>
            );
          })}
        </div>
      )}

      <button
        type="button"
        className={`${btn} ${rows.length > 0 ? "mt-3" : ""}`}
        disabled={disabled || rows.length >= max}
        onClick={() => onChange([...rows, { kind: "user", key: "", value: "" }])}
      >
        <Plus size={14} aria-hidden /> Add metadata
      </button>
    </div>
  );
}
