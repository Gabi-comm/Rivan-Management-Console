"use client";

import { useCallback, useEffect, useState } from "react";
import { Lock, Plus, RotateCw, Trash2 } from "lucide-react";
import {
  EKS_ROUTES,
  type EksAddon,
  type EksAddonCatalogItem,
  type EksAddonName,
  type EksAddonsResponse,
  type EksAvailability,
  type EksCluster,
} from "@/lib/eks-types";
import { ErrorAlert, Modal } from "@/components/vpc/ui";
import { btn, btnPrimary } from "@/components/vpc/styles";
import { EksStatusBadge } from "./EksUi";
import { eksSend, isTransitionalAddonStatus, when } from "./format";

export function ClusterAddonsTab({
  cluster,
  availability,
  onClusterChanged,
}: {
  cluster: EksCluster;
  availability: EksAvailability | null;
  onClusterChanged: (notice?: string) => void;
}) {
  const [addons, setAddons] = useState<EksAddon[]>(cluster.addons);
  const [catalog, setCatalog] = useState<EksAddonCatalogItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [reloadTick, setReloadTick] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [busyAddon, setBusyAddon] = useState<string | null>(null);
  const [removeTarget, setRemoveTarget] = useState<EksAddon | null>(null);

  const refresh = useCallback(() => {
    setRefreshing(true);
    setReloadTick((t) => t + 1);
  }, []);

  useEffect(() => {
    let active = true;
    (async () => {
      const res = await eksSend(EKS_ROUTES.addons(cluster.name), "GET");
      if (!active) return;
      setLoading(false);
      setRefreshing(false);
      if (!res.ok) {
        setError(res.error ?? "Couldn't load cluster add-ons.");
        return;
      }
      const data = res as unknown as EksAddonsResponse;
      setError(null);
      if (Array.isArray(data.addons)) setAddons(data.addons);
      if (Array.isArray(data.catalog)) setCatalog(data.catalog);
    })();
    return () => {
      active = false;
    };
  }, [cluster.name, cluster.addons, reloadTick]);

  const anyBusy = addons.some((a) => isTransitionalAddonStatus(a.status));
  useEffect(() => {
    if (!anyBusy) return;
    const t = setInterval(() => setReloadTick((n) => n + 1), 5000);
    return () => clearInterval(t);
  }, [anyBusy]);

  const unavailable = availability !== null && !availability.enabled;
  const clusterReady = cluster.status === "ACTIVE" && !unavailable;
  const installedSet = new Set(addons.map((a) => a.name));
  const availableToInstall = catalog.filter((c) => !installedSet.has(c.name));

  async function installAddon(name: EksAddonName) {
    setBusyAddon(name);
    setError(null);
    const res = await eksSend(EKS_ROUTES.addons(cluster.name), "POST", { name });
    setBusyAddon(null);
    if (!res.ok) {
      setError(res.error ?? `Couldn't install ${name}.`);
      return;
    }
    const data = res as unknown as EksAddonsResponse;
    if (Array.isArray(data.addons)) setAddons(data.addons);
    onClusterChanged(`Installed add-on ${name}.`);
  }

  async function confirmRemove(addon: EksAddon) {
    setBusyAddon(addon.name);
    setError(null);
    const res = await eksSend(EKS_ROUTES.addon(cluster.name, addon.name), "DELETE");
    setBusyAddon(null);
    if (!res.ok) {
      setError(res.error ?? `Couldn't remove ${addon.name}.`);
      return;
    }
    const data = res as unknown as EksAddonsResponse;
    if (Array.isArray(data.addons)) setAddons(data.addons);
    setRemoveTarget(null);
    onClusterChanged(`Removed add-on ${addon.name}.`);
  }

  return (
    <div className="space-y-4">
      <section className="rounded-2xl border border-line bg-white px-5 py-4 shadow-sm">
        <div className="flex flex-wrap items-start gap-3">
          <div>
            <h2 className="text-lg font-bold">
              Installed add-ons <span className="font-normal text-muted">({addons.length})</span>
            </h2>
            <p className="mt-0.5 text-xs text-[#414d5c]">
              The VPC CNI plugin is pre-installed and stays fixed on every cluster.
            </p>
          </div>
          <div className="ml-auto">
            <button
              type="button"
              className={`${btn} px-2.5 py-1.5`}
              onClick={refresh}
              disabled={refreshing}
              aria-label="Refresh add-ons"
            >
              <RotateCw size={15} className={refreshing ? "animate-spin" : ""} aria-hidden /> Refresh
            </button>
          </div>
        </div>

        <div className="mt-3">
          <ErrorAlert message={error} />
        </div>

        <div className="overflow-x-auto">
          <table className="w-full min-w-[660px] text-left text-sm">
            <thead>
              <tr className="border-b border-[#c6c6cd]">
                <th className="px-3 py-2 font-bold">Name</th>
                <th className="px-3 py-2 font-bold">Version</th>
                <th className="px-3 py-2 font-bold">Status</th>
                <th className="px-3 py-2 font-bold">Management</th>
                <th className="px-3 py-2 font-bold">Installed</th>
                <th className="px-3 py-2 text-right font-bold">Actions</th>
              </tr>
            </thead>
            <tbody>
              {addons.map((addon) => (
                <tr key={addon.name} className="border-b border-line last:border-0 hover:bg-[#f9f9fa]">
                  <td className="whitespace-nowrap px-3 py-2 font-mono text-xs font-bold">{addon.name}</td>
                  <td className="whitespace-nowrap px-3 py-2 font-mono text-xs">{addon.version}</td>
                  <td className="whitespace-nowrap px-3 py-2">
                    <EksStatusBadge status={addon.status} />
                  </td>
                  <td className="whitespace-nowrap px-3 py-2">
                    {addon.fixed ? (
                      <span className="inline-flex items-center gap-1 rounded-full bg-[#f3f3f7] px-2 py-0.5 text-xs font-semibold text-[#414d5c]">
                        <Lock size={11} aria-hidden /> Fixed
                      </span>
                    ) : (
                      "Managed"
                    )}
                  </td>
                  <td className="whitespace-nowrap px-3 py-2 text-xs">{when(addon.createdAt)}</td>
                  <td className="whitespace-nowrap px-3 py-2 text-right">
                    {addon.fixed ? (
                      <span className="text-xs text-muted">Required</span>
                    ) : (
                      <button
                        type="button"
                        className={btn}
                        disabled={!clusterReady || busyAddon === addon.name || addon.status === "DELETING"}
                        onClick={() => setRemoveTarget(addon)}
                      >
                        <Trash2 size={13} aria-hidden /> Remove
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {loading && addons.length === 0 && (
            <p className="py-6 text-center text-sm text-muted">Loading add-ons…</p>
          )}
        </div>
      </section>

      <section className="rounded-2xl border border-line bg-white px-5 py-4 shadow-sm">
        <h2 className="text-lg font-bold">Available catalog add-ons</h2>
        <p className="mt-0.5 text-xs text-[#414d5c]">
          Install optional cluster add-ons when the cluster control plane is ACTIVE.
        </p>

        {availableToInstall.length === 0 ? (
          <p className="mt-3 text-sm text-muted">All catalog add-ons are currently installed.</p>
        ) : (
          <div className="mt-3 grid gap-3 md:grid-cols-2">
            {availableToInstall.map((item) => (
              <div
                key={item.name}
                className="flex flex-col justify-between gap-3 rounded-xl border border-line bg-[#f9f9fa] p-4"
              >
                <div>
                  <div className="font-mono text-sm font-bold text-[#0f141a]">{item.name}</div>
                  <p className="mt-1 text-xs text-[#414d5c]">{item.description}</p>
                </div>
                <div>
                  <button
                    type="button"
                    className={btnPrimary}
                    disabled={!clusterReady || busyAddon === item.name}
                    onClick={() => installAddon(item.name)}
                  >
                    <Plus size={14} aria-hidden />{" "}
                    {busyAddon === item.name ? "Installing…" : "Install add-on"}
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

      {removeTarget && (
        <Modal
          title={`Remove add-on: ${removeTarget.name}`}
          onClose={() => setRemoveTarget(null)}
          footer={
            <>
              <button type="button" className={btn} onClick={() => setRemoveTarget(null)}>
                Cancel
              </button>
              <button
                type="button"
                className={btnPrimary}
                disabled={busyAddon === removeTarget.name}
                onClick={() => confirmRemove(removeTarget)}
              >
                {busyAddon === removeTarget.name ? "Removing…" : "Remove"}
              </button>
            </>
          }
        >
          <p className="text-sm text-[#414d5c]">
            Remove <code className="font-mono font-bold">{removeTarget.name}</code> from cluster{" "}
            <b>{cluster.name}</b>? Workloads relying on this add-on may be affected until reinstalled.
          </p>
        </Modal>
      )}
    </div>
  );
}
