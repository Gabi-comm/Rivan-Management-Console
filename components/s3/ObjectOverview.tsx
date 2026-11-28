"use client";

import { copyText } from "@/lib/clipboard";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import {
  AlertTriangle,
  Archive,
  Check,
  Copy,
  Download,
  ExternalLink,
  Globe,
  Info,
  Lock,
  ShieldCheck,
} from "lucide-react";
import type { BucketView, ObjectView } from "@/lib/s3-types";
import { DropdownMenu, type MenuItem } from "@/components/ec2/DropdownMenu";
import { CopyButton, ErrorAlert, KeyValue, Panel, Tabs } from "@/components/vpc/ui";
import { btn } from "@/components/vpc/styles";
import { AclSummaryTable, aclGrantsPublic } from "./AclEditor";
import { useOrigin } from "./S3Ui";
import {
  EditObjectAclModal,
  EditObjectEncryptionModal,
  EditObjectLegalHoldModal,
  EditObjectMetadataModal,
  EditObjectRetentionModal,
  EditObjectTagsModal,
  EditStorageClassModal,
  InitiateRestoreModal,
  MakePublicAclModal,
} from "./ObjectEditModals";
import {
  CopyObjectModal,
  DeleteObjectsModal,
  DownloadAsModal,
  MoveObjectModal,
  PresignModal,
  RenameObjectModal,
} from "./ObjectModals";
import {
  bucketHref,
  dash,
  downloadObjectAs,
  encryptionLabel,
  findSystemMetadataValue,
  formatBytes,
  isArchiveStorageClass,
  isBucketOwner,
  normalizeSystemMetadata,
  objectDownloadUrl,
  objectPageHref,
  objectTypeLabel,
  regionLabel,
  storageClassLabel,
  tieringTierLabel,
  when,
} from "./format";

const TABS = [
  { id: "properties", label: "Properties" },
  { id: "permissions", label: "Permissions" },
  { id: "versions", label: "Versions" },
];

const SHARED_TABS = [
  { id: "properties", label: "Properties" },
  { id: "versions", label: "Versions" },
];

type ModalKind =
  | "presign"
  | "download-as"
  | "copy"
  | "move"
  | "rename"
  | "restore"
  | "storage-class"
  | "encryption"
  | "metadata"
  | "tags"
  | "acl"
  | "make-public"
  | "retention"
  | "legal-hold"
  | "delete"
  | null;

