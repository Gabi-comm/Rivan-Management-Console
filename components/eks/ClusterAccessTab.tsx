"use client";

import { useCallback, useEffect, useState } from "react";
import {
  ArrowLeft,
  CheckCircle2,
  Download,
  Eye,
  KeyRound,
  Plus,
  RotateCw,
  ShieldCheck,
  Terminal,
  Trash2,
} from "lucide-react";
import {
  EKS_ACCESS_POLICIES,
  EKS_ACCESS_ROUTES,
  EKS_ROUTES,
  type EksAccessEntriesResponse,
  type EksAccessEntry,
  type EksAccessScope,
  type EksAssociatedAccessPolicy,
  type EksCluster,
} from "@/lib/eks-types";
import type { Tag } from "@/lib/vpc-plan";
import { FilterBar } from "@/components/vpc/VpcDetails";
import { CopyButton, ErrorAlert, KeyValue, Modal } from "@/components/vpc/ui";
import { btn, btnPrimary, field, fieldError } from "@/components/vpc/styles";
import {
  CopyableCommand,
  EksSection,
  EksTagEditor,
  TypedDeleteModal,
} from "./EksUi";
import { dash, downloadBlob, eksSend, when } from "./format";

type StagedPolicy = {
  policyArn: string;
  accessScope: EksAccessScope;
};

function policyShortName(arn: string): string {
  const found = EKS_ACCESS_POLICIES.find((p) => p.arn === arn);
  if (found) return found.name;
  const idx = arn.lastIndexOf("/");
  return idx >= 0 ? arn.slice(idx + 1) : arn;
}

function formatScope(scope: EksAccessScope): string {
  if (scope.type === "namespace") {
    const ns = scope.namespaces ?? [];
    return ns.length > 0 ? `Namespaces: ${ns.join(", ")}` : "Namespace";
  }
  return "Cluster";
}

function parseListInput(raw: string): string[] {
  return [...new Set(raw.split(/[\n,]+/).map((s) => s.trim()).filter(Boolean))];
}

function authModeLabel(mode: "API" | "API_AND_CONFIG_MAP"): string {
  return mode === "API"
    ? "EKS API (API)"
    : "EKS API and ConfigMap (API_AND_CONFIG_MAP)";
}

