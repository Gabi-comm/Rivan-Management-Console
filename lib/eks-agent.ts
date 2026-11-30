import "server-only";
import { signToken } from "./jwt";
import type { EksMetrics, EksResources } from "./eks-types";

/**
 * Client for the eks-agent service (see eks-agent/index.js), which runs each cluster as a
 * k3s server container and each node as a k3s agent container.
 *
 * Without EKS_AGENT_URL (local development with no Docker), EKS runs in simulation mode: the
 * console keeps working with real rows and meters, but no containers are started.
 */
const BASE = process.env.EKS_AGENT_URL?.replace(/\/$/, "") ?? "";
export const EKS_SIMULATED = !BASE;

export class EksAgentError extends Error {
  constructor(message: string, public status = 502) {
    super(message);
  }
}

async function request(method: string, path: string, body?: unknown, timeoutMs = 20_000): Promise<Response> {
  const token = await signToken({}, { subject: "rivan-console", audience: "eks-agent", expiresIn: "60s" });
  let res: Response;
  try {
    res = await fetch(`${BASE}${path}`, {
      method,
      headers: { Authorization: `Bearer ${token}`, ...(body ? { "Content-Type": "application/json" } : {}) },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(timeoutMs),
      cache: "no-store",
    });
  } catch {
    throw new EksAgentError("The EKS agent isn't reachable. Check that the eks-agent service is running.");
  }
  if (!res.ok) {
    const data = (await res.json().catch(() => ({}))) as { error?: string };
    throw new EksAgentError(data.error ?? `EKS agent error (${res.status}).`, res.status);
  }
  return res;
}
async function call<T>(method: string, path: string, body?: unknown, timeoutMs?: number): Promise<T> {
  return (await (await request(method, path, body, timeoutMs)).json()) as T;
}

export type AgentInfo = { sysbox: boolean; allowPrivileged: boolean; runtime: "sysbox" | "privileged" | "none"; publicHost: string | null };
export type AgentClusterStatus = {
  state: "creating" | "updating" | "active" | "failed" | "deleted";
  hostPort?: number | null;
  message?: string;
  /** Base64 PEM of the cluster CA, when active. */
  ca?: string | null;
};
export type AgentNodeGroupStatus = {
  state: "scaling" | "active" | "degraded" | "failed";
  desired?: number;
  message?: string;
  nodes: { name: string; ready: boolean }[];
};
export type AgentCreateSpec = {
  id: string;
  version: string;
  public: boolean;
  sans: string[];
  addons: { coredns: boolean; "metrics-server": boolean };
};
export type AgentNodeGroupSpec = { count: number; memMb: number; cpus: number; version?: string };

export const eksAgent = {
  async health(): Promise<boolean> {
    if (EKS_SIMULATED) return true;
    try {
      const res = await fetch(`${BASE}/healthz`, { signal: AbortSignal.timeout(3000), cache: "no-store" });
      return res.ok;
    } catch {
      return false;
    }
  },
  info: () => call<AgentInfo>("GET", "/info", undefined, 5000),
  createCluster: (s: AgentCreateSpec) => call<{ state: string }>("POST", "/clusters", s),
  clusterStatus: (id: string) => call<AgentClusterStatus>("GET", `/clusters/${id}`),
  deleteCluster: (id: string) => call("DELETE", `/clusters/${id}`, undefined, 120_000),
  modifyCluster: (id: string, changes: { version?: string; public?: boolean }) => call("POST", `/clusters/${id}/modify`, changes),
  kubeconfig: async (id: string, server: string, name: string) =>
    (await request("GET", `/clusters/${id}/kubeconfig?server=${encodeURIComponent(server)}&name=${encodeURIComponent(name)}`)).text(),
  setNodeGroup: (id: string, ng: string, spec: AgentNodeGroupSpec) => call("PUT", `/clusters/${id}/nodegroups/${ng}`, spec),
  nodeGroupStatus: (id: string, ng: string) => call<AgentNodeGroupStatus>("GET", `/clusters/${id}/nodegroups/${ng}`),
  deleteNodeGroup: (id: string, ng: string) => call("DELETE", `/clusters/${id}/nodegroups/${ng}`, undefined, 120_000),
  setAddon: (id: string, name: string, enabled: boolean) => call("POST", `/clusters/${id}/addons/${name}`, { enabled }),
  resources: (id: string) => call<EksResources>("GET", `/clusters/${id}/resources`, undefined, 30_000),
  metrics: (id: string, minutes: number) => call<EksMetrics>("GET", `/clusters/${id}/metrics?minutes=${minutes}`),
};
