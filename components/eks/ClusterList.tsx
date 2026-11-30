"use client";

import Link from "next/link";
import { useCallback, useEffect, useState, type ReactNode } from "react";
import { AlertTriangle, ArrowDown, ArrowUp, Boxes, Check, Copy, RotateCw, Trash2 } from "lucide-react";
import {
  EKS_ROUTES,
  type EksAvailability,
  type EksCluster,
  type EksLimits,
  type EksListClustersResponse,
} from "@/lib/eks-types";
import { copyText } from "@/lib/clipboard";
import { FilterBar } from "@/components/vpc/VpcDetails";
import { useLastUpdated } from "@/components/vpc/VpcList";
import { ErrorAlert } from "@/components/vpc/ui";
import { btn, btnPrimary } from "@/components/vpc/styles";
import {
  EksLimitBanner,
  EksLimitsBar,
  EksStatusBadge,
  EksUnavailableBanner,
  TypedDeleteModal,
} from "./EksUi";
import {
  clusterHref,
  eksSend,
  endpointAccessLabel,
  isLimitError,
  isTransitionalClusterStatus,
  when,
} from "./format";

type ClusterSortKey = "name" | "status" | "version" | "nodeGroupCount" | "endpointAccess" | "createdAt";

export function ClusterList({ region }: { region: string }) {
  const [clusters, setClusters] = useState<EksCluster[]>([]);
  const [availability, setAvailability] = useState<EksAvailability | null>(null);
  const [limits, setLimits] = useState<EksLimits | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [reloadTick, setReloadTick] = useState(0);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [limitError, setLimitError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [query, setQuery] = useState("");
  const [sortKey, setSortKey] = useState<ClusterSortKey>("createdAt");
  const [sortDir, setSortDir] = useState<"asc" | "desc">("desc");
  const [selectedName, setSelectedName] = useState<string | null>(null);
  const [copiedArn, setCopiedArn] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<EksCluster | null>(null);

  const updated = useLastUpdated();

  const refresh = useCallback(() => {
    setRefreshing(true);
    setReloadTick((t) => t + 1);
  }, []);

  useEffect(() => {
    let active = true;
    (async () => {
      const res = await eksSend(EKS_ROUTES.clusters, "GET");
      if (!active) return;
      setLoading(false);
      setRefreshing(false);
      if (!res.ok) {
        if (isLimitError(res)) {
          setLimitError(res.error ?? "EKS limit exceeded.");
        } else {
          setLoadError(res.error ?? "Couldn't load EKS clusters.");
        }
        return;
      }
      const data = res as unknown as EksListClustersResponse;
      setLoadError(null);
      setClusters(Array.isArray(data.clusters) ? data.clusters : []);
      if (data.availability) setAvailability(data.availability);
      if (data.limits) setLimits(data.limits);
    })();
    return () => {
      active = false;
    };
  }, [reloadTick]);

  const anyBusy = clusters.some((c) => isTransitionalClusterStatus(c.status));
  useEffect(() => {
    if (!anyBusy) return;
    const t = setInterval(() => {
      setReloadTick((n) => n + 1);
    }, 5000);
    return () => clearInterval(t);
  }, [anyBusy]);

  const filtered = clusters.filter((c) =>
    [
      c.name,
      c.id,
      c.status,
      c.version,
      c.arn,
      c.vpcId,
      endpointAccessLabel(c.endpointAccess),
      ...c.tags.map((t) => `${t.key}:${t.value}`),
    ]
      .join(" ")
      .toLowerCase()
      .includes(query.toLowerCase()),
  );

  const rows = [...filtered].sort((a, b) => {
    const mul = sortDir === "asc" ? 1 : -1;
    switch (sortKey) {
      case "name":
        return a.name.localeCompare(b.name) * mul;
      case "status":
        return a.status.localeCompare(b.status) * mul;
      case "version":
        return a.version.localeCompare(b.version, undefined, { numeric: true }) * mul;
      case "nodeGroupCount":
        return (a.nodeGroupCount - b.nodeGroupCount) * mul;
      case "endpointAccess":
        return a.endpointAccess.localeCompare(b.endpointAccess) * mul;
      default:
        return (a.createdAt - b.createdAt) * mul;
    }
  });

  function toggleSort(key: ClusterSortKey) {
    if (sortKey === key) {
      setSortDir((d) => (d === "asc" ? "desc" : "asc"));
    } else {
      setSortKey(key);
      setSortDir(key === "createdAt" || key === "nodeGroupCount" ? "desc" : "asc");
    }
  }

  const selected = clusters.find((c) => c.name === selectedName) ?? null;
  const unavailable = availability !== null && !availability.enabled;
  const createDisabledReason = unavailable ? availability.message : null;

  function copySelectedArn() {
    if (!selected) return;
    copyText(selected.arn);
    setCopiedArn(true);
    setTimeout(() => setCopiedArn(false), 1500);
  }

  async function confirmDelete(cluster: EksCluster): Promise<{ ok: boolean; error?: string }> {
    const res = await eksSend(EKS_ROUTES.cluster(cluster.name), "DELETE");
    if (!res.ok) {
      if (isLimitError(res)) {
        setLimitError(res.error ?? "Limit exceeded.");
      }
      return { ok: false, error: res.error ?? "Couldn't delete cluster." };
    }
    setNotice(`Deleting cluster ${cluster.name}.`);
    setSelectedName(null);
    refresh();
    updated.touch();
    return { ok: true };
  }

  const columns: [string, ClusterSortKey, (c: EksCluster) => ReactNode][] = [
    [
      "Cluster name",
      "name",
      (c) => (
        <Link
          href={clusterHref(c.name)}
          onClick={(e) => e.stopPropagation()}
          className="font-semibold text-link underline decoration-1 underline-offset-2 hover:text-[#065299]"
        >
          {c.name}
        </Link>
      ),
    ],
    ["Status", "status", (c) => <EksStatusBadge status={c.status} />],
    [
      "Kubernetes version",
      "version",
      (c) => (
        <span className="inline-flex items-center gap-1.5">
          <span>{c.version}</span>
          {c.supportType === "EXTENDED" && (
            <span className="rounded bg-[#fffce9] px-1.5 py-0.5 text-[11px] font-semibold text-[#7a5b00]">
              Extended
            </span>
          )}
        </span>
      ),
    ],
    [
      "Compute",
      "nodeGroupCount",
      (c) => (
        <span>
          {c.nodeGroupCount} {c.nodeGroupCount === 1 ? "node group" : "node groups"} ({c.nodeCount}{" "}
          {c.nodeCount === 1 ? "node" : "nodes"})
        </span>
      ),
    ],
    ["Endpoint access", "endpointAccess", (c) => endpointAccessLabel(c.endpointAccess)],
    ["Created", "createdAt", (c) => when(c.createdAt)],
  ];

  const createButton = createDisabledReason ? (
    <button
      type="button"
      disabled
      title={createDisabledReason}
      className={btnPrimary}
    >
      Create cluster
    </button>
  ) : (
    <Link href="/console/eks/clusters/create" className={btnPrimary}>
      Create cluster
    </Link>
  );

  return (
    <div className="space-y-4 px-4 pb-10 pt-3 sm:px-6">
      <div className="flex flex-wrap items-center gap-3">
        <h1 className="text-2xl font-bold">Amazon EKS</h1>
        <span className="rounded-full border border-line bg-white px-2.5 py-0.5 text-xs font-medium text-[#414d5c]">
          {region}
        </span>
      </div>

      <EksUnavailableBanner availability={availability} />
      <EksLimitBanner message={limitError} onDismiss={() => setLimitError(null)} />
      <ErrorAlert message={loadError} />
      {notice && (
        <div role="status" className="rounded-lg border-l-4 border-link bg-[#f0f7ff] px-4 py-3 text-sm">
          {notice}
        </div>
      )}
      <EksLimitsBar limits={limits} />

      <section className="rounded-2xl border border-line bg-white px-5 py-4 shadow-sm">
        <div className="flex flex-wrap items-start gap-3">
          <div>
            <h2 className="text-xl font-bold">
              Clusters{" "}
              <span className="font-normal text-muted">
                ({selected ? 1 : 0}/{rows.length})
              </span>
            </h2>
            <p className="mt-0.5 text-sm text-[#414d5c]">
              Managed Kubernetes control planes running isolated clusters with Pod Security Admission{" "}
              <code className="font-mono text-xs">baseline</code>.
            </p>
          </div>
          <div className="ml-auto flex flex-wrap items-center gap-2">
            <span className="text-right text-xs leading-tight text-muted">
              Last updated
              <br />
              {updated.label}
            </span>
            <button
              type="button"
              className={`${btn} px-2 py-1.5`}
              aria-label="Refresh"
              disabled={refreshing}
              onClick={() => {
                refresh();
                updated.touch();
              }}
            >
              <RotateCw size={16} className={refreshing ? "animate-spin" : ""} />
            </button>
            <button type="button" className={btn} disabled={!selected} onClick={copySelectedArn}>
              {copiedArn ? (
                <>
                  <Check size={14} className="text-[#00802f]" aria-hidden /> Copied ARN
                </>
              ) : (
                <>
                  <Copy size={14} aria-hidden /> Copy ARN
                </>
              )}
            </button>
            <button
              type="button"
              className={btn}
              disabled={!selected || !["ACTIVE", "FAILED"].includes(selected.status)}
              onClick={() => selected && setDeleteTarget(selected)}
            >
              <Trash2 size={14} aria-hidden /> Delete
            </button>
            {createButton}
          </div>
        </div>

        {selected && selected.nodeGroupCount > 0 && (
          <div
            role="status"
            className="mt-3 flex flex-wrap items-center gap-2 rounded-lg border-l-4 border-[#d4a017] bg-[#fffce9] px-3.5 py-2 text-xs text-[#664900]"
          >
            <AlertTriangle size={14} className="shrink-0" aria-hidden />
            <span>
              <b>{selected.name}</b> has {selected.nodeGroupCount}{" "}
              {selected.nodeGroupCount === 1 ? "node group" : "node groups"}. Delete all node groups before deleting
              this cluster.
            </span>
          </div>
        )}

        <div className="mt-3">
          <FilterBar value={query} onChange={setQuery} placeholder="Filter clusters by name, status, version, or tag" />
        </div>

        <div className="mt-2 overflow-x-auto">
          <table className="w-full min-w-[820px] text-sm">
            <thead>
              <tr className="border-b border-[#c6c6cd] text-left">
                <th className="w-10 py-2 pl-3" aria-label="Select" />
                {columns.map(([header, key]) => (
                  <th
                    key={header}
                    className="whitespace-nowrap border-l border-line px-3 py-2 font-bold first:border-0"
                  >
                    <button
                      type="button"
                      onClick={() => toggleSort(key)}
                      className="inline-flex items-center gap-1 hover:text-link"
                    >
                      {header}
                      {sortKey === key &&
                        (sortDir === "asc" ? (
                          <ArrowUp size={13} aria-hidden />
                        ) : (
                          <ArrowDown size={13} aria-hidden />
                        ))}
                    </button>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((c) => {
                const on = c.name === selectedName;
                return (
                  <tr
                    key={c.name}
                    onClick={() => setSelectedName(on ? null : c.name)}
                    className={`cursor-pointer border-b border-line ${
                      on ? "bg-[#f0f7ff] outline outline-2 -outline-offset-2 outline-link" : "hover:bg-[#f9f9fa]"
                    }`}
                  >
                    <td className="py-2 pl-3">
                      <input
                        type="radio"
                        name="selected-eks-cluster"
                        checked={on}
                        onChange={() => setSelectedName(c.name)}
                        onClick={(e) => e.stopPropagation()}
                        aria-label={`Select cluster ${c.name}`}
                      />
                    </td>
                    {columns.map(([header, , cell]) => (
                      <td key={header} className="whitespace-nowrap px-3 py-2">
                        {cell(c)}
                      </td>
                    ))}
                  </tr>
                );
              })}
            </tbody>
          </table>

          {loading && clusters.length === 0 && (
            <p className="py-10 text-center text-sm text-muted">Loading clusters…</p>
          )}

          {!loading && rows.length === 0 && (
            <div className="py-10 text-center text-sm">
              <Boxes size={32} className="mx-auto mb-2 text-muted" aria-hidden />
              <p className="font-bold">
                {clusters.length === 0 ? "No clusters" : "No matching clusters"}
              </p>
              <p className="mt-1 text-muted">
                {clusters.length === 0
                  ? "Create an Amazon EKS cluster to run containerized workloads with Kubernetes."
                  : "Try clearing or adjusting your filter."}
              </p>
              {clusters.length === 0 && <div className="mt-4 inline-block">{createButton}</div>}
            </div>
          )}
        </div>
      </section>

      {deleteTarget && (
        <TypedDeleteModal
          title={`Delete cluster: ${deleteTarget.name}`}
          resourceLabel="Cluster name"
          resourceName={deleteTarget.name}
          warning="Deleting a cluster permanently removes its Kubernetes control plane and state."
          blockedReason={
            deleteTarget.nodeGroupCount > 0
              ? `This cluster still has ${deleteTarget.nodeGroupCount} node group(s). Delete all node groups first.`
              : null
          }
          onConfirm={() => confirmDelete(deleteTarget)}
          onClose={() => setDeleteTarget(null)}
        />
      )}
    </div>
  );
}
