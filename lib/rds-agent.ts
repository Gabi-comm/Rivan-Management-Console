import "server-only";
import { signToken } from "./jwt";

/**
 * Client for the rds-agent service (see rds-agent/index.js), which runs each DB instance
 * as a real database container on the VM.
 *
 * Without RDS_AGENT_URL (local development on a machine with no Docker), RDS runs in
 * simulation mode: the console keeps working, but no real database is started.
 */
const BASE = process.env.RDS_AGENT_URL?.replace(/\/$/, "") ?? "";
export const RDS_SIMULATED = !BASE;

export class AgentError extends Error {
  constructor(message: string, public status = 502) {
    super(message);
  }
}

async function call<T>(method: string, path: string, body?: unknown, timeoutMs = 15_000): Promise<T> {
  const token = await signToken({}, { subject: "rivan-console", audience: "rds-agent", expiresIn: "60s" });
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
    throw new AgentError("The RDS agent isn't reachable. Check that the rds-agent service is running.");
  }
  const data = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) throw new AgentError(data.error ?? `RDS agent error (${res.status}).`, res.status);
  return data;
}

export type AgentStatus = { state: string; hostPort?: number | null; message?: string; health?: string };
export type MetricPoint = { t: number; cpu: number; memMb: number; memPct: number };

export type AgentSpec = {
  id: string;
  engine: string;
  version: string; // major, e.g. "8.4"
  instanceClass: string;
  username: string;
  password: string;
  dbName?: string;
  public: boolean;
  params: Record<string, string>;
  restoreFrom?: string;
};

export const agent = {
  async health(): Promise<boolean> {
    if (RDS_SIMULATED) return true;
    try {
      const res = await fetch(`${BASE}/healthz`, { signal: AbortSignal.timeout(3000), cache: "no-store" });
      return res.ok;
    } catch {
      return false;
    }
  },
  create: (s: AgentSpec) => call<{ state: string }>("POST", "/instances", s),
  status: (id: string) => call<AgentStatus>("GET", `/instances/${id}`),
  start: (id: string) => call("POST", `/instances/${id}/start`),
  stop: (id: string) => call("POST", `/instances/${id}/stop`),
  reboot: (id: string) => call("POST", `/instances/${id}/reboot`),
  modify: (id: string, changes: { instanceClass?: string; public?: boolean; params?: Record<string, string> }) =>
    call("POST", `/instances/${id}/modify`, changes),
  password: (id: string, password: string) => call("POST", `/instances/${id}/password`, { password }),
  remove: (id: string) => call("DELETE", `/instances/${id}`),
  snapshot: (id: string, snap: string) =>
    call<{ sizeBytes: number }>("POST", `/instances/${id}/snapshots/${snap}`, undefined, 10 * 60_000),
  deleteSnapshot: (snap: string) => call("DELETE", `/snapshots/${snap}`),
  metrics: (id: string, minutes: number) => call<MetricPoint[]>("GET", `/instances/${id}/metrics?minutes=${minutes}`),
  latestMetrics: () => call<Record<string, MetricPoint | null>>("GET", "/metrics"),
};
