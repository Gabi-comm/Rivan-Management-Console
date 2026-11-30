"use client";

import { useCallback, useEffect, useState } from "react";
import { RotateCw } from "lucide-react";
import {
  EKS_ROUTES,
  type EksCluster,
  type EksMetrics,
  type EksNodeGroup,
} from "@/lib/eks-types";
import { LineChart, type Series } from "@/components/charts/LineChart";
import { ErrorAlert } from "@/components/vpc/ui";
import { btn } from "@/components/vpc/styles";
import { EksStatusBadge } from "./EksUi";
import { EKS_CHART_COLORS, dash } from "./format";

const RANGES: [number, string][] = [
  [30, "30m"],
  [180, "3h"],
  [720, "12h"],
  [1440, "1d"],
];

export function ClusterObservabilityTab({
  cluster,
  nodeGroups,
}: {
  cluster: EksCluster;
  nodeGroups: EksNodeGroup[];
}) {
  const [minutes, setMinutes] = useState(180);
  const [memUnit, setMemUnit] = useState<"mb" | "pct">("mb");
  const [metrics, setMetrics] = useState<EksMetrics>({});
  const [loading, setLoading] = useState(true);
  const [reloadTick, setReloadTick] = useState(0);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(() => {
    setReloadTick((n) => n + 1);
  }, []);

  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const res = await fetch(EKS_ROUTES.metrics(cluster.name, minutes), { cache: "no-store" });
        const data = (await res.json().catch(() => ({}))) as EksMetrics & { error?: string };
        if (!active) return;
        setLoading(false);
        if (!res.ok) {
          setError(data.error ?? "Couldn't load cluster metrics.");
          return;
        }
        setError(null);
        setMetrics(data);
      } catch {
        if (active) {
          setLoading(false);
          setError("Network error while loading cluster metrics.");
        }
      }
    })();
    return () => {
      active = false;
    };
  }, [cluster.name, minutes, reloadTick]);

  useEffect(() => {
    if (cluster.simulated) return;
    const t = setInterval(() => setReloadTick((n) => n + 1), 60_000);
    return () => clearInterval(t);
  }, [cluster.simulated]);

  const nodeNames = Object.keys(metrics).sort();
  const cpuSeries: Series[] = nodeNames.map((node, i) => ({
    label: node,
    color: EKS_CHART_COLORS[i % EKS_CHART_COLORS.length],
    points: (metrics[node] ?? []).map((p) => ({ t: p.t, v: p.cpu })),
  }));
  const memSeries: Series[] = nodeNames.map((node, i) => ({
    label: node,
    color: EKS_CHART_COLORS[i % EKS_CHART_COLORS.length],
    points: (metrics[node] ?? []).map((p) => ({
      t: p.t,
      v: memUnit === "pct" ? p.memPct : p.memMb,
    })),
  }));

  const currentNodes = nodeGroups.flatMap((ng) =>
    ng.nodes.map((n) => ({ ...n, nodeGroup: ng.name })),
  );

  return (
    <div className="space-y-4">
      <section className="rounded-2xl border border-line bg-white px-5 py-4 shadow-sm">
        <div className="flex flex-wrap items-center gap-3">
          <h2 className="text-lg font-bold">Node CPU & memory metrics</h2>
          <div className="ml-auto flex flex-wrap items-center gap-2">
            <div className="flex overflow-hidden rounded-lg border border-[#8c8c94] text-sm">
              {RANGES.map(([m, label]) => (
                <button
                  key={m}
                  type="button"
                  onClick={() => setMinutes(m)}
                  className={`px-3 py-1 ${
                    minutes === m ? "bg-[#0f141a] font-bold text-white" : "hover:bg-[#f3f3f7]"
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
            <button type="button" className={`${btn} px-2.5 py-1.5`} onClick={refresh} aria-label="Refresh metrics">
              <RotateCw size={15} aria-hidden />
            </button>
          </div>
        </div>

        <div className="mt-3">
          <ErrorAlert message={error} />
        </div>

        {cluster.simulated ? (
          <p className="mt-3 text-sm text-muted">
            Simulation mode: no live node containers are running to collect Docker stats from.
          </p>
        ) : loading && nodeNames.length === 0 ? (
          <p className="mt-4 text-sm text-muted">Loading node metrics…</p>
        ) : (
          <div className="mt-4 grid gap-6 lg:grid-cols-2">
            <div>
              <h3 className="mb-2 text-sm font-bold">Node CPU utilization (%)</h3>
              <LineChart
                series={cpuSeries}
                unit="%"
                max={100}
                empty="No CPU metric samples yet. Add a node group or wait a minute for samples."
              />
            </div>
            <div>
              <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-sm font-bold">
                  Node memory used ({memUnit === "pct" ? "%" : "MiB"})
                </h3>
                <div className="flex overflow-hidden rounded-md border border-line text-xs">
                  <button
                    type="button"
                    onClick={() => setMemUnit("mb")}
                    className={`px-2 py-0.5 ${memUnit === "mb" ? "bg-[#0f141a] font-bold text-white" : "hover:bg-[#f3f3f7]"}`}
                  >
                    MiB
                  </button>
                  <button
                    type="button"
                    onClick={() => setMemUnit("pct")}
                    className={`px-2 py-0.5 ${memUnit === "pct" ? "bg-[#0f141a] font-bold text-white" : "hover:bg-[#f3f3f7]"}`}
                  >
                    %
                  </button>
                </div>
              </div>
              <LineChart
                series={memSeries}
                unit={memUnit === "pct" ? "%" : " MiB"}
                max={memUnit === "pct" ? 100 : undefined}
                empty="No memory metric samples yet. Add a node group or wait a minute for samples."
              />
            </div>
          </div>
        )}
      </section>

      <section className="rounded-2xl border border-line bg-white px-5 py-4 shadow-sm">
        <h2 className="text-lg font-bold">
          Current node utilization <span className="font-normal text-muted">({currentNodes.length})</span>
        </h2>
        <div className="mt-3 overflow-x-auto">
          <table className="w-full min-w-[640px] text-left text-sm">
            <thead>
              <tr className="border-b border-[#c6c6cd]">
                <th className="px-3 py-2 font-bold">Node</th>
                <th className="px-3 py-2 font-bold">Node group</th>
                <th className="px-3 py-2 font-bold">Status</th>
                <th className="px-3 py-2 font-bold">CPU</th>
                <th className="px-3 py-2 font-bold">Memory</th>
              </tr>
            </thead>
            <tbody>
              {currentNodes.map((n) => (
                <tr key={n.name} className="border-b border-line last:border-0 hover:bg-[#f9f9fa]">
                  <td className="whitespace-nowrap px-3 py-2 font-mono text-xs font-semibold">{n.name}</td>
                  <td className="whitespace-nowrap px-3 py-2">{n.nodeGroup}</td>
                  <td className="whitespace-nowrap px-3 py-2">
                    <EksStatusBadge status={n.ready ? "Ready" : "NotReady"} />
                  </td>
                  <td className="whitespace-nowrap px-3 py-2">
                    {n.cpuPercent === null ? (
                      dash
                    ) : (
                      <span className="inline-flex items-center gap-2">
                        <span className="h-2 w-16 overflow-hidden rounded-full bg-[#e9ebed]">
                          <span
                            className={`block h-full ${n.cpuPercent > 80 ? "bg-[#db0000]" : "bg-link"}`}
                            style={{ width: `${Math.min(100, Math.max(2, n.cpuPercent))}%` }}
                          />
                        </span>
                        {n.cpuPercent.toFixed(1)}%
                      </span>
                    )}
                  </td>
                  <td className="whitespace-nowrap px-3 py-2">
                    {n.memMb === null ? (
                      dash
                    ) : (
                      <span className="inline-flex items-center gap-2">
                        {n.memPercent !== null && (
                          <span className="h-2 w-16 overflow-hidden rounded-full bg-[#e9ebed]">
                            <span
                              className={`block h-full ${n.memPercent > 85 ? "bg-[#db0000]" : "bg-[#8456ce]"}`}
                              style={{ width: `${Math.min(100, Math.max(2, n.memPercent))}%` }}
                            />
                          </span>
                        )}
                        {Math.round(n.memMb)} MiB
                        {n.memPercent !== null ? ` (${n.memPercent.toFixed(1)}%)` : ""}
                      </span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {currentNodes.length === 0 && (
            <p className="py-6 text-center text-sm text-muted">No worker nodes are currently running.</p>
          )}
        </div>
      </section>
    </div>
  );
}
