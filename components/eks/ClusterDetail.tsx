"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { ArrowUpCircle, Eye, EyeOff, RotateCw, Trash2 } from "lucide-react";
import {
  EKS_ROUTES,
  type EksAvailability,
  type EksCatalog,
  type EksCluster,
  type EksDescribeClusterResponse,
  type EksEndpointAccess,
  type EksLimits,
  type EksNodeGroup,
  type EksUpdate,
  type EksVersionInfo,
} from "@/lib/eks-types";
import type { Tag } from "@/lib/vpc-plan";
import { CopyButton, ErrorAlert, KeyValue, Modal, Tabs } from "@/components/vpc/ui";
import { btn, btnPrimary } from "@/components/vpc/styles";
import { ClusterAccessTab } from "./ClusterAccessTab";
import { ClusterAddonsTab } from "./ClusterAddonsTab";
import { ClusterComputeTab } from "./ClusterComputeTab";
import { ClusterObservabilityTab } from "./ClusterObservabilityTab";
import { ClusterResourcesTab } from "./ClusterResourcesTab";
import {
  EksLimitBanner,
  EksSection,
  EksStatusBadge,
  EksTagEditor,
  EksUnavailableBanner,
  TypedDeleteModal,
} from "./EksUi";
import {
  clusterHref,
  dash,
  eksSend,
  endpointAccessLabel,
  formatHourly,
  isLimitError,
  isTransitionalAddonStatus,
  isTransitionalClusterStatus,
  isTransitionalNodegroupStatus,
  nextUpgradeVersion,
  when,
} from "./format";
import type { EksNetworkOptions } from "./network-options";

const TABS = [
  { id: "overview", label: "Overview" },
  { id: "resources", label: "Resources" },
  { id: "compute", label: "Compute" },
  { id: "networking", label: "Networking" },
  { id: "addons", label: "Add-ons" },
  { id: "access", label: "Access" },
  { id: "observability", label: "Observability" },
  { id: "update-history", label: "Update history" },
  { id: "tags", label: "Tags" },
];

