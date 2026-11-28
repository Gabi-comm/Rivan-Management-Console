"use client";

import { copyText } from "@/lib/clipboard";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import {
  Check,
  Copy,
  Download,
  ExternalLink,
  Globe,
  ShieldCheck,
} from "lucide-react";
import type { BucketView, ObjectView } from "@/lib/s3-types";
import { DropdownMenu, type MenuItem } from "@/components/ec2/DropdownMenu";
import { CopyButton, KeyValue, Panel, Tabs } from "@/components/vpc/ui";
import { btn } from "@/components/vpc/styles";
import {
  CopyObjectModal,
  DeleteObjectsModal,
  EditObjectTagsModal,
  EditStorageClassModal,
  PresignModal,
} from "./ObjectModals";
import {
  bucketHref,
  dash,
  formatBytes,
  objectDownloadUrl,
  objectPageHref,
  objectTypeLabel,
  regionLabel,
  storageClassLabel,
  when,
} from "./format";

const TABS = [
  { id: "properties", label: "Properties" },
  { id: "permissions", label: "Permissions" },
  { id: "versions", label: "Versions" },
];

export function ObjectOverview({
  bucket,
  object,
  versions,
  buckets,
  explicitVersion,
}: {
  bucket: BucketView;
  object: ObjectView;
  versions: ObjectView[];
  buckets: { name: string; region: string }[];
  explicitVersion: boolean;
}) {
  const router = useRouter();
  const [tab, setTab] = useState("properties");
  const [copied, setCopied] = useState<"uri" | "url" | null>(null);
  const [modal, setModal] = useState<"presign" | "storage-class" | "tags" | "copy" | "delete" | null>(null);

  const objectUrl =
    typeof window !== "undefined" && object.url.startsWith("/")
      ? `${window.location.origin}${object.url}`
      : object.url;

  const parentPrefix = object.key.includes("/")
    ? object.key.slice(0, object.key.lastIndexOf("/") + 1)
    : "";

  const isPublic = bucket.access === "Public" && !object.deleteMarker;
  const versionParam = explicitVersion ? object.versionId : undefined;

  function copy(kind: "uri" | "url") {
    const val = kind === "uri" ? object.s3Uri : objectUrl;
    copyText(val);
    setCopied(kind);
    setTimeout(() => setCopied(null), 1500);
  }

  const actions: MenuItem[] = [
    {
      id: "presign",
      label: "Share with a presigned URL",
      disabled: object.deleteMarker,
      onSelect: () => setModal("presign"),
    },
    {
      id: "copy",
      label: "Copy",
      disabled: object.deleteMarker,
      onSelect: () => setModal("copy"),
    },
    {
      id: "storage-class",
      label: "Edit storage class",
      disabled: object.deleteMarker || !object.isLatest,
      dividerBefore: true,
      onSelect: () => setModal("storage-class"),
    },
    {
      id: "tags",
      label: "Edit tags",
      disabled: object.deleteMarker,
      onSelect: () => setModal("tags"),
    },
    {
      id: "delete",
      label: "Delete",
      danger: true,
      dividerBefore: true,
      onSelect: () => setModal("delete"),
    },
  ];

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
          {object.deleteMarker ? (
            <>
              <button type="button" className={btn} disabled>
                <ExternalLink size={14} aria-hidden /> Open
              </button>
              <button type="button" className={btn} disabled>
                <Download size={14} aria-hidden /> Download
              </button>
            </>
          ) : (
            <>
              <a
                href={objectDownloadUrl(bucket.name, object.key, {
                  versionId: versionParam,
                  inline: true,
                })}
                target="_blank"
                rel="noreferrer"
                className={btn}
              >
                <ExternalLink size={14} aria-hidden /> Open
              </a>
              <a
                href={objectDownloadUrl(bucket.name, object.key, {
                  versionId: versionParam,
                })}
                download
                className={btn}
              >
                <Download size={14} aria-hidden /> Download
              </a>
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
          <DropdownMenu label="Object actions" items={actions} />
        </div>
      </div>

      <Tabs tabs={TABS} active={tab} onChange={setTab} />

      {tab === "properties" && (
        <div className="space-y-4">
          <Panel title="Object overview">
            <div className="mt-2 grid gap-x-6 gap-y-4 sm:grid-cols-2 lg:grid-cols-3">
              <KeyValue label="Owner">
                <span className="font-mono text-xs">{bucket.ownerId}</span>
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
              <KeyValue label="Entity tag (Etag)">
                <span className="font-mono text-xs">{object.etag || dash}</span>
              </KeyValue>
              <KeyValue label="Object URL">
                <span className="inline-flex items-start gap-1.5 break-all font-mono text-xs">
                  <CopyButton value={objectUrl} label="" />
                  <a
                    href={object.url}
                    target="_blank"
                    rel="noreferrer"
                    className="text-link underline"
                  >
                    {objectUrl}
                  </a>
                </span>
              </KeyValue>
              <KeyValue label="Storage class">
                <span className="inline-flex items-center gap-2">
                  <span>{storageClassLabel(object.storageClass)}</span>
                  {object.isLatest && !object.deleteMarker && (
                    <button
                      type="button"
                      onClick={() => setModal("storage-class")}
                      className="text-xs font-bold text-link hover:underline"
                    >
                      Edit
                    </button>
                  )}
                </span>
              </KeyValue>
              <KeyValue label="Version ID">
                <span className="font-mono text-xs">{object.versionId ?? "null"}</span>
              </KeyValue>
            </div>
          </Panel>

          <Panel
            title="Tags"
            count={`(${object.tags.length})`}
            actions={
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

          <Panel title="Metadata" count={`(${1 + metadataEntries.length})`}>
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
                    <td className="py-2 pr-4 font-mono text-xs">{object.contentType}</td>
                  </tr>
                  {metadataEntries.map(([k, v]) => (
                    <tr key={k} className="border-b border-line last:border-0">
                      <td className="whitespace-nowrap py-2 pr-4 text-muted">User defined</td>
                      <td className="whitespace-nowrap py-2 pr-4 font-mono text-xs">
                        x-rivan-meta-{k}
                      </td>
                      <td className="py-2 pr-4 font-mono text-xs break-all">{v}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Panel>
        </div>
      )}

      {tab === "permissions" && (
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
                    Bucket <b>{bucket.name}</b> has status <b>Public</b>: Block Public Access permits public bucket
                    policies and the bucket policy grants anonymous access. Requests to the Object URL or static
                    website endpoint can read objects matched by the policy.
                  </p>
                </div>
              </div>
            ) : (
              <div className="flex items-start gap-3 rounded-xl border border-[#b7e4c7] bg-[#f2fcf3] p-4 text-[#00592b]">
                <ShieldCheck size={18} className="mt-0.5 shrink-0" aria-hidden />
                <div>
                  <p className="font-bold">This object is not publicly accessible</p>
                  <p className="mt-1 text-xs leading-relaxed">
                    Bucket access is <b>{bucket.access}</b>. Anonymous requests to the Object URL are denied.
                    {bucket.blockPublicAccess.blockPublicPolicy || bucket.blockPublicAccess.restrictPublicBuckets
                      ? " Block Public Access settings on this bucket restrict public bucket policies."
                      : " No bucket policy currently grants public read access."}{" "}
                    To share temporary access with someone without making the bucket public, use{" "}
                    <b>Object actions → Share with a presigned URL</b>.
                  </p>
                </div>
              </div>
            )}

            <div className="rounded-xl border border-line bg-[#f9f9fa] p-3.5 text-xs text-[#414d5c]">
              <p className="font-bold text-[#0f141a]">Object ACLs disabled (BucketOwnerEnforced)</p>
              <p className="mt-0.5">
                Access to objects in this bucket is controlled solely by the bucket policy and account ownership.
              </p>
            </div>
          </div>
        </Panel>
      )}

      {tab === "versions" && (
        <Panel title="Object versions" count={`(${versions.length})`}>
          <p className="text-xs text-[#414d5c]">
            All stored versions and delete markers for <code className="break-all">{object.key}</code>.
          </p>
          <div className="mt-3 overflow-x-auto">
            <table className="w-full min-w-[680px] text-sm">
              <thead>
                <tr className="border-b border-[#c6c6cd] text-left">
                  <th className="py-2 pr-4 font-bold">Version ID</th>
                  <th className="py-2 pr-4 font-bold">Status</th>
                  <th className="py-2 pr-4 font-bold">Last modified</th>
                  <th className="py-2 pr-4 font-bold">Size</th>
                  <th className="py-2 pr-4 font-bold">Storage class</th>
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
                      <td className="whitespace-nowrap py-2 text-right">
                        {!v.deleteMarker && (
                          <a
                            href={objectDownloadUrl(bucket.name, v.key, { versionId: v.versionId })}
                            download
                            className="text-xs font-bold text-link hover:underline"
                          >
                            Download
                          </a>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </Panel>
      )}

      {/* Sibling modals */}
      {modal === "presign" && (
        <PresignModal
          bucket={bucket.name}
          objectKey={object.key}
          versionId={versionParam}
          onClose={() => setModal(null)}
        />
      )}
      {modal === "copy" && (
        <CopyObjectModal
          sourceBucket={bucket.name}
          objectKey={object.key}
          versionId={versionParam}
          buckets={buckets}
          onClose={() => setModal(null)}
          onCopied={() => router.refresh()}
        />
      )}
      {modal === "storage-class" && (
        <EditStorageClassModal
          bucket={bucket.name}
          objectKey={object.key}
          current={object.storageClass}
          onClose={() => setModal(null)}
          onSaved={() => router.refresh()}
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
      {modal === "delete" && (
        <DeleteObjectsModal
          bucket={bucket.name}
          items={
            explicitVersion
              ? [{ key: object.key, versionId: object.versionId, deleteMarker: object.deleteMarker }]
              : [{ key: object.key }]
          }
          permanent={bucket.versioning === "Unversioned" || explicitVersion}
          onClose={() => setModal(null)}
          onDeleted={() => {
            router.push(bucketHref(bucket.name, { prefix: parentPrefix || undefined }));
            router.refresh();
          }}
        />
      )}
    </div>
  );
}
