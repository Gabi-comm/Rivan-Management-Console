"use client";

import Link from "next/link";
import {
  AlertTriangle,
  ArrowUpCircle,
  CheckCircle2,
  ExternalLink,
  Layers,
  Server,
} from "lucide-react";
import type {
  EksAddonCatalogItem,
  EksAvailability,
  EksCluster,
  EksClusterStatus,
  EksLimits,
  EksNodeGroup,
  EksVersionInfo,
} from "@/lib/eks-types";
import { RefreshButton } from "@/components/vpc/VpcList";
import { btn, btnPrimary } from "@/components/vpc/styles";
import {
  EksLimitsBar,
  EksSection,
  EksStatusBadge,
  EksUnavailableBanner,
} from "./EksUi";
import {
  EKS_CHART_COLORS,
  clusterHref,
  formatHourly,
  formatMonthly,
  nextUpgradeVersion,
} from "./format";

export type EksVersionSupportRow = {
  version: string;
  supportType: EksVersionInfo["supportType"];
  hourlyRate: number;
  isDefault: boolean;
  standardSupportEnd: string;
  extendedSupportEnd: string;
  clusterCount: number;
};

export type EksCostBar = {
  label: string;
  v: number;
};

export type EksDashboardProps = {
  region: string;
  regionName: string;
  clusters: EksCluster[];
  nodeGroups: EksNodeGroup[];
  versions: EksVersionSupportRow[];
  latestVersion: string;
  addonCatalog: EksAddonCatalogItem[];
  limits: EksLimits;
  availability: EksAvailability;
  costBars: EksCostBar[];
};

const STATUS_ORDER: EksClusterStatus[] = [
  "ACTIVE",
  "CREATING",
  "UPDATING",
  "DELETING",
  "FAILED",
];

const STATUS_COLORS: Record<EksClusterStatus, string> = {
  ACTIVE: "#00802f",
  CREATING: "#0972d3",
  UPDATING: "#8456ce",
  DELETING: "#ed7100",
  FAILED: "#db0000",
};

