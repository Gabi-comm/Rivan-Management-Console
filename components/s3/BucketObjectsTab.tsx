"use client";

import { InfoLink } from "@/components/console/InfoLink";
import { copyText } from "@/lib/clipboard";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  AlertTriangle,
  Archive,
  ArrowDown,
  ArrowUp,
  Check,
  Copy,
  Download,
  ExternalLink,
  FileText,
  Folder,
  FolderPlus,
  Lock,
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
  BulkCopyMoveModal,
  CalculateSizeModal,
  CopyObjectModal,
  CreateFolderModal,
  DeleteObjectsModal,
  DownloadAsModal,
  MoveObjectModal,
  PresignModal,
  RenameObjectModal,
  type DeleteTarget,
} from "./ObjectModals";
import {
  dash,
  downloadObjectAs,
  formatBytes,
  formatS3Error,
  isArchiveStorageClass,
  objectDownloadUrl,
  objectPageHref,
  objectTypeLabel,
  storageClassLabel,
  when,
} from "./format";

type RowItem =
  | { id: string; kind: "folder"; folder: FolderView }
  | { id: string; kind: "object"; obj: ObjectView };

type ObjectSortKey = "name" | "lastModified" | "sizeBytes" | "storageClass";

type ModalKind =
  | "folder"
  | "delete"
  | "presign"
  | "copy"
  | "move"
  | "bulk-copy"
  | "bulk-move"
  | "rename"
  | "download-as"
  | "calc-size"
  | "restore"
  | "storage-class"
  | "encryption"
  | "metadata"
  | "tags"
  | "acl"
  | "make-public"
  | "retention"
  | "legal-hold"
  | null;

