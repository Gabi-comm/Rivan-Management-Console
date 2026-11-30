"use client";

import { ChevronDown, ChevronRight } from "lucide-react";
import type {
  BucketView,
  CannedAcl,
  ChecksumAlgorithm,
  ObjectLockMode,
  StorageClass,
} from "@/lib/s3-types";
import type { Tag } from "@/lib/vpc-plan";
import { field } from "@/components/vpc/styles";
import { MetadataRowsEditor, S3TagEditor, StorageClassTable, type MetadataRow } from "./S3Ui";
import { CHECKSUM_ALGORITHMS, encryptionShortLabel } from "./format";

export type UploadMetaRow = MetadataRow;

const CANNED_ACLS: { value: CannedAcl; label: string }[] = [
  { value: "private", label: "Private (owner gets FULL_CONTROL)" },
  { value: "bucket-owner-full-control", label: "Bucket owner full control" },
  { value: "bucket-owner-read", label: "Bucket owner read" },
  { value: "authenticated-read", label: "Authenticated users read" },
  { value: "public-read", label: "Public read" },
  { value: "public-read-write", label: "Public read/write" },
];

export function UploadPermissionsSection({
  bucket,
  open,
  onToggle,
  uploading,
  cannedAcl,
  onCannedAclChange,
}: {
  bucket: BucketView;
  open: boolean;
  onToggle: () => void;
  uploading: boolean;
  cannedAcl: CannedAcl;
  onCannedAclChange: (v: CannedAcl) => void;
}) {
  const aclsDisabled = bucket.objectOwnership === "BucketOwnerEnforced";

  return (
    <section className="rounded-2xl border border-line bg-white shadow-sm">
      <button
        type="button"
        aria-expanded={open}
        onClick={onToggle}
        className="flex w-full items-center gap-2 px-5 py-3.5 text-left text-lg font-bold hover:text-link"
      >
        {open ? <ChevronDown size={18} aria-hidden /> : <ChevronRight size={18} aria-hidden />}
        Permissions
      </button>
      {open && (
        <div className="border-t border-line px-5 py-4 text-sm">
          {aclsDisabled ? (
            <p className="text-xs text-[#414d5c]">
              Access control lists (ACLs) are disabled on <b>{bucket.name}</b> (Bucket owner enforced). Permissions are
              governed by bucket policies.
            </p>
          ) : (
            <label className="block font-bold">
              Predefined ACL
              <select
                disabled={uploading}
                className={`${field} mt-1.5 max-w-md font-normal`}
                value={cannedAcl}
                onChange={(e) => onCannedAclChange(e.target.value as CannedAcl)}
              >
                {CANNED_ACLS.map((a) => (
                  <option key={a.value} value={a.value}>
                    {a.label}
                  </option>
                ))}
              </select>
            </label>
          )}
        </div>
      )}
    </section>
  );
}