export function EksDashboard({
  region,
  regionName,
  clusters,
  nodeGroups,
  versions,
  latestVersion,
  addonCatalog,
  limits,
  availability,
  costBars,
}: EksDashboardProps) {
  const totalClusters = clusters.length;
  const activeClusters = clusters.filter((c) => c.status === "ACTIVE").length;
  const failedClusters = clusters.filter((c) => c.status === "FAILED").length;
  const extendedClusters = clusters.filter((c) => c.supportType === "EXTENDED").length;

  const totalNodeGroups = nodeGroups.length;
  const activeNodeGroups = nodeGroups.filter((g) => g.status === "ACTIVE").length;
  const degradedNodeGroups = nodeGroups.filter(
    (g) => g.status === "DEGRADED" || g.status === "CREATE_FAILED" || g.status === "DELETE_FAILED",
  ).length;

  const totalDesiredNodes = nodeGroups.reduce(
    (sum, g) => sum + (g.status === "DELETING" ? 0 : g.scaling.desiredSize),
    0,
  );
  const totalReadyNodes = nodeGroups.reduce(
    (sum, g) => sum + g.nodes.filter((n) => n.ready).length,
    0,
  );

  const totalInstalledAddons = clusters.reduce((sum, c) => sum + c.addons.length, 0);

  const estimatedHourlyUsd =
    clusters.reduce((sum, c) => sum + c.hourlyRate, 0) +
    nodeGroups.reduce(
      (sum, g) =>
        sum + (g.status === "DELETING" ? 0 : g.scaling.desiredSize * g.nodeHourlyRate),
      0,
    );

  // Clusters by status
  const statusCounts = STATUS_ORDER.map((status) => ({
    status,
    count: clusters.filter((c) => c.status === status).length,
    color: STATUS_COLORS[status],
  }));
  const maxStatusCount = Math.max(1, ...statusCounts.map((s) => s.count));

  // Clusters by version (descending version order)
  const versionListDesc = [...versions].reverse();
  const maxVersionCount = Math.max(1, ...versionListDesc.map((v) => v.clusterCount));

  // Upgrade insights: clusters not on the latest version
  const versionInfoList: EksVersionInfo[] = versions.map((v) => ({
    version: v.version,
    supportType: v.supportType,
    hourlyRate: v.hourlyRate,
    default: v.isDefault,
  }));
  const upgradeInsights = clusters
    .filter((c) => c.version !== latestVersion)
    .map((c) => ({
      cluster: c,
      nextTarget: nextUpgradeVersion(c.version, versionInfoList),
      isExtended: c.supportType === "EXTENDED",
    }))
    .sort((a, b) => Number(b.isExtended) - Number(a.isExtended) || a.cluster.name.localeCompare(b.cluster.name));

  // Installed add-ons breakdown
  const addonCounts = addonCatalog.map((item, idx) => {
    const installedCount = clusters.filter((c) =>
      c.addons.some((a) => a.name === item.name),
    ).length;
    return {
      ...item,
      installedCount,
      color: EKS_CHART_COLORS[idx % EKS_CHART_COLORS.length],
    };
  });

  // Instance type breakdown across node groups
  const instanceTypeMap = new Map<string, { groups: number; nodes: number }>();
  for (const ng of nodeGroups) {
    const prev = instanceTypeMap.get(ng.instanceType) ?? { groups: 0, nodes: 0 };
    instanceTypeMap.set(ng.instanceType, {
      groups: prev.groups + 1,
      nodes: prev.nodes + (ng.status === "DELETING" ? 0 : ng.scaling.desiredSize),
    });
  }
  const instanceTypes = [...instanceTypeMap.entries()].sort((a, b) => b[1].nodes - a[1].nodes);

  // Quota usage bars
  const quotaItems = [
    {
      label: "Clusters per account",
      used: limits.usage.clusters,
      max: limits.clustersPerAccount,
      hint: "Control planes active or provisioning in this account",
    },
    {
      label: "Managed nodes per account",
      used: limits.usage.nodes,
      max: limits.nodesPerAccount,
      hint: "Desired worker nodes summed across your node groups",
    },
    {
      label: "Host total nodes (lab capacity)",
      used: limits.usage.nodesTotal,
      max: limits.nodesTotal,
      hint: "Shared worker node capacity across all accounts on this host",
    },
  ];

  // Cost chart
  const maxCostBar = Math.max(0.01, ...costBars.map((b) => b.v));
  const mtdCost = costBars.at(-1)?.v ?? 0;

  const unavailable = !availability.enabled;

  return (
    <div className="space-y-5 px-4 pb-12 pt-3 sm:px-6">
      {/* Header */}
      <div className="flex flex-wrap items-center gap-3">
        <div>
          <div className="flex flex-wrap items-center gap-2.5">
            <h1 className="text-2xl font-bold">Amazon EKS dashboard</h1>
            <span className="rounded-full border border-line bg-white px-2.5 py-0.5 text-xs font-medium text-[#414d5c]">
              {regionName} ({region})
            </span>
          </div>
          <p className="mt-0.5 text-sm text-[#414d5c]">
            Account overview of clusters, Kubernetes version support, upgrade insights, managed compute, add-ons, and
            quotas.
          </p>
        </div>
        <div className="ml-auto flex flex-wrap items-center gap-2">
          <RefreshButton />
          <Link href="/console/eks" className={btn}>
            View clusters
          </Link>
          {unavailable ? (
            <button
              type="button"
              disabled
              title={availability.message}
              className={btnPrimary}
            >
              Create cluster
            </button>
          ) : (
            <Link href="/console/eks/clusters/create" className={btnPrimary}>
              Create cluster
            </Link>
          )}
        </div>
      </div>

      <EksUnavailableBanner availability={availability} />
      <EksLimitsBar limits={limits} />

      {/* Top KPI summary */}
      <EksSection title="Account overview" hint={`Viewing live data from ${regionName} (${region}).`}>
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-5">
          <KpiCard
            label="Clusters"
            value={String(totalClusters)}
            sub={
              totalClusters === 0
                ? "No clusters yet"
                : `${activeClusters} active${failedClusters > 0 ? ` · ${failedClusters} failed` : ""}`
            }
            href="/console/eks"
          />
          <KpiCard
            label="Node groups"
            value={String(totalNodeGroups)}
            sub={
              totalNodeGroups === 0
                ? "No managed node groups"
                : `${activeNodeGroups} active${degradedNodeGroups > 0 ? ` · ${degradedNodeGroups} degraded` : ""}`
            }
          />
          <KpiCard
            label="Managed nodes"
            value={String(totalDesiredNodes)}
            sub={
              totalDesiredNodes === 0
                ? "0 worker nodes running"
                : `${totalReadyNodes} / ${totalDesiredNodes} ready`
            }
          />
          <KpiCard
            label="Installed add-ons"
            value={String(totalInstalledAddons)}
            sub={`Across ${totalClusters} ${totalClusters === 1 ? "cluster" : "clusters"}`}
          />
          <KpiCard
            label="Estimated run rate"
            value={formatHourly(estimatedHourlyUsd)}
            sub={`${formatMonthly(estimatedHourlyUsd)} · ${extendedClusters} extended support`}
            href="/console/billing"
          />
        </div>
      </EksSection>

      {/* Clusters by status & by Kubernetes version */}
      <div className="grid gap-5 lg:grid-cols-2">
        <EksSection title="Clusters by status" hint="Distribution of EKS control planes by lifecycle state.">
          {totalClusters === 0 ? (
            <p className="py-6 text-center text-sm text-muted">
              No clusters in {region}.{" "}
              <Link href="/console/eks/clusters/create" className="font-semibold text-link underline">
                Create a cluster
              </Link>
            </p>
          ) : (
            <div className="space-y-3">
              {statusCounts.map((item) => {
                const pct = totalClusters > 0 ? (item.count / totalClusters) * 100 : 0;
                const width = item.count > 0 ? Math.max(4, (item.count / maxStatusCount) * 100) : 0;
                return (
                  <div key={item.status}>
                    <div className="flex items-baseline justify-between text-xs sm:text-sm">
                      <EksStatusBadge status={item.status} />
                      <span className="text-xs text-muted">
                        <b className="text-[#0f141a]">{item.count}</b> ({pct.toFixed(0)}%)
                      </span>
                    </div>
                    <div className="mt-1 h-2.5 w-full overflow-hidden rounded-full bg-[#e9ebed]">
                      <div
                        className="h-full rounded-full"
                        style={{ width: `${width}%`, backgroundColor: item.color }}
                      />
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </EksSection>

        <EksSection
          title="Clusters by Kubernetes version"
          hint={`Latest available version: Kubernetes ${latestVersion}.`}
        >
          {totalClusters === 0 ? (
            <p className="py-6 text-center text-sm text-muted">No clusters deployed yet.</p>
          ) : (
            <div className="space-y-3">
              {versionListDesc.map((v, idx) => {
                const pct = totalClusters > 0 ? (v.clusterCount / totalClusters) * 100 : 0;
                const width = v.clusterCount > 0 ? Math.max(4, (v.clusterCount / maxVersionCount) * 100) : 0;
                return (
                  <div key={v.version}>
                    <div className="flex flex-wrap items-baseline justify-between gap-2 text-xs sm:text-sm">
                      <span className="inline-flex items-center gap-2 font-medium text-[#0f141a]">
                        <span>Kubernetes {v.version}</span>
                        <SupportPill supportType={v.supportType} />
                        {v.isDefault && (
                          <span className="rounded bg-[#f0f7ff] px-1.5 py-0.5 text-[11px] font-semibold text-link">
                            Default
                          </span>
                        )}
                      </span>
                      <span className="text-xs text-muted">
                        <b className="text-[#0f141a]">{v.clusterCount}</b> ({pct.toFixed(0)}%)
                      </span>
                    </div>
                    <div className="mt-1 h-2.5 w-full overflow-hidden rounded-full bg-[#e9ebed]">
                      <div
                        className="h-full rounded-full"
                        style={{
                          width: `${width}%`,
                          backgroundColor:
                            v.supportType === "EXTENDED"
                              ? "#d4a017"
                              : EKS_CHART_COLORS[idx % EKS_CHART_COLORS.length],
                        }}
                      />
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </EksSection>
      </div>

      {/* Kubernetes version support table */}
      <EksSection
        title="Kubernetes version support"
        hint="Standard support includes security patches at the standard control plane rate. Extended support incurs 6× the standard control plane hourly rate."
      >
        {extendedClusters > 0 && (
          <div
            role="status"
            className="mb-3 flex items-start gap-2.5 rounded-lg border-l-4 border-[#d4a017] bg-[#fffce9] px-3.5 py-2.5 text-xs text-[#664900]"
          >
            <AlertTriangle size={15} className="mt-0.5 shrink-0" aria-hidden />
            <span>
              <b>
                {extendedClusters} {extendedClusters === 1 ? "cluster is" : "clusters are"} running on extended
                support.
              </b>{" "}
              Upgrade to a standard-support Kubernetes version to reduce control plane charges.
            </span>
          </div>
        )}
        <div className="overflow-x-auto">
          <table className="w-full min-w-[680px] text-left text-sm">
            <thead>
              <tr className="border-b border-[#c6c6cd]">
                <th className="py-2 pr-4 font-bold">Kubernetes version</th>
                <th className="py-2 pr-4 font-bold">Support status</th>
                <th className="py-2 pr-4 font-bold">End of standard support</th>
                <th className="py-2 pr-4 font-bold">End of extended support</th>
                <th className="py-2 pr-4 font-bold">Control plane rate</th>
                <th className="py-2 font-bold">Clusters</th>
              </tr>
            </thead>
            <tbody>
              {versionListDesc.map((v) => (
                <tr key={v.version} className="border-b border-line last:border-0 hover:bg-[#f9f9fa]">
                  <td className="whitespace-nowrap py-2.5 pr-4 font-semibold">
                    {v.version}
                    {v.isDefault && (
                      <span className="ml-2 rounded bg-[#f0f7ff] px-1.5 py-0.5 text-[11px] font-semibold text-link">
                        Default
                      </span>
                    )}
                  </td>
                  <td className="whitespace-nowrap py-2.5 pr-4">
                    <SupportPill supportType={v.supportType} />
                  </td>
                  <td className="whitespace-nowrap py-2.5 pr-4 text-[#414d5c]">{v.standardSupportEnd}</td>
                  <td className="whitespace-nowrap py-2.5 pr-4 text-[#414d5c]">{v.extendedSupportEnd}</td>
                  <td className="whitespace-nowrap py-2.5 pr-4 font-medium">{formatHourly(v.hourlyRate)}</td>
                  <td className="whitespace-nowrap py-2.5 font-semibold">{v.clusterCount}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </EksSection>

      {/* Upgrade insights */}
      <EksSection
        title={
          <>
            Upgrade insights{" "}
            <span className="font-normal text-muted">({upgradeInsights.length})</span>
          </>
        }
        hint={`Clusters not yet on Kubernetes ${latestVersion}. EKS upgrades advance one minor version at a time.`}
      >
        {upgradeInsights.length === 0 ? (
          <div className="flex items-center gap-2.5 rounded-xl border border-[#b7e4c7] bg-[#f2fbf5] px-4 py-3 text-sm text-[#0f141a]">
            <CheckCircle2 size={18} className="shrink-0 text-[#00802f]" aria-hidden />
            <span>
              {totalClusters === 0
                ? `No clusters to evaluate. New clusters default to Kubernetes ${latestVersion}.`
                : `All ${totalClusters} ${totalClusters === 1 ? "cluster is" : "clusters are"} running the latest Kubernetes version (${latestVersion}).`}
            </span>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[680px] text-left text-sm">
              <thead>
                <tr className="border-b border-[#c6c6cd]">
                  <th className="py-2 pr-4 font-bold">Cluster</th>
                  <th className="py-2 pr-4 font-bold">Current version</th>
                  <th className="py-2 pr-4 font-bold">Next upgrade</th>
                  <th className="py-2 pr-4 font-bold">Insight</th>
                  <th className="py-2 font-bold">Action</th>
                </tr>
              </thead>
              <tbody>
                {upgradeInsights.map(({ cluster, nextTarget, isExtended }) => (
                  <tr key={cluster.id} className="border-b border-line last:border-0 hover:bg-[#f9f9fa]">
                    <td className="whitespace-nowrap py-2.5 pr-4">
                      <Link
                        href={clusterHref(cluster.name)}
                        className="font-semibold text-link underline decoration-1 underline-offset-2 hover:text-[#065299]"
                      >
                        {cluster.name}
                      </Link>
                    </td>
                    <td className="whitespace-nowrap py-2.5 pr-4">
                      <span className="inline-flex items-center gap-1.5">
                        <span>{cluster.version}</span>
                        <SupportPill supportType={cluster.supportType} />
                      </span>
                    </td>
                    <td className="whitespace-nowrap py-2.5 pr-4 font-medium">
                      {nextTarget ? (
                        <span className="inline-flex items-center gap-1 text-link">
                          <ArrowUpCircle size={14} aria-hidden />
                          <span>{nextTarget.version}</span>
                        </span>
                      ) : (
                        "—"
                      )}
                    </td>
                    <td className="py-2.5 pr-4 text-xs text-[#414d5c]">
                      {isExtended
                        ? "Running in extended support (6× control plane rate). Upgrade recommended."
                        : `Newer minor version available (latest is ${latestVersion}).`}
                    </td>
                    <td className="whitespace-nowrap py-2.5">
                      <Link href={clusterHref(cluster.name)} className={`${btn} py-1 text-xs`}>
                        Review cluster
                      </Link>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </EksSection>

      {/* Node groups & Add-ons */}
      <div className="grid gap-5 lg:grid-cols-2">
        <EksSection
          title={
            <>
              Node groups and managed nodes{" "}
              <span className="font-normal text-muted">({totalNodeGroups})</span>
            </>
          }
          hint="Managed worker capacity across your clusters."
        >
          {nodeGroups.length === 0 ? (
            <div className="py-6 text-center text-sm text-muted">
              <Server size={26} className="mx-auto mb-2 text-muted" aria-hidden />
              <p>No managed node groups created yet.</p>
            </div>
          ) : (
            <div className="space-y-4">
              {instanceTypes.length > 0 && (
                <div className="flex flex-wrap gap-2">
                  {instanceTypes.map(([type, info]) => (
                    <span
                      key={type}
                      className="rounded-lg border border-line bg-[#f9f9fa] px-2.5 py-1 text-xs text-[#0f141a]"
                    >
                      <b className="font-mono">{type}</b>: {info.nodes} {info.nodes === 1 ? "node" : "nodes"} (
                      {info.groups} {info.groups === 1 ? "group" : "groups"})
                    </span>
                  ))}
                </div>
              )}
              <div className="overflow-x-auto">
                <table className="w-full min-w-[440px] text-left text-sm">
                  <thead>
                    <tr className="border-b border-[#c6c6cd]">
                      <th className="py-2 pr-3 font-bold">Node group</th>
                      <th className="py-2 pr-3 font-bold">Cluster</th>
                      <th className="py-2 pr-3 font-bold">Status</th>
                      <th className="py-2 pr-3 font-bold">Instance</th>
                      <th className="py-2 font-bold">Nodes</th>
                    </tr>
                  </thead>
                  <tbody>
                    {nodeGroups.map((ng) => (
                      <tr key={ng.id} className="border-b border-line last:border-0 hover:bg-[#f9f9fa]">
                        <td className="whitespace-nowrap py-2 pr-3 font-medium">{ng.name}</td>
                        <td className="whitespace-nowrap py-2 pr-3">
                          <Link
                            href={clusterHref(ng.clusterName, { tab: "compute" })}
                            className="font-semibold text-link underline"
                          >
                            {ng.clusterName}
                          </Link>
                        </td>
                        <td className="whitespace-nowrap py-2 pr-3">
                          <EksStatusBadge status={ng.status} />
                        </td>
                        <td className="whitespace-nowrap py-2 pr-3 font-mono text-xs">{ng.instanceType}</td>
                        <td className="whitespace-nowrap py-2">
                          {ng.nodes.filter((n) => n.ready).length}/{ng.scaling.desiredSize} ready
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </EksSection>

        <EksSection
          title="Installed add-ons"
          hint="Coverage of catalog EKS add-ons across your account's clusters."
        >
          <div className="space-y-3">
            {addonCounts.map((addon) => {
              const pct = totalClusters > 0 ? (addon.installedCount / totalClusters) * 100 : 0;
              return (
                <div key={addon.name} className="rounded-xl border border-line bg-[#f9f9fa] px-3.5 py-2.5">
                  <div className="flex flex-wrap items-baseline justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <Layers size={14} className="shrink-0 text-[#414d5c]" aria-hidden />
                      <span className="font-mono text-sm font-semibold text-[#0f141a]">{addon.name}</span>
                      {addon.fixed && (
                        <span className="rounded bg-[#e9ebed] px-1.5 py-0.5 text-[11px] font-semibold text-[#414d5c]">
                          Required
                        </span>
                      )}
                    </div>
                    <span className="text-xs text-muted">
                      <b className="text-[#0f141a]">{addon.installedCount}</b> / {totalClusters}{" "}
                      {totalClusters === 1 ? "cluster" : "clusters"}
                    </span>
                  </div>
                  <p className="mt-1 text-xs text-[#414d5c]">{addon.description}</p>
                  <div className="mt-2 h-2 w-full overflow-hidden rounded-full bg-[#e9ebed]">
                    <div
                      className="h-full rounded-full"
                      style={{ width: `${pct}%`, backgroundColor: addon.color }}
                    />
                  </div>
                </div>
              );
            })}
          </div>
        </EksSection>
      </div>

      {/* Quotas & EKS costs */}
      <div className="grid gap-5 lg:grid-cols-2">
        <EksSection title="Service quotas" hint="Account and lab-host EKS limits currently in effect.">
          <div className="space-y-4">
            {quotaItems.map((q) => {
              const pct = q.max > 0 ? Math.min(100, (q.used / q.max) * 100) : 0;
              const atLimit = q.used >= q.max && q.max > 0;
              const barColor = atLimit ? "#db0000" : pct >= 75 ? "#ed7100" : "#0972d3";
              return (
                <div key={q.label}>
                  <div className="flex items-baseline justify-between text-sm">
                    <span className="font-semibold text-[#0f141a]">{q.label}</span>
                    <span className={`text-xs font-bold ${atLimit ? "text-[#db0000]" : "text-[#0f141a]"}`}>
                      {q.used} / {q.max} ({pct.toFixed(0)}%)
                    </span>
                  </div>
                  <p className="text-xs text-muted">{q.hint}</p>
                  <div className="mt-1.5 h-2.5 w-full overflow-hidden rounded-full bg-[#e9ebed]">
                    <div
                      className="h-full rounded-full"
                      style={{ width: `${pct}%`, backgroundColor: barColor }}
                    />
                  </div>
                </div>
              );
            })}
          </div>
        </EksSection>

        <EksSection
          title="EKS costs"
          hint="Control plane charges for Elastic Kubernetes Service over the past 6 months."
          actions={
            <Link href="/console/billing" className={btn}>
              View billing <ExternalLink size={14} aria-hidden />
            </Link>
          }
        >
          <p className="text-sm font-bold">This month so far</p>
          <p className="text-2xl font-bold text-[#0f141a]">
            ${mtdCost.toFixed(2)} <span className="text-xs font-normal text-muted">USD</span>
          </p>
          <p className="mt-4 text-xs font-bold uppercase tracking-wide text-muted">Monthly cost ($)</p>
          <div
            className="mt-2 flex h-36 items-end gap-2 border-b border-line"
            role="img"
            aria-label="EKS cost by month"
          >
            {costBars.map((b) => (
              <div
                key={b.label}
                className="flex h-full flex-1 flex-col items-center justify-end gap-1"
                title={`${b.label}: $${b.v.toFixed(4)}`}
              >
                <div
                  className="w-full rounded-t bg-[#688ae8]"
                  style={{ height: `${Math.max(b.v > 0 ? 4 : 0, (b.v / maxCostBar) * 100)}%` }}
                />
              </div>
            ))}
          </div>
          <div className="mt-1 flex gap-2 text-center text-[11px] text-muted">
            {costBars.map((b) => (
              <span key={b.label} className="flex-1">
                {b.label}
              </span>
            ))}
          </div>
          <p className="mt-3 text-xs text-muted">
            Worker node compute is billed separately under EC2 - Compute in{" "}
            <Link href="/console/billing" className="text-link underline">
              Billing and Cost Management
            </Link>
            .
          </p>
        </EksSection>
      </div>
    </div>
  );
}

function KpiCard({
  label,
  value,
  sub,
  href,
}: {
  label: string;
  value: string;
  sub: string;
  href?: string;
}) {
  return (
    <div className="rounded-xl border border-line bg-[#f9f9fa] px-4 py-3">
      <div className="text-xs font-bold uppercase tracking-wide text-muted">{label}</div>
      {href ? (
        <Link
          href={href}
          className="mt-1 inline-block text-2xl font-bold text-[#0f141a] underline decoration-1 underline-offset-4 hover:text-link"
        >
          {value}
        </Link>
      ) : (
        <div className="mt-1 text-2xl font-bold text-[#0f141a]">{value}</div>
      )}
      <div className="mt-0.5 text-xs text-muted">{sub}</div>
    </div>
  );
}

function SupportPill({ supportType }: { supportType: EksVersionInfo["supportType"] }) {
  if (supportType === "EXTENDED") {
    return (
      <span className="rounded bg-[#fffce9] px-1.5 py-0.5 text-[11px] font-semibold text-[#7a5b00]">
        Extended support
      </span>
    );
  }
  return (
    <span className="rounded bg-[#edf7ed] px-1.5 py-0.5 text-[11px] font-semibold text-[#00802f]">
      Standard support
    </span>
  );
}
