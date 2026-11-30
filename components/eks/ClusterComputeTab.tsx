"use client";

import Link from "next/link";
import { Fragment, useState } from "react";
import { ChevronDown, ChevronRight, Plus, SlidersHorizontal, Trash2 } from "lucide-react";
import {
  EKS_ROUTES,
  type EksAvailability,
  type EksCluster,
  type EksLimits,
  type EksNodeGroup,
} from "@/lib/eks-types";
import { ErrorAlert, KeyValue, Modal } from "@/components/vpc/ui";
import { btn, btnPrimary, field, fieldError } from "@/components/vpc/styles";
import { EksLimitBanner, EksLimitsBar, EksStatusBadge, TypedDeleteModal } from "./EksUi";
import { dash, eksSend, formatHourly, isLimitError, when } from "./format";
import type { EksNetworkOptions } from "./network-options";

export function ClusterComputeTab({
  cluster,
  nodeGroups,
  limits,
  availability,
  maxNodeGroupSize,
  network,
  onChanged,
}: {
  cluster: EksCluster;
  nodeGroups: EksNodeGroup[];
  limits: EksLimits | null;
  availability: EksAvailability | null;
  maxNodeGroupSize: number;
  network: EksNetworkOptions;
  onChanged: (notice?: string) => void;
}) {
  const [expanded, setExpanded] = useState<string | null>(null);
  const [editTarget, setEditTarget] = useState<EksNodeGroup | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<EksNodeGroup | null>(null);
  const [limitError, setLimitError] = useState<string | null>(null);

  const unavailable = availability !== null && !availability.enabled;
  const canAdd = cluster.status === "ACTIVE" && !unavailable;
  const addHref = `/console/eks/clusters/${encodeURIComponent(cluster.name)}/node-groups/create`;

  async function confirmDelete(ng: EksNodeGroup): Promise<{ ok: boolean; error?: string }> {
    const res = await eksSend(EKS_ROUTES.nodeGroup(cluster.name, ng.name), "DELETE");
    if (!res.ok) {
      if (isLimitError(res)) {
        setLimitError(res.error ?? "Limit exceeded.");
      }
      return { ok: false, error: res.error ?? "Couldn't delete node group." };
    }
    onChanged(`Deleting node group ${ng.name}.`);
    return { ok: true };
  }

  function subnetSummary(ids: string[]) {
    if (ids.length === 0) return dash;
    return ids
      .map((id) => {
        const sub = network.subnets.find((s) => s.id === id);
        return sub?.az ? `${id} (${sub.az})` : id;
      })
      .join(", ");
  }

  return (
    <div className="space-y-4">
      <EksLimitsBar limits={limits} />
      <EksLimitBanner message={limitError} onDismiss={() => setLimitError(null)} />

      <section className="rounded-2xl border border-line bg-white px-5 py-4 shadow-sm">
        <div className="flex flex-wrap items-start gap-3">
          <div>
            <h2 className="text-lg font-bold">
              Node groups <span className="font-normal text-muted">({nodeGroups.length})</span>
            </h2>
            <p className="mt-0.5 text-xs text-[#414d5c]">
              Managed worker nodes running as k3s agent containers scaled to EC2 instance types.
            </p>
          </div>
          <div className="ml-auto flex flex-wrap items-center gap-2">
            {canAdd ? (
              <Link href={addHref} className={btnPrimary}>
                <Plus size={14} aria-hidden /> Add node group
              </Link>
            ) : (
              <button
                type="button"
                disabled
                title={unavailable ? availability?.message : "Cluster must be ACTIVE to add a node group."}
                className={btnPrimary}
              >
                <Plus size={14} aria-hidden /> Add node group
              </button>
            )}
          </div>
        </div>

        <div className="mt-3 overflow-x-auto">
          <table className="w-full min-w-[820px] text-left text-sm">
            <thead>
              <tr className="border-b border-[#c6c6cd]">
                <th className="w-8 py-2" aria-label="Expand" />
                <th className="px-3 py-2 font-bold">Name</th>
                <th className="px-3 py-2 font-bold">Status</th>
                <th className="px-3 py-2 font-bold">Instance type</th>
                <th className="px-3 py-2 font-bold">Desired / Min / Max</th>
                <th className="px-3 py-2 font-bold">Nodes ready</th>
                <th className="px-3 py-2 font-bold">Created</th>
                <th className="px-3 py-2 text-right font-bold">Actions</th>
              </tr>
            </thead>
            <tbody>
              {nodeGroups.map((ng) => {
                const isOpen = expanded === ng.name;
                const readyCount = ng.nodes.filter((n) => n.ready).length;
                const isBusy = ng.status === "DELETING" || ng.status === "CREATING";
                return (
                  <Fragment key={ng.name}>
                    <tr className="border-b border-line hover:bg-[#f9f9fa]">
                      <td className="py-2 pl-2">
                        <button
                          type="button"
                          onClick={() => setExpanded(isOpen ? null : ng.name)}
                          aria-label={`${isOpen ? "Collapse" : "Expand"} ${ng.name}`}
                          className="rounded p-1 text-black/60 hover:bg-black/5"
                        >
                          {isOpen ? <ChevronDown size={15} /> : <ChevronRight size={15} />}
                        </button>
                      </td>
                      <td className="whitespace-nowrap px-3 py-2 font-semibold">{ng.name}</td>
                      <td className="whitespace-nowrap px-3 py-2">
                        <EksStatusBadge status={ng.status} />
                      </td>
                      <td className="whitespace-nowrap px-3 py-2">
                        <span className="font-mono text-xs">{ng.instanceType}</span>{" "}
                        <span className="text-xs text-muted">({formatHourly(ng.nodeHourlyRate)}/node)</span>
                      </td>
                      <td className="whitespace-nowrap px-3 py-2">
                        <b>{ng.scaling.desiredSize}</b> / {ng.scaling.minSize} / {ng.scaling.maxSize}
                      </td>
                      <td className="whitespace-nowrap px-3 py-2">
                        {readyCount} / {ng.nodes.length}
                      </td>
                      <td className="whitespace-nowrap px-3 py-2 text-xs">{when(ng.createdAt)}</td>
                      <td className="whitespace-nowrap px-3 py-2 text-right">
                        <div className="inline-flex items-center gap-2">
                          <button
                            type="button"
                            className={btn}
                            disabled={
                              unavailable ||
                              cluster.status !== "ACTIVE" ||
                              !["ACTIVE", "DEGRADED"].includes(ng.status)
                            }
                            onClick={() => setEditTarget(ng)}
                          >
                            <SlidersHorizontal size={13} aria-hidden /> Edit scaling
                          </button>
                          <button
                            type="button"
                            className={btn}
                            disabled={isBusy || ng.status === "UPDATING"}
                            onClick={() => setDeleteTarget(ng)}
                          >
                            <Trash2 size={13} aria-hidden /> Delete
                          </button>
                        </div>
                      </td>
                    </tr>
                    {isOpen && (
                      <tr className="border-b border-line bg-[#f9f9fa]">
                        <td colSpan={8} className="px-5 py-3">
                          <div className="space-y-2 text-xs">
                            {ng.failureMessage && <ErrorAlert message={ng.failureMessage} />}
                            <div className="grid gap-3 sm:grid-cols-2">
                              <KeyValue label="ARN">
                                <span className="break-all font-mono text-xs">{ng.arn}</span>
                              </KeyValue>
                              <KeyValue label="Subnets">
                                <span className="break-all font-mono text-xs">{subnetSummary(ng.subnetIds)}</span>
                              </KeyValue>
                            </div>
                            <div>
                              <div className="font-bold text-[#414d5c]">Node containers ({ng.nodes.length})</div>
                              {ng.nodes.length === 0 ? (
                                <p className="mt-1 text-muted">No node containers provisioned yet.</p>
                              ) : (
                                <div className="mt-1.5 overflow-x-auto rounded-lg border border-line bg-white">
                                  <table className="w-full min-w-[460px] text-left text-xs">
                                    <thead>
                                      <tr className="border-b border-line bg-[#f9f9fa]">
                                        <th className="px-3 py-1.5 font-bold">Node</th>
                                        <th className="px-3 py-1.5 font-bold">Ready</th>
                                        <th className="px-3 py-1.5 font-bold">CPU</th>
                                        <th className="px-3 py-1.5 font-bold">Memory</th>
                                      </tr>
                                    </thead>
                                    <tbody>
                                      {ng.nodes.map((n) => (
                                        <tr key={n.name} className="border-b border-line last:border-0">
                                          <td className="px-3 py-1.5 font-mono">{n.name}</td>
                                          <td className="px-3 py-1.5">
                                            <EksStatusBadge status={n.ready ? "Ready" : "NotReady"} />
                                          </td>
                                          <td className="px-3 py-1.5">
                                            {n.cpuPercent === null ? dash : `${n.cpuPercent.toFixed(1)}%`}
                                          </td>
                                          <td className="px-3 py-1.5">
                                            {n.memMb === null
                                              ? dash
                                              : `${Math.round(n.memMb)} MiB${
                                                  n.memPercent !== null ? ` (${n.memPercent.toFixed(1)}%)` : ""
                                                }`}
                                          </td>
                                        </tr>
                                      ))}
                                    </tbody>
                                  </table>
                                </div>
                              )}
                            </div>
                          </div>
                        </td>
                      </tr>
                    )}
                  </Fragment>
                );
              })}
            </tbody>
          </table>

          {nodeGroups.length === 0 && (
            <div className="py-8 text-center text-sm">
              <p className="font-bold">No node groups</p>
              <p className="mt-1 text-muted">
                Add a managed node group to launch Kubernetes worker nodes for this cluster.
              </p>
            </div>
          )}
        </div>
      </section>

      {editTarget && (
        <EditScalingModal
          clusterName={cluster.name}
          nodeGroup={editTarget}
          maxNodeGroupSize={maxNodeGroupSize}
          onClose={() => setEditTarget(null)}
          onSaved={(msg) => {
            setEditTarget(null);
            onChanged(msg);
          }}
        />
      )}

      {deleteTarget && (
        <TypedDeleteModal
          title={`Delete node group: ${deleteTarget.name}`}
          resourceLabel="Node group name"
          resourceName={deleteTarget.name}
          warning="Deleting a node group terminates all worker node containers in this group."
          onConfirm={() => confirmDelete(deleteTarget)}
          onClose={() => setDeleteTarget(null)}
        />
      )}
    </div>
  );
}