export function ClusterDetail({
  clusterName,
  initialTab,
  region,
  network,
}: {
  clusterName: string;
  initialTab: string;
  region: string;
  network: EksNetworkOptions;
}) {
  const router = useRouter();
  const validTab = TABS.some((t) => t.id === initialTab) ? initialTab : "overview";
  const [tab, setTab] = useState(validTab);

  const [cluster, setCluster] = useState<EksCluster | null>(null);
  const [nodeGroups, setNodeGroups] = useState<EksNodeGroup[]>([]);
  const [updates, setUpdates] = useState<EksUpdate[]>([]);
  const [availability, setAvailability] = useState<EksAvailability | null>(null);
  const [limits, setLimits] = useState<EksLimits | null>(null);
  const [versions, setVersions] = useState<EksVersionInfo[]>([]);
  const [maxNodeGroupSize, setMaxNodeGroupSize] = useState(10);

  const [loading, setLoading] = useState(true);
  const [notFoundState, setNotFoundState] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [reloadTick, setReloadTick] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [limitError, setLimitError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [showCa, setShowCa] = useState(false);
  const [upgradeOpen, setUpgradeOpen] = useState(false);
  const [endpointOpen, setEndpointOpen] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);

  const [tagsDraft, setTagsDraft] = useState<Tag[]>([]);
  const [tagsDirty, setTagsDirty] = useState(false);
  const tagsDirtyRef = useRef(false);
  const [tagsSaving, setTagsSaving] = useState(false);
  const [tagsError, setTagsError] = useState<string | null>(null);

  const refresh = useCallback((msg?: string) => {
    if (msg) setNotice(msg);
    setRefreshing(true);
    setReloadTick((n) => n + 1);
  }, []);

  useEffect(() => {
    let active = true;
    (async () => {
      const [clusterRes, catalogRes] = await Promise.all([
        eksSend(EKS_ROUTES.cluster(clusterName), "GET"),
        eksSend(EKS_ROUTES.catalog, "GET"),
      ]);
      if (!active) return;
      setLoading(false);
      setRefreshing(false);

      if (catalogRes.ok) {
        const cat = catalogRes as unknown as EksCatalog & { availability?: EksAvailability };
        if (Array.isArray(cat.versions)) setVersions(cat.versions);
        if (typeof cat.maxNodeGroupSize === "number") setMaxNodeGroupSize(cat.maxNodeGroupSize);
        if (cat.availability) setAvailability(cat.availability);
      }

      if (!clusterRes.ok) {
        if (clusterRes.status === 404) {
          setNotFoundState(true);
          setCluster(null);
          return;
        }
        if (isLimitError(clusterRes)) {
          setLimitError(clusterRes.error ?? "Limit exceeded.");
        } else {
          setError(clusterRes.error ?? "Couldn't load cluster.");
        }
        return;
      }

      const data = clusterRes as unknown as EksDescribeClusterResponse;
      setNotFoundState(false);
      setError(null);
      setCluster(data.cluster);
      setNodeGroups(Array.isArray(data.nodeGroups) ? data.nodeGroups : []);
      setUpdates(Array.isArray(data.updates) ? data.updates : []);
      if (data.availability) setAvailability(data.availability);
      if (data.limits) setLimits(data.limits);
      if (!tagsDirtyRef.current) {
        setTagsDraft(data.cluster.tags.map((t) => ({ ...t })));
      }
    })();
    return () => {
      active = false;
    };
  }, [clusterName, reloadTick]);

  const anyBusy =
    (cluster !== null &&
      (isTransitionalClusterStatus(cluster.status) ||
        cluster.addons.some((a) => isTransitionalAddonStatus(a.status)))) ||
    nodeGroups.some((ng) => isTransitionalNodegroupStatus(ng.status));

  useEffect(() => {
    if (!anyBusy) return;
    const t = setInterval(() => setReloadTick((n) => n + 1), 5000);
    return () => clearInterval(t);
  }, [anyBusy]);

  function changeTab(next: string) {
    setTab(next);
    router.replace(clusterHref(clusterName, { tab: next }), { scroll: false });
  }

  async function confirmDelete(): Promise<{ ok: boolean; error?: string }> {
    if (!cluster) return { ok: false, error: "Cluster missing." };
    const res = await eksSend(EKS_ROUTES.cluster(cluster.name), "DELETE");
    if (!res.ok) {
      if (isLimitError(res)) {
        setLimitError(res.error ?? "Limit exceeded.");
      }
      return { ok: false, error: res.error ?? "Couldn't delete cluster." };
    }
    router.push("/console/eks");
    router.refresh();
    return { ok: true };
  }

  async function saveTags() {
    if (!cluster) return;
    const clean = tagsDraft
      .map((t) => ({ key: t.key.trim(), value: t.value.trim() }))
      .filter((t) => t.key !== "");
    setTagsSaving(true);
    setTagsError(null);
    const res = await eksSend(EKS_ROUTES.cluster(cluster.name), "PATCH", { tags: clean });
    setTagsSaving(false);
    if (!res.ok) {
      setTagsError(res.error ?? "Couldn't update cluster tags.");
      return;
    }
    tagsDirtyRef.current = false;
    setTagsDirty(false);
    refresh("Cluster tags updated.");
  }

  if (loading && !cluster) {
    return (
      <div className="px-4 py-12 text-center text-sm text-muted sm:px-6">
        Loading cluster <span className="font-mono font-semibold">{clusterName}</span>…
      </div>
    );
  }

  if (notFoundState || !cluster) {
    return (
      <div className="space-y-4 px-4 pb-10 pt-4 sm:px-6">
        <ErrorAlert message={error ?? `Cluster "${clusterName}" was not found in ${region}.`} />
        <Link href="/console/eks" className={btn}>
          Back to Clusters
        </Link>
      </div>
    );
  }

  const unavailable = availability !== null && !availability.enabled;
  const nextVer = nextUpgradeVersion(cluster.version, versions);
  const canUpgrade = !unavailable && cluster.status === "ACTIVE" && nextVer !== null;
  const clusterVpc = network.vpcs.find((v) => v.id === cluster.vpcId);

  return (
    <div className="space-y-4 px-4 pb-10 pt-3 sm:px-6">
      <EksUnavailableBanner availability={availability} />
      <EksLimitBanner message={limitError} onDismiss={() => setLimitError(null)} />
      <ErrorAlert message={error} />
      <ErrorAlert message={cluster.failureMessage} />
      {notice && (
        <div role="status" className="rounded-lg border-l-4 border-link bg-[#f0f7ff] px-4 py-3 text-sm">
          {notice}
        </div>
      )}

      {/* Title & actions */}
      <div className="flex flex-wrap items-center gap-3">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2.5">
            <h1 className="break-all text-2xl font-bold">{cluster.name}</h1>
            <EksStatusBadge status={cluster.status} />
            <span className="rounded-full border border-line bg-white px-2.5 py-0.5 text-xs font-semibold">
              Kubernetes {cluster.version}
            </span>
            {cluster.supportType === "EXTENDED" && (
              <span className="rounded-full border border-[#e7c66b] bg-[#fffce9] px-2.5 py-0.5 text-xs font-semibold text-[#7a5b00]">
                Extended support
              </span>
            )}
          </div>
          <p className="mt-0.5 text-xs text-muted">
            {region} · {cluster.platformVersion}
          </p>
        </div>

        <div className="ml-auto flex flex-wrap items-center gap-2">
          <button
            type="button"
            className={`${btn} px-2.5 py-1.5`}
            aria-label="Refresh cluster"
            disabled={refreshing}
            onClick={() => refresh()}
          >
            <RotateCw size={15} className={refreshing ? "animate-spin" : ""} aria-hidden />
          </button>
          <button
            type="button"
            className={btn}
            disabled={!canUpgrade}
            title={
              unavailable
                ? availability?.message
                : cluster.status !== "ACTIVE"
                  ? "Cluster must be ACTIVE to upgrade."
                  : nextVer === null
                    ? "Already on the latest available Kubernetes version."
                    : `Upgrade to ${nextVer.version}`
            }
            onClick={() => setUpgradeOpen(true)}
          >
            <ArrowUpCircle size={14} aria-hidden /> Update cluster version
          </button>
          <button
            type="button"
            className={btn}
            disabled={!["ACTIVE", "FAILED"].includes(cluster.status)}
            onClick={() => setDeleteOpen(true)}
          >
            <Trash2 size={14} aria-hidden /> Delete
          </button>
        </div>
      </div>

      {/* Summary card */}
      <section className="rounded-2xl border border-line bg-white px-5 py-4 shadow-sm">
        <h2 className="text-lg font-bold">Cluster summary</h2>
        <div className="mt-3 grid gap-x-6 gap-y-3 sm:grid-cols-2 lg:grid-cols-4">
          <KeyValue label="Status">
            <EksStatusBadge status={cluster.status} />
          </KeyValue>
          <KeyValue label="Kubernetes version">
            {cluster.version} ({cluster.platformVersion})
          </KeyValue>
          <KeyValue label="API server endpoint">
            {cluster.endpoint ? (
              <span className="inline-flex items-start gap-1.5 break-all font-mono text-xs">
                <span>{cluster.endpoint}</span>
                <CopyButton value={cluster.endpoint} label="" />
              </span>
            ) : (
              <span className="text-muted">Pending until ACTIVE</span>
            )}
          </KeyValue>
          <KeyValue label="Cluster ARN">
            <span className="inline-flex items-start gap-1.5 break-all font-mono text-xs">
              <span>{cluster.arn}</span>
              <CopyButton value={cluster.arn} label="" />
            </span>
          </KeyValue>
          <KeyValue label="Endpoint access">{endpointAccessLabel(cluster.endpointAccess)}</KeyValue>
          <KeyValue label="Node groups / nodes">
            {nodeGroups.length} / {cluster.nodeCount}
          </KeyValue>
          <KeyValue label="Control plane rate">{formatHourly(cluster.hourlyRate)}</KeyValue>
          <KeyValue label="Created">{when(cluster.createdAt)}</KeyValue>
        </div>
      </section>

      <Tabs tabs={TABS} active={tab} onChange={changeTab} />

      {tab === "overview" && (
        <div className="space-y-4">
          <EksSection
            title="API server & certificate authority"
            actions={
              nextVer && (
                <button
                  type="button"
                  className={btn}
                  disabled={!canUpgrade}
                  onClick={() => setUpgradeOpen(true)}
                >
                  Update to {nextVer.version}
                </button>
              )
            }
          >
            <div className="grid gap-4 sm:grid-cols-2">
              <KeyValue label="API server endpoint">
                {cluster.endpoint ? (
                  <span className="inline-flex items-start gap-1.5 break-all font-mono text-xs">
                    <span>{cluster.endpoint}</span>
                    <CopyButton value={cluster.endpoint} />
                  </span>
                ) : (
                  <span className="text-muted">Pending until ACTIVE</span>
                )}
              </KeyValue>
              <KeyValue label="Private internal endpoint">
                <span className="inline-flex items-start gap-1.5 break-all font-mono text-xs">
                  <span>{cluster.privateEndpoint}</span>
                  <CopyButton value={cluster.privateEndpoint} />
                </span>
              </KeyValue>
              <KeyValue label="Cluster ARN">
                <span className="inline-flex items-start gap-1.5 break-all font-mono text-xs">
                  <span>{cluster.arn}</span>
                  <CopyButton value={cluster.arn} />
                </span>
              </KeyValue>
              <KeyValue label="Cluster IAM role ARN">
                <span className="break-all font-mono text-xs">{cluster.roleArn || dash}</span>
              </KeyValue>
              <KeyValue label="Cluster ID">
                <span className="font-mono text-xs">{cluster.id}</span>
              </KeyValue>
              <KeyValue label="Runtime isolation">
                {availability ? (
                  <span>
                    {availability.runtime === "sysbox"
                      ? "Sysbox (sysbox-runc)"
                      : availability.runtime === "privileged"
                        ? "Privileged lab fallback"
                        : "None"}{" "}
                    · Pod Security Admission <code className="font-mono text-xs">baseline</code>
                  </span>
                ) : (
                  "Sysbox · Pod Security Admission baseline"
                )}
              </KeyValue>
            </div>

            <div className="mt-4 border-t border-line pt-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="text-sm font-bold text-[#414d5c]">Certificate authority</div>
                {cluster.certificateAuthority && (
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      className={btn}
                      onClick={() => setShowCa((s) => !s)}
                    >
                      {showCa ? (
                        <>
                          <EyeOff size={13} aria-hidden /> Hide
                        </>
                      ) : (
                        <>
                          <Eye size={13} aria-hidden /> Show
                        </>
                      )}
                    </button>
                    <CopyButton value={cluster.certificateAuthority} label="Copy CA" />
                  </div>
                )}
              </div>
              {cluster.certificateAuthority ? (
                <pre className="mt-2 max-h-44 overflow-auto rounded-lg bg-[#f9f9fa] p-3 font-mono text-xs break-all whitespace-pre-wrap text-[#0f141a]">
                  {showCa
                    ? cluster.certificateAuthority
                    : `${cluster.certificateAuthority.slice(0, 72)}… (${cluster.certificateAuthority.length} chars)`}
                </pre>
              ) : (
                <p className="mt-1 text-xs text-muted">
                  Certificate authority data becomes available once the cluster is ACTIVE.
                </p>
              )}
            </div>
          </EksSection>
        </div>
      )}

      {tab === "resources" && <ClusterResourcesTab cluster={cluster} />}

      {tab === "compute" && (
        <ClusterComputeTab
          cluster={cluster}
          nodeGroups={nodeGroups}
          limits={limits}
          availability={availability}
          maxNodeGroupSize={maxNodeGroupSize}
          network={network}
          onChanged={(msg) => refresh(msg)}
        />
      )}

      {tab === "networking" && (
        <div className="space-y-4">
          <EksSection
            title="Cluster networking & endpoint access"
            actions={
              <button
                type="button"
                className={btn}
                disabled={unavailable || cluster.status !== "ACTIVE"}
                onClick={() => setEndpointOpen(true)}
              >
                Manage endpoint access
              </button>
            }
          >
            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
              <KeyValue label="VPC">
                <Link href={`/console/vpc/vpcs/${cluster.vpcId}`} className="font-mono text-xs text-link underline">
                  {cluster.vpcId}
                </Link>
                {clusterVpc?.name && <span className="ml-1 text-xs text-muted">({clusterVpc.name})</span>}
              </KeyValue>
              <KeyValue label="Endpoint access">{endpointAccessLabel(cluster.endpointAccess)}</KeyValue>
              <KeyValue label="Public host port">{cluster.publicPort ?? dash}</KeyValue>
              <KeyValue label="Private endpoint">
                <span className="break-all font-mono text-xs">{cluster.privateEndpoint}</span>
              </KeyValue>
              <KeyValue label="Active API endpoint">
                <span className="break-all font-mono text-xs">{cluster.endpoint ?? dash}</span>
              </KeyValue>
            </div>
          </EksSection>

          <EksSection title={`Subnets (${cluster.subnetIds.length})`}>
            <div className="overflow-x-auto">
              <table className="w-full min-w-[560px] text-left text-sm">
                <thead>
                  <tr className="border-b border-[#c6c6cd]">
                    <th className="px-3 py-2 font-bold">Subnet ID</th>
                    <th className="px-3 py-2 font-bold">Name</th>
                    <th className="px-3 py-2 font-bold">Availability Zone</th>
                    <th className="px-3 py-2 font-bold">IPv4 CIDR</th>
                  </tr>
                </thead>
                <tbody>
                  {cluster.subnetIds.map((id) => {
                    const s = network.subnets.find((x) => x.id === id);
                    return (
                      <tr key={id} className="border-b border-line last:border-0">
                        <td className="px-3 py-2 font-mono text-xs">
                          <Link href={`/console/vpc/subnets/${id}`} className="text-link underline">
                            {id}
                          </Link>
                        </td>
                        <td className="px-3 py-2">{s?.name || dash}</td>
                        <td className="px-3 py-2">{s?.az || dash}</td>
                        <td className="px-3 py-2 font-mono text-xs">{s?.cidr || dash}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </EksSection>

          <EksSection title={`Security groups (${cluster.securityGroupIds.length})`}>
            {cluster.securityGroupIds.length === 0 ? (
              <p className="text-sm text-muted">Default VPC security group applied.</p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full min-w-[460px] text-left text-sm">
                  <thead>
                    <tr className="border-b border-[#c6c6cd]">
                      <th className="px-3 py-2 font-bold">Security group ID</th>
                      <th className="px-3 py-2 font-bold">Name</th>
                      <th className="px-3 py-2 font-bold">Description</th>
                    </tr>
                  </thead>
                  <tbody>
                    {cluster.securityGroupIds.map((id) => {
                      const sg = network.securityGroups.find((x) => x.id === id);
                      return (
                        <tr key={id} className="border-b border-line last:border-0">
                          <td className="px-3 py-2 font-mono text-xs">{id}</td>
                          <td className="px-3 py-2">{sg?.name || dash}</td>
                          <td className="px-3 py-2 text-xs text-[#414d5c]">{sg?.description || dash}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </EksSection>
        </div>
      )}

      {tab === "addons" && (
        <ClusterAddonsTab
          cluster={cluster}
          availability={availability}
          onClusterChanged={(msg) => refresh(msg)}
        />
      )}

      {tab === "access" && <ClusterAccessTab cluster={cluster} region={region} />}

      {tab === "observability" && (
        <ClusterObservabilityTab cluster={cluster} nodeGroups={nodeGroups} />
      )}

      {tab === "update-history" && (
        <EksSection title={`Update history (${updates.length})`}>
          <div className="overflow-x-auto">
            <table className="w-full min-w-[700px] text-left text-sm">
              <thead>
                <tr className="border-b border-[#c6c6cd]">
                  <th className="px-3 py-2 font-bold">Update ID</th>
                  <th className="px-3 py-2 font-bold">Type</th>
                  <th className="px-3 py-2 font-bold">Status</th>
                  <th className="px-3 py-2 font-bold">Target</th>
                  <th className="px-3 py-2 font-bold">Description</th>
                  <th className="px-3 py-2 font-bold">Created</th>
                </tr>
              </thead>
              <tbody>
                {updates.map((u) => (
                  <tr key={u.id} className="border-b border-line last:border-0 hover:bg-[#f9f9fa]">
                    <td className="whitespace-nowrap px-3 py-2 font-mono text-xs">{u.id}</td>
                    <td className="whitespace-nowrap px-3 py-2">{u.type}</td>
                    <td className="whitespace-nowrap px-3 py-2">
                      <EksStatusBadge status={u.status} />
                    </td>
                    <td className="whitespace-nowrap px-3 py-2">{u.nodegroupName ?? "Cluster"}</td>
                    <td className="px-3 py-2 text-xs">
                      <div>{u.description}</div>
                      {u.errorMessage && <div className="mt-0.5 text-[#db0000]">{u.errorMessage}</div>}
                    </td>
                    <td className="whitespace-nowrap px-3 py-2 text-xs">{when(u.createdAt)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            {updates.length === 0 && (
              <p className="py-6 text-center text-sm text-muted">No updates recorded yet.</p>
            )}
          </div>
        </EksSection>
      )}

      {tab === "tags" && (
        <EksSection
          title={`Tags (${cluster.tags.length})`}
          hint="Manage key-value metadata tags attached to this cluster."
          actions={
            <div className="flex flex-wrap gap-2">
              {tagsDirty && (
                <button
                  type="button"
                  className={btn}
                  disabled={tagsSaving}
                  onClick={() => {
                    tagsDirtyRef.current = false;
                    setTagsDirty(false);
                    setTagsDraft(cluster.tags.map((t) => ({ ...t })));
                    setTagsError(null);
                  }}
                >
                  Reset
                </button>
              )}
              <button
                type="button"
                className={btnPrimary}
                disabled={!tagsDirty || tagsSaving}
                onClick={saveTags}
              >
                {tagsSaving ? "Saving…" : "Save tags"}
              </button>
            </div>
          }
        >
          <ErrorAlert message={tagsError} />
          <EksTagEditor
            tags={tagsDraft}
            onChange={(next) => {
              tagsDirtyRef.current = true;
              setTagsDirty(true);
              setTagsDraft(next);
            }}
            disabled={tagsSaving}
          />
        </EksSection>
      )}

      {upgradeOpen && nextVer && (
        <UpgradeVersionModal
          cluster={cluster}
          nextVersion={nextVer}
          onClose={() => setUpgradeOpen(false)}
          onUpgraded={(msg) => {
            setUpgradeOpen(false);
            refresh(msg);
          }}
        />
      )}

      {endpointOpen && (
        <EndpointAccessModal
          cluster={cluster}
          onClose={() => setEndpointOpen(false)}
          onSaved={(msg) => {
            setEndpointOpen(false);
            refresh(msg);
          }}
        />
      )}

      {deleteOpen && (
        <TypedDeleteModal
          title={`Delete cluster: ${cluster.name}`}
          resourceLabel="Cluster name"
          resourceName={cluster.name}
          warning="Deleting this cluster permanently destroys the Kubernetes control plane and metadata."
          blockedReason={
            nodeGroups.length > 0
              ? `This cluster has ${nodeGroups.length} node group(s). Delete all node groups first.`
              : null
          }
          onConfirm={confirmDelete}
          onClose={() => setDeleteOpen(false)}
        />
      )}
    </div>
  );
}

function UpgradeVersionModal({
  cluster,
  nextVersion,
  onClose,
  onUpgraded,
}: {
  cluster: EksCluster;
  nextVersion: EksVersionInfo;
  onClose: () => void;
  onUpgraded: (message: string) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit() {
    setBusy(true);
    setError(null);
    const res = await eksSend(EKS_ROUTES.cluster(cluster.name), "PATCH", {
      version: nextVersion.version,
    });
    setBusy(false);
    if (!res.ok) {
      setError(res.error ?? "Couldn't start cluster version upgrade.");
      return;
    }
    onUpgraded(`Updating cluster ${cluster.name} from ${cluster.version} to ${nextVersion.version}.`);
  }

  return (
    <Modal
      title={`Update cluster version: ${cluster.name}`}
      onClose={onClose}
      footer={
        <>
          <button type="button" className={btn} onClick={onClose}>
            Cancel
          </button>
          <button type="button" className={btnPrimary} disabled={busy} onClick={submit}>
            {busy ? "Updating…" : `Update to ${nextVersion.version}`}
          </button>
        </>
      }
    >
      <ErrorAlert message={error} />
      <p className="text-sm text-[#414d5c]">
        EKS upgrades Kubernetes control planes one minor version at a time (no downgrades).
      </p>
      <div className="mt-3 grid gap-3 sm:grid-cols-2">
        <KeyValue label="Current version">
          {cluster.version} ({formatHourly(cluster.hourlyRate)})
        </KeyValue>
        <KeyValue label="Target version">
          {nextVersion.version} ({nextVersion.supportType === "EXTENDED" ? "Extended" : "Standard"} —{" "}
          {formatHourly(nextVersion.hourlyRate)})
        </KeyValue>
      </div>
    </Modal>
  );
}

function EndpointAccessModal({
  cluster,
  onClose,
  onSaved,
}: {
  cluster: EksCluster;
  onClose: () => void;
  onSaved: (message: string) => void;
}) {
  const [access, setAccess] = useState<EksEndpointAccess>(cluster.endpointAccess);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function save() {
    setBusy(true);
    setError(null);
    const res = await eksSend(EKS_ROUTES.cluster(cluster.name), "PATCH", { endpointAccess: access });
    setBusy(false);
    if (!res.ok) {
      setError(res.error ?? "Couldn't update endpoint access.");
      return;
    }
    onSaved(`Updated cluster endpoint access to ${endpointAccessLabel(access)}.`);
  }

  return (
    <Modal
      title="Manage endpoint access"
      onClose={onClose}
      footer={
        <>
          <button type="button" className={btn} onClick={onClose}>
            Cancel
          </button>
          <button type="button" className={btnPrimary} disabled={busy} onClick={save}>
            {busy ? "Saving…" : "Save changes"}
          </button>
        </>
      }
    >
      <ErrorAlert message={error} />
      <div className="space-y-2.5 text-sm">
        {(["private", "public-and-private", "public"] as EksEndpointAccess[]).map((mode) => (
          <label
            key={mode}
            className={`flex cursor-pointer items-start gap-2.5 rounded-xl border p-3 ${
              access === mode ? "border-link bg-[#f0f7ff]" : "border-line hover:bg-[#f9f9fa]"
            }`}
          >
            <input
              type="radio"
              name="eks-endpoint-access"
              className="mt-0.5"
              checked={access === mode}
              onChange={() => setAccess(mode)}
            />
            <span>
              <span className="font-bold">{endpointAccessLabel(mode)}</span>
              <span className="block text-xs text-[#414d5c]">
                {mode === "private"
                  ? "Reachable only within rivanshell-net."
                  : mode === "public-and-private"
                    ? "Reachable within rivanshell-net and on a published VM port."
                    : "Published on a host VM port for external kubectl clients."}
              </span>
            </span>
          </label>
        ))}
      </div>
    </Modal>
  );
}
