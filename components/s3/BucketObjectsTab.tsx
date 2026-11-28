"use client";

import { copyText } from "@/lib/clipboard";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  Check,
  Copy,
  Download,
  ExternalLink,
  FileText,
  Folder,
  FolderPlus,
  RotateCw,
  Trash2,
  Upload,
} from "lucide-react";
import type { BucketView, FolderView, ListObjectsResult, ObjectView } from "@/lib/s3-types";
import { DropdownMenu, type MenuItem } from "@/components/ec2/DropdownMenu";
import { FilterBar } from "@/components/vpc/VpcDetails";
import { ErrorAlert, Toggle } from "@/components/vpc/ui";
import { btn, btnPrimary } from "@/components/vpc/styles";
import {
  CopyObjectModal,
  CreateFolderModal,
  DeleteObjectsModal,
  EditObjectTagsModal,
  EditStorageClassModal,
  PresignModal,
  type DeleteTarget,
} from "./ObjectModals";
import {
  bucketHref,
  dash,
  formatBytes,
  objectDownloadUrl,
  objectPageHref,
  objectTypeLabel,
  storageClassLabel,
  when,
} from "./format";

type RowItem =
  | { id: string; kind: "folder"; folder: FolderView }
  | { id: string; kind: "object"; obj: ObjectView };