export function ClusterAccessTab({
  cluster,
  region,
}: {
  cluster: EksCluster;
  region: string;
}) {
  const [downloading, setDownloading] = useState(false);
  const [downloadError, setDownloadError] = useState<string | null>(null);

  const [entries, setEntries] = useState<EksAccessEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [reloadTick, setReloadTick] = useState(0);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [query, setQuery] = useState("");
  const [selectedArn, setSelectedArn] = useState<string | null>(null);
  const [detailArn, setDetailArn] = useState<string | null>(null);
  const [createOpen, setCreateOpen] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<EksAccessEntry | null>(null);

  const canDownload = cluster.status === "ACTIVE" || cluster.status === "UPDATING";
  const filename = `${cluster.name}-kubeconfig.yaml`;

  const authMode = cluster.accessConfig?.authenticationMode ?? "API_AND_CONFIG_MAP";
  const bootstrapAdmin =
    cluster.accessConfig?.bootstrapClusterCreatorAdminPermissions ?? true;

  const refresh = useCallback(() => {
    setRefreshing(true);
    setReloadTick((n) => n + 1);
  }, []);

  useEffect(() => {
    let active = true;
    (async () => {
      const res = await eksSend(EKS_ACCESS_ROUTES.entries(cluster.name), "GET");
      if (!active) return;
      setLoading(false);
      setRefreshing(false);
      if (!res.ok) {
        setLoadError(res.error ?? "Couldn't load IAM access entries.");
        return;
      }
      const data = res as unknown as EksAccessEntriesResponse;
      setLoadError(null);
      setEntries(Array.isArray(data.accessEntries) ? data.accessEntries : []);
    })();
    return () => {
      active = false;
    };
  }, [cluster.name, reloadTick]);

  async function handleDownload() {
    setDownloading(true);
    setDownloadError(null);
    const res = await downloadBlob(EKS_ROUTES.kubeconfig(cluster.name), filename);
    setDownloading(false);
    if (!res.ok) {
      setDownloadError(res.error ?? "Couldn't download kubeconfig.");
    }
  }

  async function confirmDelete(
    entry: EksAccessEntry,
  ): Promise<{ ok: boolean; error?: string }> {
    const res = await eksSend(
      EKS_ACCESS_ROUTES.entry(cluster.name, entry.principalArn),
      "DELETE",
    );
    if (!res.ok) {
      return { ok: false, error: res.error ?? "Couldn't delete access entry." };
    }
    setNotice(`Deleted IAM access entry for ${entry.principalArn}.`);
    if (selectedArn === entry.principalArn) setSelectedArn(null);
    if (detailArn === entry.principalArn) setDetailArn(null);
    refresh();
    return { ok: true };
  }

  const filtered = entries.filter((e) =>
    [
      e.principalArn,
      e.type,
      e.username,
      ...e.kubernetesGroups,
      ...e.associatedAccessPolicies.map((p) => policyShortName(p.policyArn)),
    ]
      .join(" ")
      .toLowerCase()
      .includes(query.toLowerCase()),
  );

  const selectedEntry = entries.find((e) => e.principalArn === selectedArn) ?? null;
  const detailEntry = entries.find((e) => e.principalArn === detailArn) ?? null;

  return (
    <div className="space-y-4">
      {notice && (
        <div
          role="status"
          className="rounded-lg border-l-4 border-link bg-[#f0f7ff] px-4 py-3 text-sm"
        >
          {notice}
        </div>
      )}

      {/* Access configuration summary */}
      <EksSection
        title="Access configuration"
        hint="Cluster authentication mode and initial cluster-creator administrator permissions."
      >
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          <KeyValue label="Authentication mode">
            <span className="inline-flex items-center gap-1.5 font-medium text-[#0f141a]">
              <ShieldCheck size={15} className="shrink-0 text-link" aria-hidden />
              <span>{authModeLabel(authMode)}</span>
            </span>
          </KeyValue>
          <KeyValue label="Bootstrap cluster-creator admin">
            {bootstrapAdmin ? (
              <span className="inline-flex items-center gap-1.5 font-medium text-[#00802f]">
                <CheckCircle2 size={14} className="shrink-0" aria-hidden />
                <span>Enabled</span>
              </span>
            ) : (
              <span className="text-muted">Disabled</span>
            )}
          </KeyValue>
          <KeyValue label="Cluster IAM role ARN">
            <span className="inline-flex flex-wrap items-center gap-1.5 break-all font-mono text-xs">
              <span>{cluster.roleArn}</span>
              <CopyButton value={cluster.roleArn} label="role ARN" />
            </span>
          </KeyValue>
        </div>
      </EksSection>

      {/* IAM access entries: either detail view or list table */}
      {detailEntry ? (
        <AccessEntryDetailView
          clusterName={cluster.name}
          entry={detailEntry}
          onBack={() => setDetailArn(null)}
          onDelete={() => setDeleteTarget(detailEntry)}
          onChanged={(msg) => {
            setNotice(msg);
            refresh();
          }}
        />
      ) : (
        <EksSection
          title={
            <>
              IAM access entries{" "}
              <span className="font-normal text-muted">
                ({selectedEntry ? 1 : 0}/{filtered.length})
              </span>
            </>
          }
          hint="Grant IAM principals Kubernetes permissions via EKS access policies or Kubernetes groups."
          actions={
            <>
              <button
                type="button"
                className={`${btn} px-2 py-1.5`}
                aria-label="Refresh access entries"
                disabled={refreshing}
                onClick={refresh}
              >
                <RotateCw size={15} className={refreshing ? "animate-spin" : ""} />
              </button>
              <button
                type="button"
                className={btn}
                disabled={!selectedEntry}
                onClick={() => selectedEntry && setDetailArn(selectedEntry.principalArn)}
              >
                <Eye size={14} aria-hidden /> View details
              </button>
              <button
                type="button"
                className={btn}
                disabled={!selectedEntry}
                onClick={() => selectedEntry && setDeleteTarget(selectedEntry)}
              >
                <Trash2 size={14} aria-hidden /> Delete
              </button>
              <button
                type="button"
                className={btnPrimary}
                onClick={() => setCreateOpen(true)}
              >
                <Plus size={14} aria-hidden /> Create access entry
              </button>
            </>
          }
        >
          <ErrorAlert message={loadError} />

          <div className="mb-2">
            <FilterBar
              value={query}
              onChange={setQuery}
              placeholder="Filter access entries by principal ARN, username, group, or policy"
            />
          </div>

          <div className="overflow-x-auto">
            <table className="w-full min-w-[780px] text-left text-sm">
              <thead>
                <tr className="border-b border-[#c6c6cd]">
                  <th className="w-10 py-2 pl-2" aria-label="Select" />
                  <th className="px-3 py-2 font-bold">IAM principal ARN</th>
                  <th className="px-3 py-2 font-bold">Type</th>
                  <th className="px-3 py-2 font-bold">Username</th>
                  <th className="px-3 py-2 font-bold">Kubernetes groups</th>
                  <th className="px-3 py-2 font-bold">Access policies</th>
                  <th className="px-3 py-2 font-bold">Created</th>
                </tr>
              </thead>
              <tbody>
                {filtered.map((entry) => {
                  const on = entry.principalArn === selectedArn;
                  return (
                    <tr
                      key={entry.principalArn}
                      onClick={() => setSelectedArn(on ? null : entry.principalArn)}
                      className={`cursor-pointer border-b border-line last:border-0 ${
                        on
                          ? "bg-[#f0f7ff] outline outline-2 -outline-offset-2 outline-link"
                          : "hover:bg-[#f9f9fa]"
                      }`}
                    >
                      <td className="py-2.5 pl-2">
                        <input
                          type="radio"
                          name="selected-eks-access-entry"
                          checked={on}
                          onChange={() => setSelectedArn(entry.principalArn)}
                          onClick={(e) => e.stopPropagation()}
                          aria-label={`Select access entry ${entry.principalArn}`}
                        />
                      </td>
                      <td className="max-w-[280px] px-3 py-2.5">
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            setDetailArn(entry.principalArn);
                          }}
                          title={entry.principalArn}
                          className="block max-w-full truncate text-left font-mono text-xs font-semibold text-link underline decoration-1 underline-offset-2 hover:text-[#065299]"
                        >
                          {entry.principalArn}
                        </button>
                      </td>
                      <td className="whitespace-nowrap px-3 py-2.5 font-mono text-xs">
                        {entry.type}
                      </td>
                      <td className="max-w-[180px] truncate px-3 py-2.5 font-mono text-xs" title={entry.username}>
                        {entry.username || dash}
                      </td>
                      <td className="px-3 py-2.5">
                        {entry.kubernetesGroups.length === 0 ? (
                          <span className="text-muted">{dash}</span>
                        ) : (
                          <div className="flex flex-wrap gap-1">
                            {entry.kubernetesGroups.map((g) => (
                              <span
                                key={g}
                                className="rounded bg-[#f3f3f7] px-1.5 py-0.5 font-mono text-[11px] text-[#0f141a]"
                              >
                                {g}
                              </span>
                            ))}
                          </div>
                        )}
                      </td>
                      <td className="px-3 py-2.5">
                        {entry.associatedAccessPolicies.length === 0 ? (
                          <span className="text-muted">None</span>
                        ) : (
                          <div className="flex flex-wrap gap-1">
                            {entry.associatedAccessPolicies.map((p) => (
                              <span
                                key={p.policyArn}
                                className="rounded bg-[#f0f7ff] px-1.5 py-0.5 text-[11px] font-semibold text-link"
                                title={`${policyShortName(p.policyArn)} (${formatScope(p.accessScope)})`}
                              >
                                {policyShortName(p.policyArn)}
                              </span>
                            ))}
                          </div>
                        )}
                      </td>
                      <td className="whitespace-nowrap px-3 py-2.5 text-xs text-[#414d5c]">
                        {when(entry.createdAt)}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>

            {loading && entries.length === 0 && (
              <p className="py-8 text-center text-sm text-muted">Loading IAM access entries…</p>
            )}

            {!loading && filtered.length === 0 && (
              <div className="py-8 text-center text-sm">
                <KeyRound size={28} className="mx-auto mb-2 text-muted" aria-hidden />
                <p className="font-bold">
                  {entries.length === 0 ? "No IAM access entries" : "No matching access entries"}
                </p>
                <p className="mt-1 text-muted">
                  {entries.length === 0
                    ? "Create an IAM access entry to grant an IAM user or role access to this cluster."
                    : "Try adjusting or clearing your filter."}
                </p>
                {entries.length === 0 && (
                  <div className="mt-4 inline-block">
                    <button
                      type="button"
                      className={btnPrimary}
                      onClick={() => setCreateOpen(true)}
                    >
                      Create access entry
                    </button>
                  </div>
                )}
              </div>
            )}
          </div>
        </EksSection>
      )}

      {/* Kubeconfig download */}
      <EksSection
        title="Kubeconfig download"
        hint="Download a ready-to-use kubeconfig file for kubectl access from RivanShell or your workstation."
      >
        <ErrorAlert message={downloadError} />
        <div className="flex flex-wrap items-center gap-3">
          <button
            type="button"
            className={btnPrimary}
            disabled={!canDownload || downloading}
            onClick={handleDownload}
          >
            <Download size={15} aria-hidden />{" "}
            {downloading ? "Downloading…" : "Download kubeconfig"}
          </button>
          {!canDownload ? (
            <span className="text-xs text-muted">
              Available once the cluster status is ACTIVE.
            </span>
          ) : cluster.simulated ? (
            <span className="text-xs text-[#8a5a00]">
              Simulation mode: downloads a placeholder kubeconfig without a live API server.
            </span>
          ) : null}
        </div>

        <div className="mt-4 space-y-2.5 rounded-xl border border-line bg-[#f9f9fa] p-4">
          <div className="flex items-center gap-2 text-xs font-bold uppercase tracking-wide text-[#414d5c]">
            <Terminal size={14} aria-hidden /> Using kubeconfig in RivanShell
          </div>
          <CopyableCommand
            label="Save and verify nodes"
            command={`mkdir -p ~/.kube && cp ~/Downloads/${filename} ~/.kube/config && chmod 600 ~/.kube/config && kubectl get nodes`}
          />
        </div>
      </EksSection>

      {/* AWS CLI & IAM access */}
      <EksSection
        title="AWS CLI & IAM access"
        hint="Configure kubectl with the AWS CLI using IAM authentication and EKS access entries."
      >
        <CopyableCommand
          label="AWS CLI kubeconfig command (RivanShell)"
          command={`aws eks update-kubeconfig --region ${region} --name ${cluster.name}`}
        />
        <p className="mt-2.5 text-xs text-[#414d5c]">
          In RivanShell, <code className="font-mono">AWS_ENDPOINT_URL_EKS</code> is preconfigured to{" "}
          <code className="font-mono">http://eks.rivan.internal:9000</code>. Requests authenticate with your IAM
          access keys via <code className="font-mono">aws eks get-token</code> and map to the IAM access entries and
          policies configured above.
        </p>
      </EksSection>

      {createOpen && (
        <CreateAccessEntryModal
          clusterName={cluster.name}
          onClose={() => setCreateOpen(false)}
          onCreated={(created, warning) => {
            setCreateOpen(false);
            setSelectedArn(created.principalArn);
            setNotice(
              warning
                ? `Created access entry for ${created.principalArn}, with a policy warning: ${warning}`
                : `Created IAM access entry for ${created.principalArn}.`,
            );
            refresh();
          }}
        />
      )}

      {deleteTarget && (
        <TypedDeleteModal
          title="Delete IAM access entry"
          resourceLabel="IAM principal ARN"
          resourceName={deleteTarget.principalArn}
          warning="Deleting this access entry immediately revokes all associated EKS access policies and Kubernetes group mappings for this IAM principal."
          onConfirm={() => confirmDelete(deleteTarget)}
          onClose={() => setDeleteTarget(null)}
        />
      )}
    </div>
  );
}

function AccessEntryDetailView({
  clusterName,
  entry,
  onBack,
  onDelete,
  onChanged,
}: {
  clusterName: string;
  entry: EksAccessEntry;
  onBack: () => void;
  onDelete: () => void;
  onChanged: (message: string) => void;
}) {
  const [policyArn, setPolicyArn] = useState(EKS_ACCESS_POLICIES[0].arn);
  const [scopeType, setScopeType] = useState<"cluster" | "namespace">("cluster");
  const [namespacesInput, setNamespacesInput] = useState("");
  const [busyPolicy, setBusyPolicy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const tagEntries = Object.entries(entry.tags ?? {});

  async function associatePolicy() {
    setError(null);
    const namespaces = scopeType === "namespace" ? parseListInput(namespacesInput) : undefined;
    if (scopeType === "namespace" && (!namespaces || namespaces.length === 0)) {
      setError("Enter at least one Kubernetes namespace for namespace-scoped policies.");
      return;
    }
    const accessScope: EksAccessScope =
      scopeType === "namespace" ? { type: "namespace", namespaces } : { type: "cluster" };

    setBusyPolicy("associate");
    const res = await eksSend(
      EKS_ACCESS_ROUTES.policies(clusterName, entry.principalArn),
      "POST",
      { policyArn, accessScope },
    );
    setBusyPolicy(null);
    if (!res.ok) {
      setError(res.error ?? "Couldn't associate access policy.");
      return;
    }
    setNamespacesInput("");
    onChanged(
      `Associated ${policyShortName(policyArn)} (${formatScope(accessScope)}) with ${entry.principalArn}.`,
    );
  }

  async function disassociatePolicy(policy: EksAssociatedAccessPolicy) {
    setError(null);
    setBusyPolicy(policy.policyArn);
    const url = `${EKS_ACCESS_ROUTES.policies(clusterName, entry.principalArn)}?policyArn=${encodeURIComponent(policy.policyArn)}`;
    const res = await eksSend(url, "DELETE");
    setBusyPolicy(null);
    if (!res.ok) {
      setError(res.error ?? "Couldn't disassociate access policy.");
      return;
    }
    onChanged(
      `Disassociated ${policyShortName(policy.policyArn)} from ${entry.principalArn}.`,
    );
  }

  return (
    <div className="space-y-4">
      <EksSection
        title="IAM access entry details"
        actions={
          <>
            <button type="button" className={btn} onClick={onBack}>
              <ArrowLeft size={14} aria-hidden /> All access entries
            </button>
            <button type="button" className={btn} onClick={onDelete}>
              <Trash2 size={14} aria-hidden /> Delete
            </button>
          </>
        }
      >
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          <div className="sm:col-span-2">
            <KeyValue label="IAM principal ARN">
              <span className="inline-flex flex-wrap items-center gap-1.5 break-all font-mono text-xs">
                <span>{entry.principalArn}</span>
                <CopyButton value={entry.principalArn} label="principal ARN" />
              </span>
            </KeyValue>
          </div>
          <KeyValue label="Type">
            <span className="font-mono text-xs">{entry.type}</span>
          </KeyValue>
          <div className="sm:col-span-2">
            <KeyValue label="Access entry ARN">
              <span className="inline-flex flex-wrap items-center gap-1.5 break-all font-mono text-xs">
                <span>{entry.accessEntryArn}</span>
                <CopyButton value={entry.accessEntryArn} label="access entry ARN" />
              </span>
            </KeyValue>
          </div>
          <KeyValue label="Username">
            <span className="break-all font-mono text-xs">{entry.username || dash}</span>
          </KeyValue>
          <KeyValue label="Kubernetes groups">
            {entry.kubernetesGroups.length === 0 ? (
              <span className="text-muted">{dash}</span>
            ) : (
              <div className="mt-0.5 flex flex-wrap gap-1">
                {entry.kubernetesGroups.map((g) => (
                  <span
                    key={g}
                    className="rounded bg-[#f3f3f7] px-1.5 py-0.5 font-mono text-xs text-[#0f141a]"
                  >
                    {g}
                  </span>
                ))}
              </div>
            )}
          </KeyValue>
          <KeyValue label="Created">{when(entry.createdAt)}</KeyValue>
          <KeyValue label="Modified">{when(entry.modifiedAt)}</KeyValue>
        </div>

        {tagEntries.length > 0 && (
          <div className="mt-4 border-t border-line pt-4">
            <h3 className="text-sm font-bold text-[#0f141a]">
              Tags <span className="font-normal text-muted">({tagEntries.length})</span>
            </h3>
            <div className="mt-2 overflow-x-auto">
              <table className="w-full min-w-[360px] text-left text-xs">
                <thead>
                  <tr className="border-b border-[#c6c6cd]">
                    <th className="py-1.5 pr-4 font-bold">Key</th>
                    <th className="py-1.5 font-bold">Value</th>
                  </tr>
                </thead>
                <tbody>
                  {tagEntries.map(([k, v]) => (
                    <tr key={k} className="border-b border-line last:border-0">
                      <td className="py-1.5 pr-4 font-mono font-semibold">{k}</td>
                      <td className="py-1.5 font-mono">{v || dash}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </EksSection>

      <EksSection
        title={
          <>
            Access policies{" "}
            <span className="font-normal text-muted">
              ({entry.associatedAccessPolicies.length})
            </span>
          </>
        }
        hint="Associate or disassociate Amazon EKS access policies scoped to the entire cluster or specific namespaces."
      >
        <ErrorAlert message={error} />

        <div className="overflow-x-auto">
          <table className="w-full min-w-[640px] text-left text-sm">
            <thead>
              <tr className="border-b border-[#c6c6cd]">
                <th className="py-2 pr-4 font-bold">Policy name</th>
                <th className="py-2 pr-4 font-bold">Access scope</th>
                <th className="py-2 pr-4 font-bold">Associated</th>
                <th className="py-2 font-bold">Actions</th>
              </tr>
            </thead>
            <tbody>
              {entry.associatedAccessPolicies.map((policy) => (
                <tr
                  key={policy.policyArn}
                  className="border-b border-line last:border-0 hover:bg-[#f9f9fa]"
                >
                  <td className="py-2.5 pr-4">
                    <div className="font-semibold text-[#0f141a]">
                      {policyShortName(policy.policyArn)}
                    </div>
                    <div className="font-mono text-[11px] text-muted">{policy.policyArn}</div>
                  </td>
                  <td className="whitespace-nowrap py-2.5 pr-4 text-xs">
                    <span
                      className={`rounded px-2 py-0.5 font-semibold ${
                        policy.accessScope.type === "cluster"
                          ? "bg-[#f0f7ff] text-link"
                          : "bg-[#f3f3f7] text-[#414d5c]"
                      }`}
                    >
                      {formatScope(policy.accessScope)}
                    </span>
                  </td>
                  <td className="whitespace-nowrap py-2.5 pr-4 text-xs text-[#414d5c]">
                    {when(policy.associatedAt)}
                  </td>
                  <td className="whitespace-nowrap py-2.5">
                    <button
                      type="button"
                      className={`${btn} py-1 text-xs`}
                      disabled={busyPolicy !== null}
                      onClick={() => disassociatePolicy(policy)}
                    >
                      {busyPolicy === policy.policyArn ? "Disassociating…" : "Disassociate"}
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>

          {entry.associatedAccessPolicies.length === 0 && (
            <p className="py-5 text-center text-sm text-muted">
              No access policies are associated with this entry yet.
            </p>
          )}
        </div>

        {/* Associate policy form */}
        <div className="mt-4 rounded-xl border border-line bg-[#f9f9fa] p-4">
          <h3 className="text-sm font-bold text-[#0f141a]">Associate access policy</h3>
          <div className="mt-3 grid gap-3 sm:grid-cols-2">
            <label className="block text-xs font-semibold text-[#414d5c]">
              Policy
              <select
                className={`${field} mt-1 font-normal`}
                value={policyArn}
                onChange={(e) => setPolicyArn(e.target.value)}
                disabled={busyPolicy !== null}
              >
                {EKS_ACCESS_POLICIES.map((p) => (
                  <option key={p.arn} value={p.arn}>
                    {p.name}
                  </option>
                ))}
              </select>
            </label>

            <div>
              <div className="text-xs font-semibold text-[#414d5c]">Access scope</div>
              <div className="mt-2 flex flex-wrap items-center gap-4 text-sm">
                <label className="inline-flex cursor-pointer items-center gap-1.5">
                  <input
                    type="radio"
                    name="detail-access-scope"
                    checked={scopeType === "cluster"}
                    onChange={() => setScopeType("cluster")}
                    disabled={busyPolicy !== null}
                  />
                  <span>Cluster</span>
                </label>
                <label className="inline-flex cursor-pointer items-center gap-1.5">
                  <input
                    type="radio"
                    name="detail-access-scope"
                    checked={scopeType === "namespace"}
                    onChange={() => setScopeType("namespace")}
                    disabled={busyPolicy !== null}
                  />
                  <span>Kubernetes namespace</span>
                </label>
              </div>
            </div>
          </div>

          {scopeType === "namespace" && (
            <label className="mt-3 block text-xs font-semibold text-[#414d5c]">
              Namespaces (comma-separated)
              <input
                className={`${field} mt-1 font-normal`}
                placeholder="e.g. default, staging, apps"
                value={namespacesInput}
                onChange={(e) => setNamespacesInput(e.target.value)}
                disabled={busyPolicy !== null}
              />
            </label>
          )}

          <div className="mt-3 flex justify-end">
            <button
              type="button"
              className={btnPrimary}
              disabled={busyPolicy !== null}
              onClick={associatePolicy}
            >
              <Plus size={14} aria-hidden />{" "}
              {busyPolicy === "associate" ? "Associating…" : "Add policy"}
            </button>
          </div>
        </div>
      </EksSection>
    </div>
  );
}

function CreateAccessEntryModal({
  clusterName,
  onClose,
  onCreated,
}: {
  clusterName: string;
  onClose: () => void;
  onCreated: (entry: EksAccessEntry, policyWarning?: string) => void;
}) {
  const [principalArn, setPrincipalArn] = useState("");
  const [username, setUsername] = useState("");
  const [groupsInput, setGroupsInput] = useState("");
  const [tags, setTags] = useState<Tag[]>([]);

  const [stagedPolicies, setStagedPolicies] = useState<StagedPolicy[]>([]);
  const [draftPolicyArn, setDraftPolicyArn] = useState(EKS_ACCESS_POLICIES[0].arn);
  const [draftScopeType, setDraftScopeType] = useState<"cluster" | "namespace">("cluster");
  const [draftNamespaces, setDraftNamespaces] = useState("");
  const [policyDraftError, setPolicyDraftError] = useState<string | null>(null);

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});

  function addStagedPolicy() {
    setPolicyDraftError(null);
    const namespaces =
      draftScopeType === "namespace" ? parseListInput(draftNamespaces) : undefined;
    if (draftScopeType === "namespace" && (!namespaces || namespaces.length === 0)) {
      setPolicyDraftError("Enter at least one namespace.");
      return;
    }
    const next: StagedPolicy = {
      policyArn: draftPolicyArn,
      accessScope:
        draftScopeType === "namespace"
          ? { type: "namespace", namespaces }
          : { type: "cluster" },
    };
    setStagedPolicies((prev) => [
      ...prev.filter((p) => p.policyArn !== next.policyArn),
      next,
    ]);
    setDraftNamespaces("");
  }

  async function submit() {
    setBusy(true);
    setError(null);
    setFieldErrors({});

    const tagMap: Record<string, string> = {};
    for (const t of tags) {
      const k = t.key.trim();
      if (k) tagMap[k] = t.value.trim();
    }

    const kubernetesGroups = parseListInput(groupsInput);
    const body = {
      principalArn: principalArn.trim(),
      type: "STANDARD" as const,
      ...(username.trim() ? { username: username.trim() } : {}),
      ...(kubernetesGroups.length > 0 ? { kubernetesGroups } : {}),
      ...(Object.keys(tagMap).length > 0 ? { tags: tagMap } : {}),
    };

    const res = await eksSend(EKS_ACCESS_ROUTES.entries(clusterName), "POST", body);
    if (!res.ok) {
      setBusy(false);
      setError(res.error ?? "Couldn't create IAM access entry.");
      if (res.errors) setFieldErrors(res.errors);
      return;
    }

    const created = res.accessEntry as EksAccessEntry;
    const warnings: string[] = [];

    for (const p of stagedPolicies) {
      const pRes = await eksSend(
        EKS_ACCESS_ROUTES.policies(clusterName, created.principalArn),
        "POST",
        { policyArn: p.policyArn, accessScope: p.accessScope },
      );
      if (!pRes.ok) {
        warnings.push(`${policyShortName(p.policyArn)}: ${pRes.error ?? "failed"}`);
      }
    }

    setBusy(false);
    onCreated(created, warnings.length > 0 ? warnings.join("; ") : undefined);
  }

  return (
    <Modal
      title="Create IAM access entry"
      wide
      onClose={onClose}
      footer={
        <>
          <button type="button" className={btn} onClick={onClose} disabled={busy}>
            Cancel
          </button>
          <button type="button" className={btnPrimary} onClick={submit} disabled={busy}>
            {busy ? "Creating…" : "Create access entry"}
          </button>
        </>
      }
    >
      <ErrorAlert message={error} />

      <div className="space-y-4">
        <label className="block text-sm font-semibold">
          IAM principal ARN
          <input
            className={`${field} mt-1 font-mono text-xs font-normal ${fieldErrors.principalArn ? fieldError : ""}`}
            placeholder="arn:aws:iam::123456789012:role/eks-developer"
            value={principalArn}
            onChange={(e) => setPrincipalArn(e.target.value)}
            disabled={busy}
          />
          <span className="mt-1 block text-xs font-normal text-muted">
            ARN of an IAM user, IAM role, or account root in this account.
          </span>
          {fieldErrors.principalArn && (
            <span className="mt-1 block text-xs font-normal text-[#db0000]">
              {fieldErrors.principalArn}
            </span>
          )}
        </label>

        <div className="grid gap-4 sm:grid-cols-2">
          <label className="block text-sm font-semibold">
            Type
            <select className={`${field} mt-1 font-normal`} value="STANDARD" disabled>
              <option value="STANDARD">Standard (STANDARD)</option>
            </select>
          </label>

          <label className="block text-sm font-semibold">
            Username — optional
            <input
              className={`${field} mt-1 font-normal ${fieldErrors.username ? fieldError : ""}`}
              placeholder="Defaults to IAM principal ARN"
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              disabled={busy}
            />
            {fieldErrors.username && (
              <span className="mt-1 block text-xs font-normal text-[#db0000]">
                {fieldErrors.username}
              </span>
            )}
          </label>
        </div>

        <label className="block text-sm font-semibold">
          Kubernetes groups — optional
          <input
            className={`${field} mt-1 font-normal ${fieldErrors.kubernetesGroups ? fieldError : ""}`}
            placeholder="e.g. developers, view-only"
            value={groupsInput}
            onChange={(e) => setGroupsInput(e.target.value)}
            disabled={busy}
          />
          <span className="mt-1 block text-xs font-normal text-muted">
            Comma-separated Kubernetes RBAC group names to bind to this principal.
          </span>
        </label>

        {/* Associate access policies */}
        <div className="rounded-xl border border-line bg-[#f9f9fa] p-3.5">
          <div className="text-sm font-bold text-[#0f141a]">
            Access policies — optional
          </div>
          <p className="mt-0.5 text-xs text-[#414d5c]">
            Associate one or more Amazon EKS access policies with cluster or namespace scope.
          </p>

          <div className="mt-3 grid gap-3 sm:grid-cols-2">
            <label className="block text-xs font-semibold text-[#414d5c]">
              Policy
              <select
                className={`${field} mt-1 font-normal`}
                value={draftPolicyArn}
                onChange={(e) => setDraftPolicyArn(e.target.value)}
                disabled={busy}
              >
                {EKS_ACCESS_POLICIES.map((p) => (
                  <option key={p.arn} value={p.arn}>
                    {p.name}
                  </option>
                ))}
              </select>
            </label>

            <div>
              <div className="text-xs font-semibold text-[#414d5c]">Access scope</div>
              <div className="mt-2 flex flex-wrap items-center gap-4 text-sm">
                <label className="inline-flex cursor-pointer items-center gap-1.5">
                  <input
                    type="radio"
                    name="create-access-scope"
                    checked={draftScopeType === "cluster"}
                    onChange={() => setDraftScopeType("cluster")}
                    disabled={busy}
                  />
                  <span>Cluster</span>
                </label>
                <label className="inline-flex cursor-pointer items-center gap-1.5">
                  <input
                    type="radio"
                    name="create-access-scope"
                    checked={draftScopeType === "namespace"}
                    onChange={() => setDraftScopeType("namespace")}
                    disabled={busy}
                  />
                  <span>Namespace</span>
                </label>
              </div>
            </div>
          </div>

          {draftScopeType === "namespace" && (
            <label className="mt-2.5 block text-xs font-semibold text-[#414d5c]">
              Namespaces (comma-separated)
              <input
                className={`${field} mt-1 font-normal`}
                placeholder="e.g. default, staging"
                value={draftNamespaces}
                onChange={(e) => setDraftNamespaces(e.target.value)}
                disabled={busy}
              />
            </label>
          )}

          {policyDraftError && (
            <p className="mt-1.5 text-xs text-[#db0000]">{policyDraftError}</p>
          )}

          <div className="mt-2.5">
            <button
              type="button"
              className={btn}
              disabled={busy}
              onClick={addStagedPolicy}
            >
              <Plus size={14} aria-hidden /> Add policy
            </button>
          </div>

          {stagedPolicies.length > 0 && (
            <ul className="mt-3 space-y-1.5 border-t border-line pt-2.5">
              {stagedPolicies.map((p) => (
                <li
                  key={p.policyArn}
                  className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-line bg-white px-3 py-1.5 text-xs"
                >
                  <div>
                    <span className="font-semibold text-[#0f141a]">
                      {policyShortName(p.policyArn)}
                    </span>{" "}
                    <span className="text-muted">({formatScope(p.accessScope)})</span>
                  </div>
                  <button
                    type="button"
                    className="font-semibold text-[#db0000] hover:underline"
                    disabled={busy}
                    onClick={() =>
                      setStagedPolicies((prev) =>
                        prev.filter((x) => x.policyArn !== p.policyArn),
                      )
                    }
                  >
                    Remove
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>

        <div>
          <div className="mb-1.5 text-sm font-semibold">Tags — optional</div>
          <EksTagEditor tags={tags} onChange={setTags} errors={fieldErrors} disabled={busy} />
        </div>
      </div>
    </Modal>
  );
}