export function BucketObjectsTab({
  bucket,
  isOwner = true,
  initialResult,
  initialError = null,
  initialVersions,
  buckets,
}: {
  bucket: BucketView;
  isOwner?: boolean;
  initialResult: ListObjectsResult;
  initialError?: string | null;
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
  const [serverSearch, setServerSearch] = useState("");
  const [sortKey, setSortKey] = useState<ObjectSortKey>("name");
  const [sortDir, setSortDir] = useState<"asc" | "desc">("asc");
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(initialError);
  const [copiedKey, setCopiedKey] = useState<"uri" | "url" | null>(null);
  const [modal, setModal] = useState<ModalKind>(null);
  const selectAllRef = useRef<HTMLInputElement>(null);

  const [prevInitialResult, setPrevInitialResult] = useState(initialResult);
  const [prevInitialVersions, setPrevInitialVersions] = useState(initialVersions);

  if (initialResult !== prevInitialResult || initialVersions !== prevInitialVersions) {
    setPrevInitialResult(initialResult);
    setPrevInitialVersions(initialVersions);
    setPrefix(initialResult.prefix);
    setShowVersions(initialVersions);
    setFolders(initialResult.folders);
    setObjects(initialResult.objects);
    setNextToken(initialResult.nextToken);
    setSelectedIds([]);
  }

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
    async (targetPrefix: string, targetVersions: boolean, token?: string, search?: string) => {
      if (token) setLoadingMore(true);
      else setLoading(true);
      setError(null);
      try {
        const qs = new URLSearchParams();
        if (targetPrefix) qs.set("prefix", targetPrefix);
        if (targetVersions) qs.set("versions", "1");
        if (token) qs.set("token", token);
        if (search?.trim()) qs.set("search", search.trim());
        const res = await fetch(
          `/api/s3/buckets/${encodeURIComponent(bucket.name)}/objects?${qs.toString()}`,
          { cache: "no-store" },
        );
        const data = (await res.json().catch(() => ({}))) as Partial<ListObjectsResult> & {
          error?: string;
        };
        if (!res.ok) {
          setError(formatS3Error(res.status, data.error, "Couldn't load objects."));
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
    setServerSearch("");
    syncUrl(nextPrefix, showVersions);
    fetchList(nextPrefix, showVersions);
  }

  function toggleVersions(next: boolean) {
    setShowVersions(next);
    syncUrl(prefix, next);
    fetchList(prefix, next, undefined, serverSearch);
  }

  function refresh() {
    fetchList(prefix, showVersions, undefined, serverSearch);
    router.refresh();
  }

  function toggleSort(key: ObjectSortKey) {
    if (sortKey === key) {
      setSortDir((d) => (d === "asc" ? "desc" : "asc"));
    } else {
      setSortKey(key);
      setSortDir(key === "lastModified" || key === "sizeBytes" ? "desc" : "asc");
    }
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
  const filteredRows = trimmedFilter
    ? allRows.filter((r) => {
        if (r.kind === "folder") {
          return (
            r.folder.name.toLowerCase().includes(trimmedFilter) ||
            r.folder.prefix.toLowerCase().includes(trimmedFilter)
          );
        }
        const rel = r.obj.key.startsWith(prefix) ? r.obj.key.slice(prefix.length) : r.obj.key;
        return rel.toLowerCase().includes(trimmedFilter) || r.obj.key.toLowerCase().includes(trimmedFilter);
      })
    : allRows;

  const mul = sortDir === "asc" ? 1 : -1;
  const visibleRows = [...filteredRows].sort((a, b) => {
    if (a.kind !== b.kind) return a.kind === "folder" ? -1 : 1;
    if (a.kind === "folder" && b.kind === "folder") {
      return a.folder.name.localeCompare(b.folder.name) * mul;
    }
    if (a.kind === "object" && b.kind === "object") {
      switch (sortKey) {
        case "lastModified":
          return (a.obj.lastModified - b.obj.lastModified) * mul;
        case "sizeBytes":
          return (a.obj.sizeBytes - b.obj.sizeBytes) * mul;
        case "storageClass":
          return a.obj.storageClass.localeCompare(b.obj.storageClass) * mul;
        default:
          return a.obj.key.localeCompare(b.obj.key) * mul;
      }
    }
    return 0;
  });

  const selectedRows = allRows.filter((r) => selectedIds.includes(r.id));
  const selectedSingle = selectedRows.length === 1 ? selectedRows[0] : null;
  const selectedSingleObj =
    selectedSingle?.kind === "object" && !selectedSingle.obj.deleteMarker ? selectedSingle.obj : null;
  const selectedReadableObjects = selectedRows
    .filter((r): r is Extract<RowItem, { kind: "object" }> => r.kind === "object" && !r.obj.deleteMarker && r.obj.readable)
    .map((r) => r.obj);
  const canBulkCopy =
    selectedRows.length > 1 && selectedRows.every((r) => r.kind === "object" && !r.obj.deleteMarker && r.obj.readable);
  const canBulkMove =
    selectedRows.length > 1 &&
    selectedRows.every((r) => r.kind === "object" && !r.obj.deleteMarker && r.obj.isLatest && r.obj.readable);
  const singleUnrestored = !!selectedSingleObj && !selectedSingleObj.readable;
  const canRestoreSingle =
    !!selectedSingleObj &&
    !selectedSingleObj.restore?.ongoing &&
    (isArchiveStorageClass(selectedSingleObj.storageClass) ||
      selectedSingleObj.tieringTier === "ARCHIVE_ACCESS" ||
      selectedSingleObj.tieringTier === "DEEP_ARCHIVE_ACCESS");
  const canEditAclSingle = !!selectedSingleObj && bucket.objectOwnership !== "BucketOwnerEnforced";
  const canMakePublicAcl =
    canEditAclSingle && !bucket.effectiveBlockPublicAccess.blockPublicAcls;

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
    if (r.kind === "folder") return { key: r.folder.prefix, isFolder: true };
    return showVersions
      ? { key: r.obj.key, versionId: r.obj.versionId, deleteMarker: r.obj.deleteMarker }
      : { key: r.obj.key };
  });

  const isPermanentDelete =
    bucket.versioning === "Unversioned" ||
    showVersions ||
    deleteTargets.some((t) => t.versionId !== undefined);

  const singleDownloadHref = selectedSingleObj
    ? objectDownloadUrl(bucket.name, selectedSingleObj.key, {
        versionId: showVersions ? selectedSingleObj.versionId : undefined,
      })
    : "";
  const singleOpenHref = selectedSingleObj
    ? objectDownloadUrl(bucket.name, selectedSingleObj.key, {
        versionId: showVersions ? selectedSingleObj.versionId : undefined,
        inline: true,
      })
    : "";

  async function handleDownloadSingle() {
    if (!selectedSingleObj || singleUnrestored) return;
    if (isOwner) {
      const a = document.createElement("a");
      a.href = singleDownloadHref;
      a.download = "";
      a.click();
      return;
    }
    setError(null);
    const filename = selectedSingleObj.key.split("/").pop() || "download";
    const res = await downloadObjectAs(singleDownloadHref, filename);
    if (!res.ok) {
      setError(res.error ?? "Couldn't download object.");
    }
  }

  const actionItems: MenuItem[] = [
    {
      id: "download",
      label: "Download",
      disabled: !selectedSingleObj || singleUnrestored,
      onSelect: handleDownloadSingle,
    },
    {
      id: "download-as",
      label: "Download as",
      disabled: !selectedSingleObj || singleUnrestored,
      onSelect: () => setModal("download-as"),
    },
    {
      id: "open",
      label: "Open",
      disabled: !selectedSingleObj || singleUnrestored,
      onSelect: () => window.open(singleOpenHref, "_blank", "noopener,noreferrer"),
    },
    {
      id: "presign",
      label: "Share with a presigned URL",
      disabled: !selectedSingleObj || singleUnrestored,
      onSelect: () => setModal("presign"),
    },
    {
      id: "calc-size",
      label: "Calculate total size",
      dividerBefore: true,
      onSelect: () => setModal("calc-size"),
    },
    {
      id: "copy",
      label: canBulkCopy ? `Copy (${selectedReadableObjects.length} objects)` : "Copy",
      disabled: !(selectedSingleObj && !singleUnrestored) && !canBulkCopy,
      onSelect: () => setModal(canBulkCopy ? "bulk-copy" : "copy"),
    },
    {
      id: "move",
      label: canBulkMove ? `Move (${selectedReadableObjects.length} objects)` : "Move",
      disabled: !(selectedSingleObj && selectedSingleObj.isLatest && !singleUnrestored) && !canBulkMove,
      onSelect: () => setModal(canBulkMove ? "bulk-move" : "move"),
    },
    {
      id: "rename",
      label: "Rename object",
      disabled: !selectedSingleObj || !selectedSingleObj.isLatest || singleUnrestored,
      onSelect: () => setModal("rename"),
    },
    ...(isOwner
      ? ([
          {
            id: "restore",
            label: "Initiate restore",
            disabled: !canRestoreSingle,
            dividerBefore: true,
            onSelect: () => setModal("restore"),
          },
          {
            id: "storage-class",
            label: "Edit storage class",
            disabled: !selectedSingleObj || !selectedSingleObj.isLatest || singleUnrestored,
            dividerBefore: true,
            onSelect: () => setModal("storage-class"),
          },
          {
            id: "encryption",
            label: "Edit server-side encryption",
            disabled: !selectedSingleObj || !selectedSingleObj.isLatest || singleUnrestored,
            onSelect: () => setModal("encryption"),
          },
          {
            id: "metadata",
            label: "Edit metadata",
            disabled: !selectedSingleObj || !selectedSingleObj.isLatest || singleUnrestored,
            onSelect: () => setModal("metadata"),
          },
          {
            id: "tags",
            label: "Edit tags",
            disabled: !selectedSingleObj,
            onSelect: () => setModal("tags"),
          },
          {
            id: "acl",
            label: "Edit ACL",
            disabled: !canEditAclSingle,
            dividerBefore: true,
            onSelect: () => setModal("acl"),
          },
          {
            id: "make-public",
            label: "Make public using ACL",
            disabled: !canMakePublicAcl,
            onSelect: () => setModal("make-public"),
          },
        ] satisfies MenuItem[])
      : []),
    {
      id: "copy-uri",
      label: "Copy S3 URI",
      disabled: !selectedSingle,
      dividerBefore: !isOwner,
      onSelect: () => copyValue("uri"),
    },
    {
      id: "copy-url",
      label: "Copy URL",
      disabled: !selectedSingleObj,
      onSelect: () => copyValue("url"),
    },
    ...(isOwner
      ? ([
          {
            id: "retention",
            label: "Edit Object Lock retention",
            disabled: !selectedSingleObj || !bucket.objectLock.enabled,
            dividerBefore: true,
            onSelect: () => setModal("retention"),
          },
          {
            id: "legal-hold",
            label: "Edit legal hold",
            disabled: !selectedSingleObj || !bucket.objectLock.enabled,
            onSelect: () => setModal("legal-hold"),
          },
        ] satisfies MenuItem[])
      : []),
    {
      id: "delete",
      label: "Delete",
      disabled: selectedRows.length === 0,
      danger: true,
      dividerBefore: true,
      onSelect: () => setModal("delete"),
    },
  ];

  const prefixParts = prefix ? prefix.replace(/\/+$/, "").split("/").filter(Boolean) : [];
  const uploadHref = `/console/s3/buckets/${encodeURIComponent(bucket.name)}/upload${
    prefix ? `?prefix=${encodeURIComponent(prefix)}` : ""
  }`;

  const selectedFolderPrefixes = selectedRows
    .filter((r): r is Extract<RowItem, { kind: "folder" }> => r.kind === "folder")
    .map((r) => r.folder.prefix);
  const selectedObjectsForSize = selectedRows
    .filter((r): r is Extract<RowItem, { kind: "object" }> => r.kind === "object" && !r.obj.deleteMarker)
    .map((r) => ({ key: r.obj.key, sizeBytes: r.obj.sizeBytes }));

  return (
    <section className="rounded-2xl border border-line bg-white px-5 py-4 shadow-sm">
      <div className="flex flex-wrap items-start gap-3">
        <div>
          <h2 className="text-xl font-bold">
            Objects{" "}
            <span className="font-normal text-muted">
              ({selectedRows.length}/{visibleRows.length})
            </span>
            <InfoLink topic="objects" />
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
          <button type="button" className={btn} disabled={!selectedSingle} onClick={() => copyValue("uri")}>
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
          <button type="button" className={btn} disabled={!selectedSingleObj} onClick={() => copyValue("url")}>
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
          {selectedSingleObj && !singleUnrestored ? (
            isOwner ? (
              <a href={singleDownloadHref} download className={btn}>
                <Download size={14} aria-hidden /> Download
              </a>
            ) : (
              <button type="button" className={btn} onClick={handleDownloadSingle}>
                <Download size={14} aria-hidden /> Download
              </button>
            )
          ) : (
            <button
              type="button"
              className={btn}
              disabled
              title={
                singleUnrestored
                  ? "Objects in Glacier Flexible Retrieval or Glacier Deep Archive must be restored before downloading."
                  : undefined
              }
            >
              <Download size={14} aria-hidden /> Download
            </button>
          )}
          {selectedSingleObj && !singleUnrestored ? (
            <a href={singleOpenHref} target="_blank" rel="noreferrer" className={btn}>
              <ExternalLink size={14} aria-hidden /> Open
            </a>
          ) : (
            <button
              type="button"
              className={btn}
              disabled
              title={
                singleUnrestored
                  ? "Objects in Glacier Flexible Retrieval or Glacier Deep Archive must be restored before opening."
                  : undefined
              }
            >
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
            widthClass="w-64"
            footerHint={!selectedSingleObj ? "Select a single object for object-specific actions." : undefined}
          />
          <button type="button" className={btn} onClick={() => setModal("folder")}>
            <FolderPlus size={14} aria-hidden /> Create folder
          </button>
          <Link href={uploadHref} className={btnPrimary}>
            <Upload size={14} aria-hidden /> Upload
          </Link>
        </div>
      </div>

      {singleUnrestored && selectedSingleObj && (
        <div
          role="status"
          className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-lg border-l-4 border-[#d4a017] bg-[#fffce9] px-3.5 py-2 text-xs text-[#664900]"
        >
          <span className="flex items-center gap-2">
            <AlertTriangle size={14} className="shrink-0" aria-hidden />
            <span>
              <b>{selectedSingleObj.key}</b> is stored in <b>{storageClassLabel(selectedSingleObj.storageClass)}</b>{" "}
              and is not currently readable.{" "}
              {selectedSingleObj.restore?.ongoing
                ? `Restore in progress (${selectedSingleObj.restore.tier} tier).`
                : "Initiate a restore before opening or downloading."}
            </span>
          </span>
          {isOwner && !selectedSingleObj.restore?.ongoing && (
            <button type="button" className={btn} onClick={() => setModal("restore")}>
              Initiate restore
            </button>
          )}
        </div>
      )}

      {/* Prefix breadcrumb + Show versions toggle */}
      <div className="mt-3 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-line bg-[#f9f9fa] px-3.5 py-2 text-sm">
        <nav aria-label="Object prefix path" className="flex min-w-0 flex-wrap items-center gap-1.5">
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
                  <span className="break-all font-semibold text-[#0f141a]">{part}</span>
                ) : (
                  <button
                    type="button"
                    onClick={() => navigatePrefix(target)}
                    className="break-all text-link hover:underline"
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
        <div className="flex flex-wrap items-center gap-2">
          <div className="min-w-[220px] flex-1">
            <FilterBar value={filter} onChange={setFilter} placeholder="Find objects by prefix or name" />
          </div>
          {(nextToken || serverSearch) && (
            <>
              <button
                type="button"
                className={btn}
                disabled={loading}
                onClick={() => {
                  setServerSearch(filter.trim());
                  fetchList(prefix, showVersions, undefined, filter.trim());
                }}
              >
                Search entire prefix
              </button>
              {serverSearch && (
                <button
                  type="button"
                  className={btn}
                  disabled={loading}
                  onClick={() => {
                    setFilter("");
                    setServerSearch("");
                    fetchList(prefix, showVersions);
                  }}
                >
                  Clear search
                </button>
              )}
            </>
          )}
        </div>
      </div>

      <div className="mt-2 overflow-x-auto">
        <table className="w-full min-w-[760px] text-sm">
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
              <th className="whitespace-nowrap px-3 py-2 font-bold">
                <button
                  type="button"
                  onClick={() => toggleSort("name")}
                  className="inline-flex items-center gap-1 hover:text-link"
                >
                  Name
                  {sortKey === "name" &&
                    (sortDir === "asc" ? <ArrowUp size={13} aria-hidden /> : <ArrowDown size={13} aria-hidden />)}
                </button>
              </th>
              {showVersions && (
                <th className="whitespace-nowrap border-l border-line px-3 py-2 font-bold">Version ID</th>
              )}
              <th className="whitespace-nowrap border-l border-line px-3 py-2 font-bold">Type</th>
              <th className="whitespace-nowrap border-l border-line px-3 py-2 font-bold">
                <button
                  type="button"
                  onClick={() => toggleSort("lastModified")}
                  className="inline-flex items-center gap-1 hover:text-link"
                >
                  Last modified
                  {sortKey === "lastModified" &&
                    (sortDir === "asc" ? <ArrowUp size={13} aria-hidden /> : <ArrowDown size={13} aria-hidden />)}
                </button>
              </th>
              <th className="whitespace-nowrap border-l border-line px-3 py-2 font-bold">
                <button
                  type="button"
                  onClick={() => toggleSort("sizeBytes")}
                  className="inline-flex items-center gap-1 hover:text-link"
                >
                  Size
                  {sortKey === "sizeBytes" &&
                    (sortDir === "asc" ? <ArrowUp size={13} aria-hidden /> : <ArrowDown size={13} aria-hidden />)}
                </button>
              </th>
              <th className="whitespace-nowrap border-l border-line px-3 py-2 font-bold">
                <button
                  type="button"
                  onClick={() => toggleSort("storageClass")}
                  className="inline-flex items-center gap-1 hover:text-link"
                >
                  Storage class
                  {sortKey === "storageClass" &&
                    (sortDir === "asc" ? <ArrowUp size={13} aria-hidden /> : <ArrowDown size={13} aria-hidden />)}
                </button>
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
                      on ? "bg-[#f0f7ff] outline outline-2 -outline-offset-2 outline-link" : "hover:bg-[#f9f9fa]"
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
              const isLocked = Boolean(obj.objectLock.mode || obj.objectLock.legalHold);
              return (
                <tr
                  key={row.id}
                  onClick={() => toggleOne(row.id)}
                  className={`cursor-pointer border-b border-line ${
                    on ? "bg-[#f0f7ff] outline outline-2 -outline-offset-2 outline-link" : "hover:bg-[#f9f9fa]"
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
                    <span className="inline-flex items-center gap-1.5">
                      <FileText size={15} className="shrink-0 text-muted" aria-hidden />
                      {obj.deleteMarker ? (
                        <span className="text-muted line-through">{displayName || obj.key}</span>
                      ) : (
                        <Link
                          href={objectPageHref(bucket.name, obj.key, showVersions ? obj.versionId : undefined)}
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
                      {!obj.deleteMarker && !obj.readable && (
                        <span className="inline-flex items-center gap-1 rounded-full bg-[#fffce9] px-2 py-0.5 text-[11px] font-semibold text-[#7a5b00]">
                          <Archive size={11} aria-hidden />
                          {obj.restore?.ongoing ? "Restoring" : "Archived"}
                        </span>
                      )}
                      {!obj.deleteMarker && obj.readable && obj.restore && (
                        <span className="rounded-full bg-[#f2fcf3] px-2 py-0.5 text-[11px] font-semibold text-[#006424]">
                          Restored
                        </span>
                      )}
                      {!obj.deleteMarker && isLocked && (
                        <span title="Object Lock protected" className="text-link">
                          <Lock size={13} aria-label="Object Lock protected" />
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
              onClick={() => fetchList(prefix, showVersions, nextToken, serverSearch)}
            >
              {loadingMore ? "Loading more…" : "Load more objects"}
            </button>
          </div>
        )}
      </div>

      {/* Modals */}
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
          versionsMode={showVersions}
          objectLockEnabled={bucket.objectLock.enabled}
          isOwner={isOwner}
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
      {modal === "download-as" && selectedSingleObj && (
        <DownloadAsModal
          downloadUrl={singleDownloadHref}
          defaultFileName={selectedSingleObj.key.split("/").pop() || "download"}
          onClose={() => setModal(null)}
        />
      )}
      {modal === "calc-size" && (
        <CalculateSizeModal
          bucket={bucket.name}
          folderPrefixes={selectedFolderPrefixes}
          selectedObjects={selectedObjectsForSize}
          fallbackPrefix={prefix}
          onClose={() => setModal(null)}
        />
      )}
      {modal === "copy" && selectedSingleObj && (
        <CopyObjectModal
          sourceBucket={bucket.name}
          objectKey={selectedSingleObj.key}
          versionId={showVersions ? selectedSingleObj.versionId : undefined}
          sourceObject={selectedSingleObj}
          buckets={buckets}
          onClose={() => setModal(null)}
          onCopied={refresh}
        />
      )}
      {modal === "move" && selectedSingleObj && (
        <MoveObjectModal
          sourceBucket={bucket.name}
          objectKey={selectedSingleObj.key}
          buckets={buckets}
          onClose={() => setModal(null)}
          onMoved={() => {
            setSelectedIds([]);
            refresh();
          }}
        />
      )}
      {(modal === "bulk-copy" || modal === "bulk-move") && selectedReadableObjects.length > 1 && (
        <BulkCopyMoveModal
          mode={modal === "bulk-copy" ? "copy" : "move"}
          sourceBucket={bucket.name}
          objects={selectedReadableObjects}
          buckets={buckets}
          onClose={() => setModal(null)}
          onDone={() => {
            setSelectedIds([]);
            refresh();
          }}
        />
      )}
      {modal === "rename" && selectedSingleObj && (
        <RenameObjectModal
          bucket={bucket.name}
          objectKey={selectedSingleObj.key}
          onClose={() => setModal(null)}
          onRenamed={() => {
            setSelectedIds([]);
            refresh();
          }}
        />
      )}
      {modal === "acl" && selectedSingleObj && (
        <EditObjectAclModal
          bucket={bucket.name}
          obj={selectedSingleObj}
          versionId={showVersions ? selectedSingleObj.versionId : undefined}
          onClose={() => setModal(null)}
          onSaved={refresh}
        />
      )}
      {modal === "restore" && selectedSingleObj && (
        <InitiateRestoreModal
          bucket={bucket.name}
          obj={selectedSingleObj}
          versionId={showVersions ? selectedSingleObj.versionId : undefined}
          onClose={() => setModal(null)}
          onRestored={refresh}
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
      {modal === "encryption" && selectedSingleObj && (
        <EditObjectEncryptionModal
          bucket={bucket.name}
          region={bucket.region}
          accountId={bucket.ownerId}
          objectKey={selectedSingleObj.key}
          current={selectedSingleObj.encryption}
          onClose={() => setModal(null)}
          onSaved={refresh}
        />
      )}
      {modal === "metadata" && selectedSingleObj && (
        <EditObjectMetadataModal
          bucket={bucket.name}
          obj={selectedSingleObj}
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
      {modal === "make-public" && selectedSingleObj && (
        <MakePublicAclModal
          bucket={bucket.name}
          objectKey={selectedSingleObj.key}
          versionId={showVersions ? selectedSingleObj.versionId : undefined}
          onClose={() => setModal(null)}
          onSaved={refresh}
        />
      )}
      {modal === "retention" && selectedSingleObj && (
        <EditObjectRetentionModal
          bucket={bucket.name}
          obj={selectedSingleObj}
          versionId={showVersions ? selectedSingleObj.versionId : undefined}
          onClose={() => setModal(null)}
          onSaved={refresh}
        />
      )}
      {modal === "legal-hold" && selectedSingleObj && (
        <EditObjectLegalHoldModal
          bucket={bucket.name}
          obj={selectedSingleObj}
          versionId={showVersions ? selectedSingleObj.versionId : undefined}
          onClose={() => setModal(null)}
          onSaved={refresh}
        />
      )}
    </section>
  );
}
