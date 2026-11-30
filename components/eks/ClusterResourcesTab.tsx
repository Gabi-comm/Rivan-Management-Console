"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { Info, RotateCw, Search } from "lucide-react";
import { EKS_ROUTES, type EksCluster, type EksResources } from "@/lib/eks-types";
import { ErrorAlert } from "@/components/vpc/ui";
import { btn, field } from "@/components/vpc/styles";
import { EksStatusBadge } from "./EksUi";
import { dash, eksSend } from "./format";

type ResourceKind = "nodes" | "pods" | "deployments" | "services" | "namespaces";

export function ClusterResourcesTab({ cluster }: { cluster: EksCluster }) {
  const [data, setData] = useState<EksResources | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [reloadTick, setReloadTick] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [kind, setKind] = useState<ResourceKind>("nodes");
  const [namespace, setNamespace] = useState("");
  const [query, setQuery] = useState("");

  const refresh = useCallback(() => {
    setRefreshing(true);
    setReloadTick((t) => t + 1);
  }, []);

  useEffect(() => {
    let active = true;
    (async () => {
      const res = await eksSend(EKS_ROUTES.resources(cluster.name), "GET");
      if (!active) return;
      setLoading(false);
      setRefreshing(false);
      if (!res.ok) {
        setError(res.error ?? "Couldn't load Kubernetes resources.");
        return;
      }
      setError(null);
      setData(res as unknown as EksResources);
    })();
    return () => {
      active = false;
    };
  }, [cluster.name, cluster.status, reloadTick]);

  const q = query.trim().toLowerCase();

  const filteredNodes = useMemo(
    () =>
      (data?.nodes ?? []).filter((n) =>
        [n.name, n.status, n.roles, n.version].join(" ").toLowerCase().includes(q),
      ),
    [data?.nodes, q],
  );

  const filteredNamespaces = useMemo(
    () =>
      (data?.namespaces ?? []).filter((ns) =>
        [ns.name, ns.status].join(" ").toLowerCase().includes(q),
      ),
    [data?.namespaces, q],
  );

  const filteredPods = useMemo(
    () =>
      (data?.pods ?? []).filter(
        (p) =>
          (!namespace || p.namespace === namespace) &&
          [p.namespace, p.name, p.status, p.node].join(" ").toLowerCase().includes(q),
      ),
    [data?.pods, namespace, q],
  );

  const filteredDeployments = useMemo(
    () =>
      (data?.deployments ?? []).filter(
        (d) =>
          (!namespace || d.namespace === namespace) &&
          [d.namespace, d.name, d.ready].join(" ").toLowerCase().includes(q),
      ),
    [data?.deployments, namespace, q],
  );

  const filteredServices = useMemo(
    () =>
      (data?.services ?? []).filter(
        (s) =>
          (!namespace || s.namespace === namespace) &&
          [s.namespace, s.name, s.type, s.clusterIp, s.ports].join(" ").toLowerCase().includes(q),
      ),
    [data?.services, namespace, q],
  );

  const kinds: { id: ResourceKind; label: string; count: number }[] = [
    { id: "nodes", label: "Nodes", count: filteredNodes.length },
    { id: "pods", label: "Pods", count: filteredPods.length },
    { id: "deployments", label: "Deployments", count: filteredDeployments.length },
    { id: "services", label: "Services", count: filteredServices.length },
    { id: "namespaces", label: "Namespaces", count: filteredNamespaces.length },
  ];

  return (
    <section className="space-y-4 rounded-2xl border border-line bg-white px-5 py-4 shadow-sm">
      <div className="flex flex-wrap items-start gap-3">
        <div>
          <h2 className="text-lg font-bold">Kubernetes resources</h2>
          <p className="mt-0.5 text-xs text-[#414d5c]">
            Read-only live cluster objects queried from the Kubernetes API server.
          </p>
        </div>
        <div className="ml-auto flex flex-wrap items-center gap-2">
          <button
            type="button"
            className={`${btn} px-2.5 py-1.5`}
            onClick={refresh}
            disabled={refreshing}
            aria-label="Refresh resources"
          >
            <RotateCw size={15} className={refreshing ? "animate-spin" : ""} aria-hidden /> Refresh
          </button>
        </div>
      </div>

      <ErrorAlert message={error} />

      {data && !data.live && (
        <div
          role="status"
          className="flex items-start gap-2.5 rounded-lg border-l-4 border-[#ed7100] bg-[#fffaf5] px-4 py-3 text-sm text-[#0f141a]"
        >
          <Info size={16} className="mt-0.5 shrink-0 text-[#ed7100]" aria-hidden />
          <p className="text-xs text-[#414d5c]">
            {data.message || "Live Kubernetes resources are unavailable while the cluster is not running or in simulation mode."}
          </p>
        </div>
      )}

      {/* Resource type pills + filters */}
      <div className="flex flex-wrap items-center gap-2">
        <div className="flex flex-wrap gap-1.5" role="tablist" aria-label="Resource kinds">
          {kinds.map((k) => (
            <button
              key={k.id}
              type="button"
              role="tab"
              aria-selected={kind === k.id}
              onClick={() => setKind(k.id)}
              className={`rounded-lg border px-3 py-1.5 text-xs font-bold transition ${
                kind === k.id
                  ? "border-link bg-[#f0f7ff] text-link"
                  : "border-line bg-white text-[#414d5c] hover:bg-[#f9f9fa]"
              }`}
            >
              {k.label} <span className="font-normal text-muted">({k.count})</span>
            </button>
          ))}
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <label className="relative min-w-[200px] flex-1">
          <Search size={15} className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-muted" />
          <input
            className={`${field} pl-8`}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={`Filter ${kind}`}
            aria-label={`Filter ${kind}`}
          />
        </label>
        <select
          aria-label="Filter by namespace"
          className={`${field} w-full sm:w-56`}
          value={namespace}
          onChange={(e) => setNamespace(e.target.value)}
          disabled={kind === "nodes" || kind === "namespaces"}
        >
          <option value="">All namespaces ({data?.namespaces.length ?? 0})</option>
          {(data?.namespaces ?? []).map((ns) => (
            <option key={ns.name} value={ns.name}>
              {ns.name}
            </option>
          ))}
        </select>
      </div>

      {loading && !data ? (
        <p className="py-8 text-center text-sm text-muted">Loading cluster resources…</p>
      ) : (
        <div className="overflow-x-auto">
          {kind === "nodes" && (
            <table className="w-full min-w-[680px] text-left text-sm">
              <thead>
                <tr className="border-b border-[#c6c6cd]">
                  <th className="px-3 py-2 font-bold">Name</th>
                  <th className="px-3 py-2 font-bold">Status</th>
                  <th className="px-3 py-2 font-bold">Roles</th>
                  <th className="px-3 py-2 font-bold">Version</th>
                  <th className="px-3 py-2 font-bold">CPU</th>
                  <th className="px-3 py-2 font-bold">Memory</th>
                  <th className="px-3 py-2 font-bold">Age</th>
                </tr>
              </thead>
              <tbody>
                {filteredNodes.map((n) => (
                  <tr key={n.name} className="border-b border-line last:border-0 hover:bg-[#f9f9fa]">
                    <td className="whitespace-nowrap px-3 py-2 font-mono text-xs font-semibold">{n.name}</td>
                    <td className="whitespace-nowrap px-3 py-2">
                      <EksStatusBadge status={n.status} />
                    </td>
                    <td className="whitespace-nowrap px-3 py-2">{n.roles || dash}</td>
                    <td className="whitespace-nowrap px-3 py-2 font-mono text-xs">{n.version || dash}</td>
                    <td className="whitespace-nowrap px-3 py-2">{n.cpu || dash}</td>
                    <td className="whitespace-nowrap px-3 py-2">{n.memory || dash}</td>
                    <td className="whitespace-nowrap px-3 py-2">{n.age || dash}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}

          {kind === "pods" && (
            <table className="w-full min-w-[760px] text-left text-sm">
              <thead>
                <tr className="border-b border-[#c6c6cd]">
                  <th className="px-3 py-2 font-bold">Namespace</th>
                  <th className="px-3 py-2 font-bold">Name</th>
                  <th className="px-3 py-2 font-bold">Ready</th>
                  <th className="px-3 py-2 font-bold">Status</th>
                  <th className="px-3 py-2 font-bold">Restarts</th>
                  <th className="px-3 py-2 font-bold">Node</th>
                  <th className="px-3 py-2 font-bold">Age</th>
                </tr>
              </thead>
              <tbody>
                {filteredPods.map((p) => (
                  <tr key={`${p.namespace}/${p.name}`} className="border-b border-line last:border-0 hover:bg-[#f9f9fa]">
                    <td className="whitespace-nowrap px-3 py-2 font-mono text-xs">{p.namespace}</td>
                    <td className="whitespace-nowrap px-3 py-2 font-mono text-xs font-semibold">{p.name}</td>
                    <td className="whitespace-nowrap px-3 py-2">{p.ready}</td>
                    <td className="whitespace-nowrap px-3 py-2">
                      <EksStatusBadge status={p.status} />
                    </td>
                    <td className="whitespace-nowrap px-3 py-2">{p.restarts}</td>
                    <td className="whitespace-nowrap px-3 py-2 font-mono text-xs">{p.node || dash}</td>
                    <td className="whitespace-nowrap px-3 py-2">{p.age || dash}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}

          {kind === "deployments" && (
            <table className="w-full min-w-[660px] text-left text-sm">
              <thead>
                <tr className="border-b border-[#c6c6cd]">
                  <th className="px-3 py-2 font-bold">Namespace</th>
                  <th className="px-3 py-2 font-bold">Name</th>
                  <th className="px-3 py-2 font-bold">Ready</th>
                  <th className="px-3 py-2 font-bold">Up-to-date</th>
                  <th className="px-3 py-2 font-bold">Available</th>
                  <th className="px-3 py-2 font-bold">Age</th>
                </tr>
              </thead>
              <tbody>
                {filteredDeployments.map((d) => (
                  <tr key={`${d.namespace}/${d.name}`} className="border-b border-line last:border-0 hover:bg-[#f9f9fa]">
                    <td className="whitespace-nowrap px-3 py-2 font-mono text-xs">{d.namespace}</td>
                    <td className="whitespace-nowrap px-3 py-2 font-mono text-xs font-semibold">{d.name}</td>
                    <td className="whitespace-nowrap px-3 py-2">{d.ready}</td>
                    <td className="whitespace-nowrap px-3 py-2">{d.upToDate}</td>
                    <td className="whitespace-nowrap px-3 py-2">{d.available}</td>
                    <td className="whitespace-nowrap px-3 py-2">{d.age || dash}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}

          {kind === "services" && (
            <table className="w-full min-w-[680px] text-left text-sm">
              <thead>
                <tr className="border-b border-[#c6c6cd]">
                  <th className="px-3 py-2 font-bold">Namespace</th>
                  <th className="px-3 py-2 font-bold">Name</th>
                  <th className="px-3 py-2 font-bold">Type</th>
                  <th className="px-3 py-2 font-bold">Cluster IP</th>
                  <th className="px-3 py-2 font-bold">Ports</th>
                  <th className="px-3 py-2 font-bold">Age</th>
                </tr>
              </thead>
              <tbody>
                {filteredServices.map((s) => (
                  <tr key={`${s.namespace}/${s.name}`} className="border-b border-line last:border-0 hover:bg-[#f9f9fa]">
                    <td className="whitespace-nowrap px-3 py-2 font-mono text-xs">{s.namespace}</td>
                    <td className="whitespace-nowrap px-3 py-2 font-mono text-xs font-semibold">{s.name}</td>
                    <td className="whitespace-nowrap px-3 py-2">{s.type}</td>
                    <td className="whitespace-nowrap px-3 py-2 font-mono text-xs">{s.clusterIp || dash}</td>
                    <td className="whitespace-nowrap px-3 py-2 font-mono text-xs">{s.ports || dash}</td>
                    <td className="whitespace-nowrap px-3 py-2">{s.age || dash}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}

          {kind === "namespaces" && (
            <table className="w-full min-w-[460px] text-left text-sm">
              <thead>
                <tr className="border-b border-[#c6c6cd]">
                  <th className="px-3 py-2 font-bold">Name</th>
                  <th className="px-3 py-2 font-bold">Status</th>
                  <th className="px-3 py-2 font-bold">Age</th>
                </tr>
              </thead>
              <tbody>
                {filteredNamespaces.map((ns) => (
                  <tr key={ns.name} className="border-b border-line last:border-0 hover:bg-[#f9f9fa]">
                    <td className="whitespace-nowrap px-3 py-2 font-mono text-xs font-semibold">{ns.name}</td>
                    <td className="whitespace-nowrap px-3 py-2">
                      <EksStatusBadge status={ns.status} />
                    </td>
                    <td className="whitespace-nowrap px-3 py-2">{ns.age || dash}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}

          {((kind === "nodes" && filteredNodes.length === 0) ||
            (kind === "pods" && filteredPods.length === 0) ||
            (kind === "deployments" && filteredDeployments.length === 0) ||
            (kind === "services" && filteredServices.length === 0) ||
            (kind === "namespaces" && filteredNamespaces.length === 0)) && (
            <p className="py-6 text-center text-sm text-muted">No {kind} to display.</p>
          )}
        </div>
      )}
    </section>
  );
}