export function ObjectOverview({
  bucket,
  currentAccountId,
  object,
  versions,
  buckets,
  explicitVersion,
}: {
  bucket: BucketView;
  currentAccountId: string;
  object: ObjectView;
  versions: ObjectView[];
  buckets: { name: string; region: string }[];
  explicitVersion: boolean;
}) {
  const router = useRouter();
  const [tab, setTab] = useState("properties");
  const [copied, setCopied] = useState<"uri" | "url" | null>(null);
  const [modal, setModal] = useState<ModalKind>(null);
  const [versionDeleteTarget, setVersionDeleteTarget] = useState<ObjectView | null>(null);
  const [versionRestoreTarget, setVersionRestoreTarget] = useState<ObjectView | null>(null);
  const [downloadError, setDownloadError] = useState<string | null>(null);
  const origin = useOrigin();

  const objectUrl = origin && object.url.startsWith("/") ? `${origin}${object.url}` : object.url;

  const parentPrefix = object.key.includes("/") ? object.key.slice(0, object.key.lastIndexOf("/") + 1) : "";
  const isOwner = isBucketOwner(bucket, currentAccountId);
  const isShared = !isOwner;
  const visibleTabs = isShared ? SHARED_TABS : TABS;
  const activeTab = isShared && tab === "permissions" ? "properties" : tab;
  const aclsDisabled = bucket.objectOwnership === "BucketOwnerEnforced";
  const objectAclPublic =
    !aclsDisabled && !bucket.effectiveBlockPublicAccess.ignorePublicAcls && aclGrantsPublic(object.acl);
  const isPublic = !object.deleteMarker && (bucket.access === "Public" || objectAclPublic);
  const versionParam = explicitVersion ? object.versionId : undefined;
  const unrestored = !object.deleteMarker && !object.readable;
  const isArchivable =
    !object.deleteMarker &&
    (isArchiveStorageClass(object.storageClass) ||
      object.tieringTier === "ARCHIVE_ACCESS" ||
      object.tieringTier === "DEEP_ARCHIVE_ACCESS");
  const canRestore = isArchivable && !object.restore?.ongoing;
  const canMakePublicAcl =
    isOwner && !object.deleteMarker && !aclsDisabled && !bucket.effectiveBlockPublicAccess.blockPublicAcls;

  const downloadHref = objectDownloadUrl(bucket.name, object.key, { versionId: versionParam });
  const openHref = objectDownloadUrl(bucket.name, object.key, { versionId: versionParam, inline: true });

  function copy(kind: "uri" | "url") {
    const val = kind === "uri" ? object.s3Uri : objectUrl;
    copyText(val);
    setCopied(kind);
    setTimeout(() => setCopied(null), 1500);
  }

  async function handleSharedDownload() {
    setDownloadError(null);
    const res = await downloadObjectAs(downloadHref, fileName);
    if (!res.ok) setDownloadError(res.error ?? "Couldn't download object.");
  }

  const actions: MenuItem[] = [
    {
      id: "download-as",
      label: "Download as",
      disabled: object.deleteMarker || unrestored,
      onSelect: () => setModal("download-as"),
    },
    {
      id: "presign",
      label: "Share with a presigned URL",
      disabled: object.deleteMarker || unrestored,
      onSelect: () => setModal("presign"),
    },
    {
      id: "copy",
      label: "Copy",
      disabled: object.deleteMarker || unrestored,
      dividerBefore: true,
      onSelect: () => setModal("copy"),
    },
    {
      id: "move",
      label: "Move",
      disabled: object.deleteMarker || !object.isLatest || unrestored,
      onSelect: () => setModal("move"),
    },
    {
      id: "rename",
      label: "Rename object",
      disabled: object.deleteMarker || !object.isLatest || unrestored,
      onSelect: () => setModal("rename"),
    },
    ...(isOwner
      ? ([
          {
            id: "restore",
            label: "Initiate restore",
            disabled: !canRestore,
            dividerBefore: true,
            onSelect: () => setModal("restore"),
          },
          {
            id: "storage-class",
            label: "Edit storage class",
            disabled: object.deleteMarker || !object.isLatest || unrestored,
            dividerBefore: true,
            onSelect: () => setModal("storage-class"),
          },
          {
            id: "encryption",
            label: "Edit server-side encryption",
            disabled: object.deleteMarker || !object.isLatest || unrestored,
            onSelect: () => setModal("encryption"),
          },
          {
            id: "metadata",
            label: "Edit metadata",
            disabled: object.deleteMarker || !object.isLatest || unrestored,
            onSelect: () => setModal("metadata"),
          },
          {
            id: "tags",
            label: "Edit tags",
            disabled: object.deleteMarker,
            onSelect: () => setModal("tags"),
          },
          {
            id: "acl",
            label: "Edit ACL",
            disabled: object.deleteMarker || aclsDisabled,
            dividerBefore: true,
            onSelect: () => setModal("acl"),
          },
          {
            id: "make-public",
            label: "Make public using ACL",
            disabled: !canMakePublicAcl,
            onSelect: () => setModal("make-public"),
          },
          {
            id: "retention",
            label: "Edit Object Lock retention",
            disabled: object.deleteMarker || !bucket.objectLock.enabled,
            dividerBefore: true,
            onSelect: () => setModal("retention"),
          },
          {
            id: "legal-hold",
            label: "Edit legal hold",
            disabled: object.deleteMarker || !bucket.objectLock.enabled,
            onSelect: () => setModal("legal-hold"),
          },
        ] satisfies MenuItem[])
      : []),
    {
      id: "delete",
      label: "Delete",
      danger: true,
      dividerBefore: true,
      onSelect: () => setModal("delete"),
    },
  ];

  const displayContentType = findSystemMetadataValue(object.systemMetadata, "Content-Type") ?? object.contentType;
  const sysEntries = normalizeSystemMetadata(object.systemMetadata).filter(
    ([k]) => k.toLowerCase() !== "content-type",
  );
  const metadataEntries = Object.entries(object.metadata ?? {});
  const fileName = object.key.split("/").pop() || object.key;

  return (
    <div className="space-y-4 px-4 pb-10 pt-3 sm:px-6">
      <div className="flex flex-wrap items-start gap-3">
        <div className="min-w-0 flex-1">
          <h1 className="break-all text-2xl font-bold">{fileName}</h1>
          <p className="mt-0.5 break-all font-mono text-xs text-muted">{object.key}</p>
        </div>

        <div className="ml-auto flex flex-wrap items-center gap-2">
          {object.deleteMarker || unrestored ? (
            <>
              <button
                type="button"
                className={btn}
                disabled
                title={unrestored ? "Restore this archived object before opening." : undefined}
              >
                <ExternalLink size={14} aria-hidden /> Open
              </button>
              <button
                type="button"
                className={btn}
                disabled
                title={unrestored ? "Restore this archived object before downloading." : undefined}
              >
                <Download size={14} aria-hidden /> Download
              </button>
            </>
          ) : (
            <>
              <a href={openHref} target="_blank" rel="noreferrer" className={btn}>
                <ExternalLink size={14} aria-hidden /> Open
              </a>
              {isOwner ? (
                <a href={downloadHref} download className={btn}>
                  <Download size={14} aria-hidden /> Download
                </a>
              ) : (
                <button type="button" className={btn} onClick={handleSharedDownload}>
                  <Download size={14} aria-hidden /> Download
                </button>
              )}
            </>
          )}
          <button type="button" className={btn} onClick={() => copy("uri")}>
            {copied === "uri" ? (
              <>
                <Check size={14} className="text-[#00802f]" aria-hidden /> Copied URI
              </>
            ) : (
              <>
                <Copy size={14} aria-hidden /> Copy S3 URI
              </>
            )}
          </button>
          <button type="button" className={btn} disabled={object.deleteMarker} onClick={() => copy("url")}>
            {copied === "url" ? (
              <>
                <Check size={14} className="text-[#00802f]" aria-hidden /> Copied URL
              </>
            ) : (
              <>
                <Copy size={14} aria-hidden /> Copy URL
              </>
            )}
          </button>
          <DropdownMenu label="Object actions" items={actions} widthClass="w-64" />
        </div>
      </div>

      <ErrorAlert message={downloadError} />

      {isShared && (
        <div
          role="note"
          className="flex items-start gap-2 rounded-xl border-l-4 border-link bg-[#f0f7ff] px-4 py-2.5 text-xs text-[#0f141a]"
        >
          <Info size={15} className="mt-0.5 shrink-0 text-link" aria-hidden />
          <span>
            <b>Shared with you</b> — Owned by account <code className="font-mono">{bucket.ownerId}</code>.
          </span>
        </div>
      )}

      {unrestored && (
        <div
          role="alert"
          className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[#d4a017] bg-[#fffce9] px-4 py-3 text-sm text-[#664900]"
        >
          <div className="flex items-start gap-2">
            <AlertTriangle size={17} className="mt-0.5 shrink-0" aria-hidden />
            <div>
              <p className="font-bold">Object is archived ({storageClassLabel(object.storageClass)})</p>
              <p className="mt-0.5 text-xs">
                {object.restore?.ongoing
                  ? `A ${object.restore.tier} restore is currently in progress${
                      object.restore.readyAt ? ` (estimated ready ${when(object.restore.readyAt)})` : ""
                    }.`
                  : "Objects in Glacier Flexible Retrieval or Glacier Deep Archive cannot be opened, downloaded, or copied until you initiate a restore."}
              </p>
            </div>
          </div>
          {isOwner && !object.restore?.ongoing && (
            <button type="button" className={btn} onClick={() => setModal("restore")}>
              <Archive size={14} aria-hidden /> Initiate restore
            </button>
          )}
        </div>
      )}

      <Tabs tabs={visibleTabs} active={activeTab} onChange={setTab} />

      {activeTab === "properties" && (
        <div className="space-y-4">
          <Panel title="Object overview">
            <div className="mt-2 grid gap-x-6 gap-y-4 sm:grid-cols-2 lg:grid-cols-3">
              <KeyValue label="Owner">
                <span className="break-all font-mono text-xs">{object.ownerId || bucket.ownerId}</span>
              </KeyValue>
              <KeyValue label="AWS Region">{regionLabel(bucket.region)}</KeyValue>
              <KeyValue label="Last modified">{when(object.lastModified)}</KeyValue>
              <KeyValue label="Size">{object.deleteMarker ? dash : formatBytes(object.sizeBytes)}</KeyValue>
              <KeyValue label="Type">
                {object.deleteMarker
                  ? "Delete marker"
                  : `${objectTypeLabel(object.key, object.contentType)} (${object.contentType})`}
              </KeyValue>
              <KeyValue label="Key">
                <span className="inline-flex items-start gap-1.5 break-all font-mono text-xs">
                  <CopyButton value={object.key} label="" />
                  {object.key}
                </span>
              </KeyValue>
              <KeyValue label="S3 URI">
                <span className="inline-flex items-start gap-1.5 break-all font-mono text-xs">
                  <CopyButton value={object.s3Uri} label="" />
                  {object.s3Uri}
                </span>
              </KeyValue>
              <KeyValue label="Amazon Resource Name (ARN)">
                <span className="inline-flex items-start gap-1.5 break-all font-mono text-xs">
                  <CopyButton value={object.arn} label="" />
                  {object.arn}
                </span>
              </KeyValue>
              <KeyValue label="Entity tag (ETag)">
                <span className="font-mono text-xs">
                  {object.etag || dash}
                  {object.multipartParts ? ` (${object.multipartParts} parts)` : ""}
                </span>
              </KeyValue>
              <KeyValue label="Object URL">
                <span className="inline-flex items-start gap-1.5 break-all font-mono text-xs">
                  <CopyButton value={objectUrl} label="" />
                  <a href={object.url} target="_blank" rel="noreferrer" className="text-link underline">
                    {objectUrl}
                  </a>
                </span>
              </KeyValue>
              <KeyValue label="Version ID">
                <span className="font-mono text-xs">{object.versionId ?? "null"}</span>
              </KeyValue>
              <KeyValue label="Replication status">{object.replicationStatus ?? dash}</KeyValue>
            </div>
          </Panel>

          {/* Storage class & Intelligent-Tiering & Restore */}
          <Panel
            title="Storage class"
            actions={
              isOwner &&
              object.isLatest &&
              !object.deleteMarker && (
                <button
                  type="button"
                  className={btn}
                  disabled={unrestored}
                  title={unrestored ? "Restore this archived object before changing its storage class." : undefined}
                  onClick={() => setModal("storage-class")}
                >
                  Edit
                </button>
              )
            }
          >
            <div className="mt-2 grid gap-x-6 gap-y-4 sm:grid-cols-3">
              <KeyValue label="Storage class">{storageClassLabel(object.storageClass)}</KeyValue>
              <KeyValue label="Intelligent-Tiering access tier">{tieringTierLabel(object.tieringTier)}</KeyValue>
              <KeyValue label="Last accessed">{object.lastAccessed ? when(object.lastAccessed) : dash}</KeyValue>
            </div>
          </Panel>

          {(isArchivable || object.restore) && (
            <Panel
              title="Restore"
              actions={
                isOwner &&
                isArchivable && (
                  <button
                    type="button"
                    className={btn}
                    disabled={!canRestore}
                    title={object.restore?.ongoing ? "A restore is already in progress for this object." : undefined}
                    onClick={() => setModal("restore")}
                  >
                    Initiate restore
                  </button>
                )
              }
            >
              {object.restore ? (
                <div className="mt-2 grid gap-x-6 gap-y-4 sm:grid-cols-4">
                  <KeyValue label="Restoration status">
                    <span className={`font-semibold ${object.restore.ongoing ? "text-[#7a5b00]" : "text-[#00802f]"}`}>
                      {object.restore.ongoing ? "In progress" : "Restored (readable)"}
                    </span>
                  </KeyValue>
                  <KeyValue label="Retrieval tier">{object.restore.tier}</KeyValue>
                  <KeyValue label="Ready at">
                    {object.restore.readyAt ? when(object.restore.readyAt) : "Ready"}
                  </KeyValue>
                  <KeyValue label="Restored copy expires">
                    {object.restore.expiresAt ? when(object.restore.expiresAt) : dash}
                  </KeyValue>
                </div>
              ) : (
                <p className="mt-1 text-sm text-muted">
                  Object is not restored. Click Initiate restore to make a temporary copy readable.
                </p>
              )}
            </Panel>
          )}

          {/* Server-side encryption */}
          <Panel
            title="Server-side encryption settings"
            actions={
              isOwner &&
              object.isLatest &&
              !object.deleteMarker &&
              !unrestored && (
                <button type="button" className={btn} onClick={() => setModal("encryption")}>
                  Edit
                </button>
              )
            }
          >
            <div className="mt-2 grid gap-x-6 gap-y-4 sm:grid-cols-3">
              <KeyValue label="Server-side encryption">
                <span className="inline-flex items-start gap-1.5">
                  <Lock size={14} className="mt-0.5 shrink-0 text-[#00802f]" aria-hidden />
                  <span>{encryptionLabel(object.encryption)}</span>
                </span>
              </KeyValue>
              <KeyValue label="Encryption key ARN">
                <span className="break-all font-mono text-xs">{object.encryption.kmsKeyArn || dash}</span>
              </KeyValue>
              <KeyValue label="Bucket Key">
                {object.encryption.type === "SSE-KMS" ? (object.encryption.bucketKey ? "Enabled" : "Disabled") : dash}
              </KeyValue>
            </div>
          </Panel>

          {/* Additional checksums */}
          <Panel title="Additional checksums">
            {object.checksum ? (
              <div className="mt-2 grid gap-x-6 gap-y-4 sm:grid-cols-3">
                <KeyValue label="Checksum algorithm">{object.checksum.algorithm}</KeyValue>
                <KeyValue label="Checksum type">{object.checksum.type}</KeyValue>
                <KeyValue label="Checksum value">
                  <span className="inline-flex items-center gap-1.5 break-all font-mono text-xs">
                    <CopyButton value={object.checksum.value} label="" />
                    {object.checksum.value}
                  </span>
                </KeyValue>
              </div>
            ) : (
              <p className="mt-1 text-sm text-muted">No additional checksum stored for this object.</p>
            )}
          </Panel>

          {/* Object Lock */}
          <Panel
            title="Object Lock"
            actions={
              isOwner &&
              bucket.objectLock.enabled &&
              !object.deleteMarker && (
                <>
                  <button type="button" className={btn} onClick={() => setModal("retention")}>
                    Edit retention
                  </button>
                  <button type="button" className={btn} onClick={() => setModal("legal-hold")}>
                    Edit legal hold
                  </button>
                </>
              )
            }
          >
            {bucket.objectLock.enabled ? (
              <div className="mt-2 grid gap-x-6 gap-y-4 sm:grid-cols-3">
                <KeyValue label="Retention mode">{object.objectLock.mode ?? "None"}</KeyValue>
                <KeyValue label="Retain until date">
                  {object.objectLock.retainUntil ? when(object.objectLock.retainUntil) : dash}
                </KeyValue>
                <KeyValue label="Legal hold">
                  <span className={`font-semibold ${object.objectLock.legalHold ? "text-[#00802f]" : "text-muted"}`}>
                    {object.objectLock.legalHold ? "On" : "Off"}
                  </span>
                </KeyValue>
              </div>
            ) : (
              <p className="mt-1 text-sm text-muted">Object Lock is disabled on bucket {bucket.name}.</p>
            )}
          </Panel>

          {/* Tags */}
          <Panel
            title="Tags"
            count={`(${object.tags.length})`}
            actions={
              isOwner &&
              !object.deleteMarker && (
                <button type="button" className={btn} onClick={() => setModal("tags")}>
                  Edit
                </button>
              )
            }
          >
            {object.tags.length === 0 ? (
              <p className="py-2 text-sm text-muted">No tags associated with this object.</p>
            ) : (
              <div className="mt-2 overflow-x-auto">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="border-b border-line text-left">
                      <th className="py-2 pr-4 font-bold">Key</th>
                      <th className="py-2 pr-4 font-bold">Value</th>
                    </tr>
                  </thead>
                  <tbody>
                    {object.tags.map((t, i) => (
                      <tr key={`${t.key}-${i}`} className="border-b border-line last:border-0">
                        <td className="py-2 pr-4 font-medium">{t.key}</td>
                        <td className="py-2 pr-4">{t.value || dash}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Panel>

          {/* Metadata */}
          <Panel
            title="Metadata"
            count={`(${1 + sysEntries.length + metadataEntries.length})`}
            actions={
              isOwner &&
              object.isLatest &&
              !object.deleteMarker &&
              !unrestored && (
                <button type="button" className={btn} onClick={() => setModal("metadata")}>
                  Edit
                </button>
              )
            }
          >
            <div className="mt-2 overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b border-line text-left">
                    <th className="py-2 pr-4 font-bold">Type</th>
                    <th className="py-2 pr-4 font-bold">Key</th>
                    <th className="py-2 pr-4 font-bold">Value</th>
                  </tr>
                </thead>
                <tbody>
                  <tr className="border-b border-line last:border-0">
                    <td className="whitespace-nowrap py-2 pr-4 text-muted">System defined</td>
                    <td className="whitespace-nowrap py-2 pr-4 font-mono text-xs">Content-Type</td>
                    <td className="py-2 pr-4 font-mono text-xs">{displayContentType}</td>
                  </tr>
                  {sysEntries.map(([k, v]) => (
                    <tr key={`sys-${k}`} className="border-b border-line last:border-0">
                      <td className="whitespace-nowrap py-2 pr-4 text-muted">System defined</td>
                      <td className="whitespace-nowrap py-2 pr-4 font-mono text-xs">{k}</td>
                      <td className="break-all py-2 pr-4 font-mono text-xs">{v}</td>
                    </tr>
                  ))}
                  {metadataEntries.map(([k, v]) => (
                    <tr key={`usr-${k}`} className="border-b border-line last:border-0">
                      <td className="whitespace-nowrap py-2 pr-4 text-muted">User defined</td>
                      <td className="whitespace-nowrap py-2 pr-4 font-mono text-xs">x-rivan-meta-{k}</td>
                      <td className="break-all py-2 pr-4 font-mono text-xs">{v}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Panel>
        </div>
      )}

      {!isShared && activeTab === "permissions" && (
        <div className="space-y-4">
          <Panel
            title="Object access"
            actions={
              <Link href={bucketHref(bucket.name, { tab: "permissions" })} className={btn}>
                View bucket permissions
              </Link>
            }
          >
            <div className="mt-2 space-y-4 text-sm">
              {isPublic ? (
                <div className="flex items-start gap-3 rounded-xl border border-[#f5b5b5] bg-[#fff2f2] p-4 text-[#8c0000]">
                  <Globe size={18} className="mt-0.5 shrink-0" aria-hidden />
                  <div>
                    <p className="font-bold">This object may be publicly accessible</p>
                    <p className="mt-1 text-xs leading-relaxed">
                      {objectAclPublic && bucket.access !== "Public" ? (
                        <>
                          This object&apos;s ACL grants public access and Block Public Access does not ignore public
                          ACLs.
                        </>
                      ) : (
                        <>
                          Bucket <b>{bucket.name}</b> has status <b>Public</b>. Requests to the Object URL or static
                          website endpoint can read objects matched by the policy or ACL.
                        </>
                      )}
                    </p>
                  </div>
                </div>
              ) : (
                <div className="flex items-start gap-3 rounded-xl border border-[#b7e4c7] bg-[#f2fcf3] p-4 text-[#00592b]">
                  <ShieldCheck size={18} className="mt-0.5 shrink-0" aria-hidden />
                  <div>
                    <p className="font-bold">This object is not publicly accessible</p>
                    <p className="mt-1 text-xs leading-relaxed">
                      Bucket access is <b>{bucket.access}</b>. To share temporary access without making the bucket
                      public, use <b>Object actions → Share with a presigned URL</b>.
                    </p>
                  </div>
                </div>
              )}
            </div>
          </Panel>

          <Panel
            title="Access control list (ACL)"
            actions={
              <button
                type="button"
                className={btn}
                disabled={aclsDisabled || object.deleteMarker}
                onClick={() => setModal("acl")}
              >
                Edit
              </button>
            }
          >
            {aclsDisabled && (
              <div
                role="note"
                className="mb-3 flex items-start gap-2 rounded-lg border-l-4 border-link bg-[#f0f7ff] px-3.5 py-2.5 text-xs text-[#0f141a]"
              >
                <Info size={15} className="mt-0.5 shrink-0 text-link" aria-hidden />
                <p>
                  Object ACLs are disabled because bucket Object Ownership is set to <b>Bucket owner enforced</b>.
                </p>
              </div>
            )}
            <AclSummaryTable acl={object.acl} scope="object" />
          </Panel>
        </div>
      )}

      {activeTab === "versions" && (
        <Panel title="Object versions" count={`(${versions.length})`}>
          <p className="text-xs text-[#414d5c]">
            All stored versions and delete markers for <code className="break-all">{object.key}</code>.
          </p>
          <div className="mt-3 overflow-x-auto">
            <table className="w-full min-w-[720px] text-sm">
              <thead>
                <tr className="border-b border-[#c6c6cd] text-left">
                  <th className="py-2 pr-4 font-bold">Version ID</th>
                  <th className="py-2 pr-4 font-bold">Status</th>
                  <th className="py-2 pr-4 font-bold">Last modified</th>
                  <th className="py-2 pr-4 font-bold">Size</th>
                  <th className="py-2 pr-4 font-bold">Storage class</th>
                  <th className="py-2 pr-4 font-bold">Object Lock</th>
                  <th className="py-2 text-right font-bold">Actions</th>
                </tr>
              </thead>
              <tbody>
                {versions.map((v, idx) => {
                  const isCurrentViewing =
                    (v.versionId ?? null) === (object.versionId ?? null) &&
                    v.deleteMarker === object.deleteMarker;
                  return (
                    <tr
                      key={`${v.versionId ?? "null"}-${idx}`}
                      className={`border-b border-line last:border-0 ${isCurrentViewing ? "bg-[#f0f7ff]" : ""}`}
                    >
                      <td className="whitespace-nowrap py-2 pr-4 font-mono text-xs">
                        {v.deleteMarker ? (
                          <span className="text-muted">{v.versionId ?? "null"}</span>
                        ) : (
                          <Link
                            href={objectPageHref(bucket.name, v.key, v.versionId)}
                            className="text-link underline"
                          >
                            {v.versionId ?? "null"}
                          </Link>
                        )}
                      </td>
                      <td className="whitespace-nowrap py-2 pr-4">
                        {v.deleteMarker ? (
                          <span className="rounded-full bg-[#fff2f2] px-2 py-0.5 text-xs font-bold text-[#b80000]">
                            Delete marker
                          </span>
                        ) : v.isLatest ? (
                          <span className="rounded-full bg-[#e6f2ff] px-2 py-0.5 text-xs font-semibold text-link">
                            Current version
                          </span>
                        ) : (
                          <span className="text-xs text-muted">Noncurrent</span>
                        )}
                      </td>
                      <td className="whitespace-nowrap py-2 pr-4">{when(v.lastModified)}</td>
                      <td className="whitespace-nowrap py-2 pr-4">
                        {v.deleteMarker ? dash : formatBytes(v.sizeBytes)}
                      </td>
                      <td className="whitespace-nowrap py-2 pr-4">
                        {v.deleteMarker ? dash : storageClassLabel(v.storageClass)}
                      </td>
                      <td className="whitespace-nowrap py-2 pr-4 text-xs text-muted">
                        {v.objectLock.mode ? v.objectLock.mode : ""}
                        {v.objectLock.legalHold ? (v.objectLock.mode ? " · LH" : "Legal hold") : ""}
                        {!v.objectLock.mode && !v.objectLock.legalHold ? dash : ""}
                      </td>
                      <td className="whitespace-nowrap py-2 text-right">
                        <div className="inline-flex items-center gap-3 text-xs">
                          {!v.deleteMarker &&
                            (v.readable ? (
                              <>
                                <a
                                  href={objectDownloadUrl(bucket.name, v.key, { versionId: v.versionId, inline: true })}
                                  target="_blank"
                                  rel="noreferrer"
                                  className="font-bold text-link hover:underline"
                                >
                                  Open
                                </a>
                                {isOwner ? (
                                  <a
                                    href={objectDownloadUrl(bucket.name, v.key, { versionId: v.versionId })}
                                    download
                                    className="font-bold text-link hover:underline"
                                  >
                                    Download
                                  </a>
                                ) : (
                                  <button
                                    type="button"
                                    onClick={async () => {
                                      setDownloadError(null);
                                      const res = await downloadObjectAs(
                                        objectDownloadUrl(bucket.name, v.key, { versionId: v.versionId }),
                                        fileName,
                                      );
                                      if (!res.ok) setDownloadError(res.error ?? "Couldn't download object.");
                                    }}
                                    className="font-bold text-link hover:underline"
                                  >
                                    Download
                                  </button>
                                )}
                              </>
                            ) : isOwner && !v.restore?.ongoing ? (
                              <button
                                type="button"
                                onClick={() => setVersionRestoreTarget(v)}
                                className="font-bold text-link hover:underline"
                              >
                                Restore
                              </button>
                            ) : (
                              <span className="text-muted">
                                {v.restore?.ongoing ? "Restoring" : "Archived"}
                              </span>
                            ))}
                          <button
                            type="button"
                            onClick={() => setVersionDeleteTarget(v)}
                            className="font-bold text-[#b80000] hover:underline"
                          >
                            Delete
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </Panel>
      )}

      {/* Modals */}
      {modal === "presign" && (
        <PresignModal
          bucket={bucket.name}
          objectKey={object.key}
          versionId={versionParam}
          onClose={() => setModal(null)}
        />
      )}
      {modal === "download-as" && (
        <DownloadAsModal
          downloadUrl={downloadHref}
          defaultFileName={fileName}
          onClose={() => setModal(null)}
        />
      )}
      {modal === "copy" && (
        <CopyObjectModal
          sourceBucket={bucket.name}
          objectKey={object.key}
          versionId={versionParam}
          sourceObject={object}
          buckets={buckets}
          onClose={() => setModal(null)}
          onCopied={() => router.refresh()}
        />
      )}
      {modal === "move" && (
        <MoveObjectModal
          sourceBucket={bucket.name}
          objectKey={object.key}
          buckets={buckets}
          onClose={() => setModal(null)}
          onMoved={(tb, tk) => {
            router.push(objectPageHref(tb, tk));
            router.refresh();
          }}
        />
      )}
      {modal === "rename" && (
        <RenameObjectModal
          bucket={bucket.name}
          objectKey={object.key}
          onClose={() => setModal(null)}
          onRenamed={(newKey) => {
            router.push(objectPageHref(bucket.name, newKey));
            router.refresh();
          }}
        />
      )}
      {modal === "restore" && (
        <InitiateRestoreModal
          bucket={bucket.name}
          obj={object}
          versionId={versionParam}
          onClose={() => setModal(null)}
          onRestored={() => router.refresh()}
        />
      )}
      {modal === "storage-class" && (
        <EditStorageClassModal
          bucket={bucket.name}
          objectKey={object.key}
          current={object.storageClass}
          onClose={() => setModal(null)}
          onSaved={() => {
            if (explicitVersion) router.push(objectPageHref(bucket.name, object.key));
            router.refresh();
          }}
        />
      )}
      {modal === "encryption" && (
        <EditObjectEncryptionModal
          bucket={bucket.name}
          region={bucket.region}
          accountId={bucket.ownerId}
          objectKey={object.key}
          current={object.encryption}
          onClose={() => setModal(null)}
          onSaved={() => {
            if (explicitVersion) router.push(objectPageHref(bucket.name, object.key));
            router.refresh();
          }}
        />
      )}
      {modal === "metadata" && (
        <EditObjectMetadataModal
          bucket={bucket.name}
          obj={object}
          onClose={() => setModal(null)}
          onSaved={() => {
            if (explicitVersion) router.push(objectPageHref(bucket.name, object.key));
            router.refresh();
          }}
        />
      )}
      {modal === "tags" && (
        <EditObjectTagsModal
          bucket={bucket.name}
          objectKey={object.key}
          versionId={versionParam}
          currentTags={object.tags}
          onClose={() => setModal(null)}
          onSaved={() => router.refresh()}
        />
      )}
      {modal === "acl" && (
        <EditObjectAclModal
          bucket={bucket.name}
          obj={object}
          versionId={versionParam}
          onClose={() => setModal(null)}
          onSaved={() => router.refresh()}
        />
      )}
      {modal === "make-public" && (
        <MakePublicAclModal
          bucket={bucket.name}
          objectKey={object.key}
          versionId={versionParam}
          onClose={() => setModal(null)}
          onSaved={() => router.refresh()}
        />
      )}
      {modal === "retention" && (
        <EditObjectRetentionModal
          bucket={bucket.name}
          obj={object}
          versionId={versionParam}
          onClose={() => setModal(null)}
          onSaved={() => router.refresh()}
        />
      )}
      {modal === "legal-hold" && (
        <EditObjectLegalHoldModal
          bucket={bucket.name}
          obj={object}
          versionId={versionParam}
          onClose={() => setModal(null)}
          onSaved={() => router.refresh()}
        />
      )}
      {modal === "delete" && (
        <DeleteObjectsModal
          bucket={bucket.name}
          items={
            explicitVersion
              ? [{ key: object.key, versionId: object.versionId, deleteMarker: object.deleteMarker }]
              : [{ key: object.key }]
          }
          permanent={bucket.versioning === "Unversioned" || explicitVersion}
          objectLockEnabled={bucket.objectLock.enabled}
          isOwner={isOwner}
          onClose={() => setModal(null)}
          onDeleted={() => {
            router.push(bucketHref(bucket.name, { prefix: parentPrefix || undefined }));
            router.refresh();
          }}
        />
      )}
      {versionRestoreTarget && (
        <InitiateRestoreModal
          bucket={bucket.name}
          obj={versionRestoreTarget}
          versionId={versionRestoreTarget.versionId}
          onClose={() => setVersionRestoreTarget(null)}
          onRestored={() => {
            setVersionRestoreTarget(null);
            router.refresh();
          }}
        />
      )}
      {versionDeleteTarget && (
        <DeleteObjectsModal
          bucket={bucket.name}
          items={[
            {
              key: versionDeleteTarget.key,
              versionId: versionDeleteTarget.versionId,
              deleteMarker: versionDeleteTarget.deleteMarker,
            },
          ]}
          permanent
          objectLockEnabled={bucket.objectLock.enabled}
          isOwner={isOwner}
          onClose={() => setVersionDeleteTarget(null)}
          onDeleted={() => {
            const deletedCurrent =
              (versionDeleteTarget.versionId ?? null) === (object.versionId ?? null) &&
              versionDeleteTarget.deleteMarker === object.deleteMarker;
            setVersionDeleteTarget(null);
            if (deletedCurrent && versions.length <= 1) {
              router.push(bucketHref(bucket.name, { prefix: parentPrefix || undefined }));
            } else if (deletedCurrent) {
              router.push(objectPageHref(bucket.name, object.key));
            }
            router.refresh();
          }}
        />
      )}
    </div>
  );
}