function EditScalingModal({
  clusterName,
  nodeGroup,
  maxNodeGroupSize,
  onClose,
  onSaved,
}: {
  clusterName: string;
  nodeGroup: EksNodeGroup;
  maxNodeGroupSize: number;
  onClose: () => void;
  onSaved: (message: string) => void;
}) {
  const [minSize, setMinSize] = useState(String(nodeGroup.scaling.minSize));
  const [desiredSize, setDesiredSize] = useState(String(nodeGroup.scaling.desiredSize));
  const [maxSize, setMaxSize] = useState(String(nodeGroup.scaling.maxSize));
  const [error, setError] = useState<string | null>(null);
  const [limitError, setLimitError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function save() {
    const min = Number(minSize);
    const desired = Number(desiredSize);
    const max = Number(maxSize);
    if (!Number.isInteger(min) || !Number.isInteger(desired) || !Number.isInteger(max)) {
      setError("Scaling sizes must be whole numbers.");
      return;
    }
    if (min < 0 || max < 1 || max > maxNodeGroupSize) {
      setError(`Max size must be between 1 and ${maxNodeGroupSize}; min size must be >= 0.`);
      return;
    }
    if (min > desired || desired > max) {
      setError("Ensure Minimum <= Desired <= Maximum size.");
      return;
    }

    setBusy(true);
    setError(null);
    setLimitError(null);
    const res = await eksSend(EKS_ROUTES.nodeGroup(clusterName, nodeGroup.name), "PATCH", {
      scaling: { minSize: min, desiredSize: desired, maxSize: max },
    });
    setBusy(false);

    if (!res.ok) {
      if (isLimitError(res)) {
        setLimitError(res.error ?? "Node limit exceeded.");
      } else {
        setError(res.error ?? "Couldn't update node group scaling.");
      }
      return;
    }
    onSaved(`Updated scaling for ${nodeGroup.name} to desired ${desired} (min ${min}, max ${max}).`);
  }

  return (
    <Modal
      title={`Edit scaling: ${nodeGroup.name}`}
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
      <div className="space-y-3">
        <EksLimitBanner message={limitError} onDismiss={() => setLimitError(null)} />
        <ErrorAlert message={error} />
        <p className="text-xs text-[#414d5c]">
          Allowed range: 0 to {maxNodeGroupSize} nodes per group (subject to account and host limits).
        </p>
        <div className="grid gap-3 sm:grid-cols-3">
          <label className="block text-sm">
            <span className="font-bold">Desired size</span>
            <input
              type="number"
              min={0}
              max={maxNodeGroupSize}
              className={`${field} mt-1 ${error ? fieldError : ""}`}
              value={desiredSize}
              onChange={(e) => setDesiredSize(e.target.value)}
            />
          </label>
          <label className="block text-sm">
            <span className="font-bold">Minimum size</span>
            <input
              type="number"
              min={0}
              max={maxNodeGroupSize}
              className={`${field} mt-1`}
              value={minSize}
              onChange={(e) => setMinSize(e.target.value)}
            />
          </label>
          <label className="block text-sm">
            <span className="font-bold">Maximum size</span>
            <input
              type="number"
              min={1}
              max={maxNodeGroupSize}
              className={`${field} mt-1`}
              value={maxSize}
              onChange={(e) => setMaxSize(e.target.value)}
            />
          </label>
        </div>
      </div>
    </Modal>
  );
}
