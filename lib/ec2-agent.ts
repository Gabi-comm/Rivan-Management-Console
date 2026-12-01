import "server-only";
import { signToken } from "./jwt";

/**
 * Client for the ec2-agent service (see ec2-agent/index.js), which runs each Linux instance
 * as a container with sshd and serves the instance metadata service.
 *
 * Without EC2_AGENT_URL (local development with no Docker), instances stay simulated: the
 * console works the same, but nothing boots and SSH doesn't connect.
 */
const BASE = process.env.EC2_AGENT_URL?.replace(/\/$/, "") ?? "";
export const EC2_SIMULATED = !BASE;

export class Ec2AgentError extends Error {
  constructor(message: string, public status = 502) {
    super(message);
  }
}

async function call<T>(method: string, path: string, body?: unknown, timeoutMs = 15_000): Promise<T> {
  const token = await signToken({}, { subject: "rivan-console", audience: "ec2-agent", expiresIn: "60s" });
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
    throw new Ec2AgentError("The EC2 agent isn't reachable. Check that the ec2-agent service is running.");
  }
  const data = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) throw new Ec2AgentError(data.error ?? `EC2 agent error (${res.status}).`, res.status);
  return data;
}

/** What the agent needs to run one instance. Built by lib/ec2-runtime.ts. */
export type Ec2AgentSpec = {
  id: string;
  accountId: string;
  image: "rivan-linux" | "ubuntu-24.04" | "ubuntu-22.04" | "debian-12" | "rhel-9";
  user: string;
  publicKey: string | null;
  /** base64 */
  userData: string;
  cpus: number;
  memMb: number;
  hostname: string;
  privateDns: string;
  /** Inbound TCP ports allowed by the instance's security groups. */
  ports: number[];
  /** Has a public IPv4 address: its ports are published on the VM. */
  public: boolean;
  desiredState: "running" | "stopped";
  /** Kept root volume to boot from (no AMI image). */
  fromVolume?: string;
  metadata: Record<string, string | null>;
};

export type Ec2AgentStatus = {
  state: "creating" | "modifying" | "running" | "stopped" | "failed" | "deleted";
  ports: { port: number; hostPort: number }[];
  message?: string;
  startedAt?: string;
};

export const ec2Agent = {
  async health(): Promise<{ ok: boolean; images?: Record<string, boolean> }> {
    if (EC2_SIMULATED) return { ok: true };
    try {
      const res = await fetch(`${BASE}/healthz`, { signal: AbortSignal.timeout(3000), cache: "no-store" });
      return res.ok ? ((await res.json()) as { ok: boolean; images: Record<string, boolean> }) : { ok: false };
    } catch {
      return { ok: false };
    }
  },
  create: (s: Ec2AgentSpec) => call<{ state: string }>("POST", "/instances", s),
  update: (s: Ec2AgentSpec) => call<Ec2AgentStatus>("PUT", `/instances/${s.id}`, s),
  status: (id: string) => call<Ec2AgentStatus>("GET", `/instances/${id}`),
  start: (id: string) => call("POST", `/instances/${id}/start`),
  stop: (id: string) => call("POST", `/instances/${id}/stop`),
  reboot: (id: string) => call("POST", `/instances/${id}/reboot`),
  remove: (id: string, keepVolume?: string) => call("DELETE", `/instances/${id}${keepVolume ? `?keepVolume=${keepVolume}` : ""}`),
  deleteVolume: (volumeId: string) => call("DELETE", `/volumes/${volumeId}`),
};