export function UploadPropertiesSection({
  bucket,
  isOwner = true,
  open,
  onToggle,
  uploading,
  storageClass,
  onStorageClassChange,
  encOverride,
  onEncOverrideChange,
  checksumAlgo,
  onChecksumAlgoChange,
  checksumExpected,
  onChecksumExpectedChange,
  lockMode,
  onLockModeChange,
  lockRetainUntil,
  onLockRetainUntilChange,
  lockLegalHold,
  onLockLegalHoldChange,
  doNotOverwrite,
  onDoNotOverwriteChange,
  tags,
  onTagsChange,
  metadata,
  onMetadataChange,
}: {
  bucket: BucketView;
  isOwner?: boolean;
  open: boolean;
  onToggle: () => void;
  uploading: boolean;
  storageClass: StorageClass;
  onStorageClassChange: (v: StorageClass) => void;
  encOverride: "default" | "AES256" | "aws:kms" | "aws:kms:dsse";
  onEncOverrideChange: (v: "default" | "AES256" | "aws:kms" | "aws:kms:dsse") => void;
  checksumAlgo: "" | ChecksumAlgorithm;
  onChecksumAlgoChange: (v: "" | ChecksumAlgorithm) => void;
  checksumExpected: string;
  onChecksumExpectedChange: (v: string) => void;
  lockMode: "" | ObjectLockMode;
  onLockModeChange: (v: "" | ObjectLockMode) => void;
  lockRetainUntil: string;
  onLockRetainUntilChange: (v: string) => void;
  lockLegalHold: "" | "ON" | "OFF";
  onLockLegalHoldChange: (v: "" | "ON" | "OFF") => void;
  doNotOverwrite: boolean;
  onDoNotOverwriteChange: (v: boolean) => void;
  tags: Tag[];
  onTagsChange: (v: Tag[]) => void;
  metadata: UploadMetaRow[];
  onMetadataChange: (v: UploadMetaRow[]) => void;
}) {
  return (
    <section className="rounded-2xl border border-line bg-white shadow-sm">
      <button
        type="button"
        aria-expanded={open}
        onClick={onToggle}
        className="flex w-full items-center gap-2 px-5 py-3.5 text-left text-lg font-bold hover:text-link"
      >
        {open ? <ChevronDown size={18} aria-hidden /> : <ChevronRight size={18} aria-hidden />}
        Properties
      </button>
      {open && (
        <div className="space-y-6 border-t border-line px-5 py-4 text-sm">
          <div>
            <h3 className="font-bold">Storage class</h3>
            <p className="mb-2 mt-0.5 text-xs text-[#414d5c]">
              Choose a storage class for all uploaded objects in this batch.
            </p>
            <StorageClassTable
              value={storageClass}
              onChange={onStorageClassChange}
              disabled={uploading}
              name="upload-sc"
            />
          </div>

          <div className="border-t border-line pt-4">
            <h3 className="font-bold">Server-side encryption</h3>
            <fieldset className="mt-2 space-y-2 text-xs sm:text-sm">
              <legend className="sr-only">Encryption</legend>
              <label className="flex cursor-pointer items-center gap-2">
                <input
                  type="radio"
                  name="up-enc"
                  disabled={uploading}
                  checked={encOverride === "default"}
                  onChange={() => onEncOverrideChange("default")}
                />
                Do not specify an encryption key (use bucket default:{" "}
                <b>{encryptionShortLabel(bucket.encryption)}</b>)
              </label>
              <label className="flex cursor-pointer items-center gap-2">
                <input
                  type="radio"
                  name="up-enc"
                  disabled={uploading}
                  checked={encOverride === "AES256"}
                  onChange={() => onEncOverrideChange("AES256")}
                />
                Amazon S3 managed keys (SSE-S3)
              </label>
              <label className="flex cursor-pointer items-center gap-2">
                <input
                  type="radio"
                  name="up-enc"
                  disabled={uploading}
                  checked={encOverride === "aws:kms"}
                  onChange={() => onEncOverrideChange("aws:kms")}
                />
                AWS Key Management Service key (SSE-KMS — <code>alias/aws/s3</code>)
              </label>
              <label className="flex cursor-pointer items-center gap-2">
                <input
                  type="radio"
                  name="up-enc"
                  disabled={uploading}
                  checked={encOverride === "aws:kms:dsse"}
                  onChange={() => onEncOverrideChange("aws:kms:dsse")}
                />
                Dual-layer server-side encryption with AWS KMS (DSSE-KMS)
              </label>
            </fieldset>
          </div>

          <div className="border-t border-line pt-4">
            <h3 className="font-bold">Additional checksums</h3>
            <div className="mt-2 grid gap-3 sm:grid-cols-2">
              <label className="block text-xs font-bold">
                Checksum algorithm
                <select
                  disabled={uploading}
                  className={`${field} mt-1 font-normal`}
                  value={checksumAlgo}
                  onChange={(e) => onChecksumAlgoChange(e.target.value as "" | ChecksumAlgorithm)}
                >
                  <option value="">Off</option>
                  {CHECKSUM_ALGORITHMS.map((c) => (
                    <option key={c.value} value={c.value}>
                      {c.label}
                    </option>
                  ))}
                </select>
              </label>
              {checksumAlgo && (
                <label className="block text-xs font-bold">
                  Expected base64 checksum <span className="font-normal italic text-muted">- optional</span>
                  <input
                    disabled={uploading}
                    className={`${field} mt-1 font-mono text-xs font-normal`}
                    placeholder="Leave blank for server computation"
                    value={checksumExpected}
                    onChange={(e) => onChecksumExpectedChange(e.target.value)}
                  />
                  <span className="mt-0.5 block text-[11px] font-normal text-muted">
                    Single PUT uses base64; multipart uploads verify composite format (<code>base64-parts</code>).
                  </span>
                </label>
              )}
            </div>
          </div>

          <div className="border-t border-line pt-4">
            <h3 className="font-bold">Conditional write</h3>
            <label className="mt-2 flex cursor-pointer items-start gap-2 text-xs sm:text-sm">
              <input
                type="checkbox"
                className="mt-0.5"
                disabled={uploading}
                checked={doNotOverwrite}
                onChange={(e) => onDoNotOverwriteChange(e.target.checked)}
              />
              <span>
                <span className="font-medium">Do not overwrite existing objects</span>{" "}
                <span className="text-muted">
                  (sends <code>If-None-Match: *</code>; fails with HTTP 412 if the destination key already exists)
                </span>
              </span>
            </label>
          </div>

          {isOwner && bucket.objectLock.enabled && (
            <div className="border-t border-line pt-4">
              <h3 className="font-bold">Object Lock</h3>
              <div className="mt-2 grid gap-3 sm:grid-cols-3">
                <label className="block text-xs font-bold">
                  Retention mode
                  <select
                    disabled={uploading}
                    className={`${field} mt-1 font-normal`}
                    value={lockMode}
                    onChange={(e) => onLockModeChange(e.target.value as "" | ObjectLockMode)}
                  >
                    <option value="">Bucket default / None</option>
                    <option value="GOVERNANCE">Governance</option>
                    <option value="COMPLIANCE">Compliance</option>
                  </select>
                </label>
                <label className="block text-xs font-bold">
                  Retain until date
                  <input
                    type="datetime-local"
                    disabled={uploading || !lockMode}
                    className={`${field} mt-1 font-normal`}
                    value={lockRetainUntil}
                    onChange={(e) => onLockRetainUntilChange(e.target.value)}
                  />
                </label>
                <label className="block text-xs font-bold">
                  Legal hold
                  <select
                    disabled={uploading}
                    className={`${field} mt-1 font-normal`}
                    value={lockLegalHold}
                    onChange={(e) => onLockLegalHoldChange(e.target.value as "" | "ON" | "OFF")}
                  >
                    <option value="">Off</option>
                    <option value="ON">On</option>
                  </select>
                </label>
              </div>
            </div>
          )}

          <div className="border-t border-line pt-4">
            <h3 className="font-bold">Tags - optional</h3>
            <div className="mt-2">
              <S3TagEditor tags={tags} onChange={onTagsChange} max={10} disabled={uploading} />
            </div>
          </div>

          <div className="border-t border-line pt-4">
            <h3 className="font-bold">Metadata - optional</h3>
            <p className="mb-3 text-xs text-muted">Add system-defined headers or user-defined metadata.</p>
            <MetadataRowsEditor rows={metadata} onChange={onMetadataChange} disabled={uploading} max={20} />
          </div>
        </div>
      )}
    </section>
  );
}