export function BucketObjectsTab({
  bucket,
  initialResult,
  initialVersions,
  buckets,
}: {
  bucket: BucketView;
  initialResult: ListObjectsResult;
  initialVersions: boolean;
  buckets: { name: string; region: string }[];
}) {
  const router = useRouter();
  const [prefix, setPrefix] = useState(initialResult.prefix);
  const [showVersions, setShowVersions] = useState(initialVersions);
  const [folders, setFolders] = useState<FolderView[]>(initialResult.folders);
  const [objects, setObjects] = useState<ObjectView[]>(initialResult.objects);
  const [nextToken, setNextToken] = useState<string | null>(initialResult.nextToken);
  const [filter, setFilter] = useState("");
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copiedKey, setCopiedKey] = useState<"uri" | "url" | null>(null);
  const [modal, setModal] = useState<
    "folder" | "delete" | "presign" | "copy" | "storage-class" | "tags" | null
  >(null);
  const selectAllRef = useRef<HTMLInputElement>(null);

  const syncUrl = useCallback(
    (nextPrefix: string, nextVersions: boolean) => {
      const qs = new URLSearchParams();
      if (nextPrefix) qs.set("prefix", nextPrefix);
      if (nextVersions) qs.set("versions", "1");
      const str = qs.toString();
      router.replace(`/console/s3/buckets/${encodeURIComponent(bucket.name)}${str ? `?${str}` : ""}`, {
        scroll: false,
      });
    },
    [bucket.name, router],
  );

  const fetchList = useCallback(
    async (targetPrefix: string, targetVersions: boolean, token?: string) => {
      if (token) setLoadingMore(true);
      else setLoading(true);
      setError(null);
      try {
        const qs = new URLSearchParams();
        if (targetPrefix) qs.set("prefix", targetPrefix);
        if (targetVersions) qs.set("versions", "1");
        if (token) qs.set("token", token);
        const res = await fetch(
          `/api/s3/buckets/${encodeURIComponent(bucket.name)}/objects?${qs.toString()}`,
          { cache: "no-store" },
        );
        const data = (await res.json().catch(() => ({}))) as Partial<ListObjectsResult> & {
          error?: string;
        };
        if (!res.ok) {
          setError(data.error ?? "Couldn't load objects.");
          return;
        }
        if (token) {
          setFolders((prev) => {
            const seen = new Set(prev.map((f) => f.prefix));
            return [...prev, ...(data.folders ?? []).filter((f) => !seen.has(f.prefix))];
          });
          setObjects((prev) => [...prev, ...(data.objects ?? [])]);
        } else {
          setFolders(data.folders ?? []);
          setObjects(data.objects ?? []);
          setSelectedIds([]);
        }
        setNextToken(data.nextToken ?? null);
      } catch {
        setError("Network error while loading objects.");
      } finally {
        setLoading(false);
        setLoadingMore(false);
      }
    },
    [bucket.name],
  );

  function navigatePrefix(nextPrefix: string) {
    setPrefix(nextPrefix);
    setFilter("");
    syncUrl(nextPrefix, showVersions);
    fetchList(nextPrefix, showVersions);
  }

  function toggleVersions(next: boolean) {
    setShowVersions(next);
    syncUrl(prefix, next);
    fetchList(prefix, next);
  }

  function refresh() {
    fetchList(prefix, showVersions);
    router.refresh();
  }

  const allRows: RowItem[] = [
    ...folders.map((folder) => ({ id: `folder:${folder.prefix}`, kind: "folder" as const, folder })),
    ...objects.map((obj, idx) => ({
      id: `obj:${obj.key}:${obj.versionId ?? "null"}:${obj.deleteMarker ? "dm" : "v"}:${idx}`,
      kind: "object" as const,
      obj,
    })),
  ];

  const trimmedFilter = filter.trim().toLowerCase();
  const visibleRows = trimmedFilter
    ? allRows.filter((r) => {
        if (r.kind === "folder") {
          return (
            r.folder.name.toLowerCase().includes(trimmedFilter) ||
            r.folder.prefix.toLowerCase().includes(trimmedFilter)
          );
        }
        const rel = r.obj.key.startsWith(prefix) ? r.obj.key.slice(prefix.length) : r.obj.key;
        return (
          rel.toLowerCase().includes(trimmedFilter) ||
          r.obj.key.toLowerCase().includes(trimmedFilter)
        );
      })
    : allRows;

  const selectedRows = allRows.filter((r) => selectedIds.includes(r.id));
  const selectedSingle = selectedRows.length === 1 ? selectedRows[0] : null;
  const selectedSingleObj =
    selectedSingle?.kind === "object" && !selectedSingle.obj.deleteMarker
      ? selectedSingle.obj
      : null;

  const visibleSelectedCount = visibleRows.filter((r) => selectedIds.includes(r.id)).length;
  const allVisibleSelected = visibleRows.length > 0 && visibleSelectedCount === visibleRows.length;
  const someVisibleSelected = visibleSelectedCount > 0 && !allVisibleSelected;

  useEffect(() => {
    if (selectAllRef.current) {
      selectAllRef.current.indeterminate = someVisibleSelected;
    }
  }, [someVisibleSelected]);

  function toggleOne(id: string) {
    setSelectedIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  }

  function toggleAllVisible() {
    if (allVisibleSelected) {
      const visibleSet = new Set(visibleRows.map((r) => r.id));
      setSelectedIds((prev) => prev.filter((id) => !visibleSet.has(id)));
    } else {
      setSelectedIds((prev) => [...new Set([...prev, ...visibleRows.map((r) => r.id)])]);
    }
  }

  function copyValue(kind: "uri" | "url") {
    if (!selectedSingle) return;
    let value = "";
    if (kind === "uri") {
      value =
        selectedSingle.kind === "folder"
          ? `s3://${bucket.name}/${selectedSingle.folder.prefix}`
          : selectedSingle.obj.s3Uri;
    } else if (selectedSingleObj) {
      value =
        typeof window !== "undefined" && selectedSingleObj.url.startsWith("/")
          ? `${window.location.origin}${selectedSingleObj.url}`
          : selectedSingleObj.url;
    }
    if (!value) return;
    copyText(value);
    setCopiedKey(kind);
    setTimeout(() => setCopiedKey(null), 1500);
  }

  const deleteTargets: DeleteTarget[] = selectedRows.map((r) => {
    if (r.kind === "folder") {
      return { key: r.folder.prefix, isFolder: true };
    }
    return showVersions
      ? { key: r.obj.key, versionId: r.obj.versionId, deleteMarker: r.obj.deleteMarker }
      : { key: r.obj.key };
  });

  const isPermanentDelete =
    bucket.versioning === "Unversioned" ||
    showVersions ||
    deleteTargets.some((t) => t.versionId !== undefined);

  const actionItems: MenuItem[] = [
    {
      id: "presign",
      label: "Share with a presigned URL",
      disabled: !selectedSingleObj,
      onSelect: () => setModal("presign"),
    },
    {
      id: "copy",
      label: "Copy",
      disabled: !selectedSingleObj,
      onSelect: () => setModal("copy"),
    },
    {
      id: "storage-class",
      label: "Edit storage class",
      disabled: !selectedSingleObj || !selectedSingleObj.isLatest,
      dividerBefore: true,
      onSelect: () => setModal("storage-class"),
    },
    {
      id: "tags",
      label: "Edit tags",
      disabled: !selectedSingleObj,
      onSelect: () => setModal("tags"),
    },
  ];

  // Build prefix breadcrumbs: bucket / folder / sub
  const prefixParts = prefix ? prefix.replace(/\/+$/, "").split("/").filter(Boolean) : [];
  const uploadHref = `/console/s3/buckets/${encodeURIComponent(bucket.name)}/upload${
    prefix ? `?prefix=${encodeURIComponent(prefix)}` : ""
  }`;

  return (
    <section className="rounded-2xl border border-line bg-white px-5 py-4 shadow-sm">
      <div className="flex flex-wrap items-start gap-3">
        <div>
          <h2 className="text-xl font-bold">
            Objects{" "}
            <span className="font-normal text-muted">
              ({selectedRows.length}/{visibleRows.length})
            </span>
            <span className="ml-2 text-xs font-bold text-link">Info</span>
          </h2>
          <p className="mt-0.5 text-sm text-[#414d5c]">
            Objects are the fundamental entities stored in Amazon S3.
          </p>
        </div>

        <div className="ml-auto flex flex-wrap items-center gap-2">
          <button
            type="button"
            className={`${btn} px-2 py-1.5`}
            aria-label="Refresh objects"
            disabled={loading}
            onClick={refresh}
          >
            <RotateCw size={15} className={loading ? "animate-spin" : ""} />
          </button>
          <button
            type="button"
            className={btn}
            disabled={!selectedSingle}
            onClick={() => copyValue("uri")}
          >
            {copiedKey === "uri" ? (
              <>
                <Check size={14} className="text-[#00802f]" aria-hidden /> Copied URI
              </>
            ) : (
              <>
                <Copy size={14} aria-hidden /> Copy S3 URI
              </>
            )}
          </button>
          <button
            type="button"
            className={btn}
            disabled={!selectedSingleObj}
            onClick={() => copyValue("url")}
          >
            {copiedKey === "url" ? (
              <>
                <Check size={14} className="text-[#00802f]" aria-hidden /> Copied URL
              </>
            ) : (
              <>
                <Copy size={14} aria-hidden /> Copy URL
              </>
            )}
          </button>
          {selectedSingleObj ? (
            <a
              href={objectDownloadUrl(bucket.name, selectedSingleObj.key, {
                versionId: showVersions ? selectedSingleObj.versionId : undefined,
              })}
              download
              className={btn}
            >
              <Download size={14} aria-hidden /> Download
            </a>
          ) : (
            <button type="button" className={btn} disabled>
              <Download size={14} aria-hidden /> Download
            </button>
          )}
          {selectedSingleObj ? (
            <a
              href={objectDownloadUrl(bucket.name, selectedSingleObj.key, {
                versionId: showVersions ? selectedSingleObj.versionId : undefined,
                inline: true,
              })}
              target="_blank"
              rel="noreferrer"
              className={btn}
            >
              <ExternalLink size={14} aria-hidden /> Open
            </a>
          ) : (
            <button type="button" className={btn} disabled>
              <ExternalLink size={14} aria-hidden /> Open
            </button>
          )}
          <button
            type="button"
            className={btn}
            disabled={selectedRows.length === 0}
            onClick={() => setModal("delete")}
          >
            <Trash2 size={14} aria-hidden /> Delete
          </button>
          <DropdownMenu
            label="Actions"
            items={actionItems}
            footerHint={!selectedSingleObj ? "Select a single object to use actions." : undefined}
          />
          <button type="button" className={btn} onClick={() => setModal("folder")}>
            <FolderPlus size={14} aria-hidden /> Create folder
          </button>
          <Link href={uploadHref} className={btnPrimary}>
            <Upload size={14} aria-hidden /> Upload
          </Link>
        </div>
      </div>

      {/* Prefix breadcrumb + Show versions toggle */}
      <div className="mt-3 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-line bg-[#f9f9fa] px-3.5 py-2 text-sm">
        <nav aria-label="Object prefix path" className="flex flex-wrap items-center gap-1.5 min-w-0">
          <button
            type="button"
            onClick={() => navigatePrefix("")}
            className={`font-semibold hover:text-link hover:underline ${
              prefix === "" ? "text-[#0f141a]" : "text-link"
            }`}
          >
            {bucket.name}
          </button>
          {prefixParts.map((part, idx) => {
            const target = `${prefixParts.slice(0, idx + 1).join("/")}/`;
            const isLast = idx === prefixParts.length - 1;
            return (
              <span key={target} className="flex items-center gap-1.5">
                <span className="text-black/40">/</span>
                {isLast ? (
                  <span className="font-semibold text-[#0f141a] break-all">{part}</span>
                ) : (
                  <button
                    type="button"
                    onClick={() => navigatePrefix(target)}
                    className="text-link hover:underline break-all"
                  >
                    {part}
                  </button>
                )}
              </span>
            );
          })}
        </nav>

        <Toggle checked={showVersions} onChange={toggleVersions} label="Show versions" />
      </div>

      <div className="mt-3">
        <ErrorAlert message={error} />
        <FilterBar
          value={filter}
          onChange={setFilter}
          placeholder="Find objects by prefix"
        />
      </div>

      <div className="mt-2 overflow-x-auto">
        <table className="w-full min-w-[740px] text-sm">
          <thead>
            <tr className="border-b border-[#c6c6cd] text-left">
              <th className="w-10 py-2 pl-3">
                <input
                  ref={selectAllRef}
                  type="checkbox"
                  checked={allVisibleSelected}
                  disabled={visibleRows.length === 0}
                  onChange={toggleAllVisible}
                  aria-label="Select all objects"
                />
              </th>
              <th className="whitespace-nowrap px-3 py-2 font-bold">Name</th>
              {showVersions && (
                <th className="whitespace-nowrap border-l border-line px-3 py-2 font-bold">
                  Version ID
                </th>
              )}
              <th className="whitespace-nowrap border-l border-line px-3 py-2 font-bold">Type</th>
              <th className="whitespace-nowrap border-l border-line px-3 py-2 font-bold">
                Last modified
              </th>
              <th className="whitespace-nowrap border-l border-line px-3 py-2 font-bold">Size</th>
              <th className="whitespace-nowrap border-l border-line px-3 py-2 font-bold">
                Storage class
              </th>
            </tr>
          </thead>
          <tbody>
            {visibleRows.map((row) => {
              const on = selectedIds.includes(row.id);
              if (row.kind === "folder") {
                return (
                  <tr
                    key={row.id}
                    onClick={() => toggleOne(row.id)}
                    className={`cursor-pointer border-b border-line ${
                      on
                        ? "bg-[#f0f7ff] outline outline-2 -outline-offset-2 outline-link"
                        : "hover:bg-[#f9f9fa]"
                    }`}
                  >
                    <td className="py-2 pl-3">
                      <input
                        type="checkbox"
                        checked={on}
                        onChange={() => toggleOne(row.id)}
                        onClick={(e) => e.stopPropagation()}
                        aria-label={`Select folder ${row.folder.name}`}
                      />
                    </td>
                    <td className="whitespace-nowrap px-3 py-2">
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          navigatePrefix(row.folder.prefix);
                        }}
                        className="inline-flex items-center gap-2 font-semibold text-link hover:underline"
                      >
                        <Folder size={15} className="shrink-0 text-[#414d5c]" aria-hidden />
                        {row.folder.name}/
                      </button>
                    </td>
                    {showVersions && <td className="whitespace-nowrap px-3 py-2 text-muted">{dash}</td>}
                    <td className="whitespace-nowrap px-3 py-2 text-muted">Folder</td>
                    <td className="whitespace-nowrap px-3 py-2 text-muted">{dash}</td>
                    <td className="whitespace-nowrap px-3 py-2 text-muted">{dash}</td>
                    <td className="whitespace-nowrap px-3 py-2 text-muted">{dash}</td>
                  </tr>
                );
              }

              const obj = row.obj;
              const displayName = obj.key.startsWith(prefix) ? obj.key.slice(prefix.length) : obj.key;
              return (
                <tr
                  key={row.id}
                  onClick={() => toggleOne(row.id)}
                  className={`cursor-pointer border-b border-line ${
                    on
                      ? "bg-[#f0f7ff] outline outline-2 -outline-offset-2 outline-link"
                      : "hover:bg-[#f9f9fa]"
                  }`}
                >
                  <td className="py-2 pl-3">
                    <input
                      type="checkbox"
                      checked={on}
                      onChange={() => toggleOne(row.id)}
                      onClick={(e) => e.stopPropagation()}
                      aria-label={`Select object ${obj.key}`}
                    />
                  </td>
                  <td className="whitespace-nowrap px-3 py-2">
                    <span className="inline-flex items-center gap-2">
                      <FileText size={15} className="shrink-0 text-muted" aria-hidden />
                      {obj.deleteMarker ? (
                        <span className="text-muted line-through">{displayName || obj.key}</span>
                      ) : (
                        <Link
                          href={objectPageHref(
                            bucket.name,
                            obj.key,
                            showVersions ? obj.versionId : undefined,
                          )}
                          onClick={(e) => e.stopPropagation()}
                          className="font-medium text-link underline decoration-1 underline-offset-2 hover:text-[#065299]"
                        >
                          {displayName || obj.key}
                        </Link>
                      )}
                      {obj.deleteMarker && (
                        <span className="rounded-full bg-[#fff2f2] px-2 py-0.5 text-[11px] font-bold text-[#b80000]">
                          Delete marker
                        </span>
                      )}
                      {showVersions && obj.isLatest && !obj.deleteMarker && (
                        <span className="rounded-full bg-[#e6f2ff] px-2 py-0.5 text-[11px] font-semibold text-link">
                          Latest
                        </span>
                      )}
                    </span>
                  </td>
                  {showVersions && (
                    <td className="whitespace-nowrap px-3 py-2 font-mono text-xs text-muted">
                      {obj.versionId ?? "null"}
                    </td>
                  )}
                  <td className="whitespace-nowrap px-3 py-2 text-muted">
                    {obj.deleteMarker ? "Delete marker" : objectTypeLabel(obj.key, obj.contentType)}
                  </td>
                  <td className="whitespace-nowrap px-3 py-2">{when(obj.lastModified)}</td>
                  <td className="whitespace-nowrap px-3 py-2">
                    {obj.deleteMarker ? dash : formatBytes(obj.sizeBytes)}
                  </td>
                  <td className="whitespace-nowrap px-3 py-2">
                    {obj.deleteMarker ? dash : storageClassLabel(obj.storageClass)}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>

        {visibleRows.length === 0 && !loading && (
          <div className="py-10 text-center text-sm">
            <p className="font-bold">
              {allRows.length === 0
                ? prefix
                  ? "This folder is empty"
                  : "You don't have any objects in this bucket"
                : "No matching objects"}
            </p>
            <p className="mt-1 text-muted">
              {allRows.length === 0
                ? "Upload files or create a folder to organize your data."
                : "Try clearing or adjusting your prefix filter."}
            </p>
            {allRows.length === 0 && (
              <div className="mt-4 flex flex-wrap justify-center gap-2">
                <button type="button" className={btn} onClick={() => setModal("folder")}>
                  Create folder
                </button>
                <Link href={uploadHref} className={btnPrimary}>
                  Upload
                </Link>
              </div>
            )}
          </div>
        )}

        {nextToken && (
          <div className="mt-4 flex justify-center">
            <button
              type="button"
              className={btn}
              disabled={loadingMore}
              onClick={() => fetchList(prefix, showVersions, nextToken)}
            >
              {loadingMore ? "Loading more…" : "Load more objects"}
            </button>
          </div>
        )}
      </div>

      {/* Sibling modals */}
      {modal === "folder" && (
        <CreateFolderModal
          bucket={bucket.name}
          prefix={prefix}
          onClose={() => setModal(null)}
          onCreated={refresh}
        />
      )}
      {modal === "delete" && deleteTargets.length > 0 && (
        <DeleteObjectsModal
          bucket={bucket.name}
          items={deleteTargets}
          permanent={isPermanentDelete}
          onClose={() => setModal(null)}
          onDeleted={() => {
            setSelectedIds([]);
            refresh();
          }}
        />
      )}
      {modal === "presign" && selectedSingleObj && (
        <PresignModal
          bucket={bucket.name}
          objectKey={selectedSingleObj.key}
          versionId={showVersions ? selectedSingleObj.versionId : undefined}
          onClose={() => setModal(null)}
        />
      )}
      {modal === "copy" && selectedSingleObj && (
        <CopyObjectModal
          sourceBucket={bucket.name}
          objectKey={selectedSingleObj.key}
          versionId={showVersions ? selectedSingleObj.versionId : undefined}
          buckets={buckets}
          onClose={() => setModal(null)}
          onCopied={refresh}
        />
      )}
      {modal === "storage-class" && selectedSingleObj && (
        <EditStorageClassModal
          bucket={bucket.name}
          objectKey={selectedSingleObj.key}
          current={selectedSingleObj.storageClass}
          onClose={() => setModal(null)}
          onSaved={refresh}
        />
      )}
      {modal === "tags" && selectedSingleObj && (
        <EditObjectTagsModal
          bucket={bucket.name}
          objectKey={selectedSingleObj.key}
          versionId={showVersions ? selectedSingleObj.versionId : undefined}
          currentTags={selectedSingleObj.tags}
          onClose={() => setModal(null)}
          onSaved={refresh}
        />
      )}

      {/* Keep bucketHref imported cleanly for navigation helpers */}
      <span className="sr-only" data-bucket-href={bucketHref(bucket.name)} />
    </section>
  );
}
