/** Shared EKS formatting, URL, validation, and request helpers (plain module: safe for server and client). */

import type {
  EksAddonStatus,
  EksClusterStatus,
  EksEndpointAccess,
  EksNodegroupStatus,
  EksVersionInfo,
} from "@/lib/eks-types";
import { dash, formatHourly, formatMonthly, when } from "@/components/ec2/format";

export { dash, formatHourly, formatMonthly, when };

export const EKS_CHART_COLORS = [
  "#0972d3",
  "#2ea597",
  "#8456ce",
  "#ed7100",
  "#e7157b",
  "#7aa116",
];

export type EksResponse = {
  ok: boolean;
  status: number;
  error?: string;
  code?: string;
  errors?: Record<string, string>;
} & Record<string, unknown>;

/** Build the console URL for a cluster detail page and optional tab. */
export function clusterHref(name: string, opts?: { tab?: string }): string {
  const base = `/console/eks/clusters/${encodeURIComponent(name)}`;
  if (opts?.tab && opts.tab !== "overview") {
    return `${base}?tab=${encodeURIComponent(opts.tab)}`;
  }
  return base;
}

/** Detect an AWS ResourceLimitExceededException / quota limit error in an API response. */
export function isLimitError(res: { status?: number; code?: string; error?: string }): boolean {
  if (res.code === "ResourceLimitExceededException" || res.status === 429) return true;
  if (res.status === 403 && /limit|quota|maximum|ResourceLimitExceededException/i.test(res.error ?? "")) {
    return true;
  }
  return /ResourceLimitExceededException/i.test(res.error ?? "");
}

/** Detect an EKS runtime unavailability error in an API response. */
export function isUnavailableError(res: { status?: number; code?: string; error?: string }): boolean {
  if (res.code === "ResourceUnavailableException" || res.status === 503) return true;
  return /sysbox|eks unavailable|eks is disabled/i.test(res.error ?? "");
}

/** JSON request helper for /api/eks/** routes that never throws and preserves status/code/errors. */
export async function eksSend(url: string, method: string, body?: unknown): Promise<EksResponse> {
  try {
    const res = await fetch(url, {
      method,
      cache: "no-store",
      headers: body !== undefined ? { "Content-Type": "application/json" } : undefined,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const data = (await res.json().catch(() => ({}))) as {
      error?: string;
      message?: string;
      code?: string;
      errors?: Record<string, string>;
    } & Record<string, unknown>;
    const message = data.error ?? data.message;
    return {
      ...data,
      ok: res.ok,
      status: res.status,
      error: res.ok ? undefined : (message || `Request failed (HTTP ${res.status}).`),
      code: data.code,
      errors: data.errors,
    };
  } catch {
    return {
      ok: false,
      status: 0,
      error: "Network error. Check your connection and try again.",
    };
  }
}

/** Download a text/YAML response (such as kubeconfig) via a temporary Blob URL. */
export async function downloadBlob(
  url: string,
  filename: string,
): Promise<{ ok: boolean; status: number; error?: string }> {
  try {
    const res = await fetch(url, { cache: "no-store" });
    if (!res.ok) {
      const data = (await res.json().catch(() => ({}))) as { error?: string; message?: string };
      return {
        ok: false,
        status: res.status,
        error: data.error ?? data.message ?? `Download failed (HTTP ${res.status}).`,
      };
    }
    const contentType = res.headers.get("content-type") ?? "";
    let text: string;
    if (contentType.includes("application/json")) {
      const data = (await res.json().catch(() => ({}))) as { kubeconfig?: string; yaml?: string; content?: string };
      text = data.kubeconfig ?? data.yaml ?? data.content ?? JSON.stringify(data, null, 2);
    } else {
      text = await res.text();
    }
    const blob = new Blob([text], { type: "application/yaml" });
    const blobUrl = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = blobUrl;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(blobUrl), 5000);
    return { ok: true, status: res.status };
  } catch {
    return { ok: false, status: 0, error: "Network error while downloading file." };
  }
}

export type ValidationRule = { id: string; label: string; ok: boolean };

/** Live naming checks matching AWS EKS cluster names. */
export function clusterNameRules(name: string): ValidationRule[] {
  return [
    {
      id: "length",
      label: "Between 1 and 100 characters long",
      ok: name.length >= 1 && name.length <= 100,
    },
    {
      id: "start",
      label: "Begins with a letter or number",
      ok: name.length > 0 && /^[a-zA-Z0-9]/.test(name),
    },
    {
      id: "chars",
      label: "Contains only letters, numbers, hyphens (-), and underscores (_)",
      ok: name.length > 0 && /^[a-zA-Z0-9][a-zA-Z0-9_-]*$/.test(name),
    },
  ];
}

/** Live naming checks matching AWS EKS managed node group names. */
export function nodeGroupNameRules(name: string): ValidationRule[] {
  return [
    {
      id: "length",
      label: "Between 1 and 63 characters long",
      ok: name.length >= 1 && name.length <= 63,
    },
    {
      id: "start",
      label: "Begins with a letter or number",
      ok: name.length > 0 && /^[a-zA-Z0-9]/.test(name),
    },
    {
      id: "chars",
      label: "Contains only letters, numbers, hyphens (-), and underscores (_)",
      ok: name.length > 0 && /^[a-zA-Z0-9][a-zA-Z0-9_-]*$/.test(name),
    },
  ];
}

export function endpointAccessLabel(access: EksEndpointAccess): string {
  switch (access) {
    case "public":
      return "Public";
    case "public-and-private":
      return "Public and private";
    case "private":
    default:
      return "Private";
  }
}

export function isTransitionalClusterStatus(status: EksClusterStatus): boolean {
  return status === "CREATING" || status === "UPDATING" || status === "DELETING";
}

export function isTransitionalNodegroupStatus(status: EksNodegroupStatus): boolean {
  return status === "CREATING" || status === "UPDATING" || status === "DELETING";
}

export function isTransitionalAddonStatus(status: EksAddonStatus): boolean {
  return status === "CREATING" || status === "DELETING";
}

function parseMinor(version: string): [number, number] | null {
  const m = /^(\d+)\.(\d+)$/.exec(version.trim());
  if (!m) return null;
  return [Number(m[1]), Number(m[2])];
}

/** Return the next single-minor upgrade target above `current`, or null when already on the latest. */
export function nextUpgradeVersion(current: string, versions: EksVersionInfo[]): EksVersionInfo | null {
  const cur = parseMinor(current);
  if (!cur) return null;
  const sorted = [...versions]
    .map((v) => ({ info: v, parsed: parseMinor(v.version) }))
    .filter((x): x is { info: EksVersionInfo; parsed: [number, number] } => x.parsed !== null)
    .sort((a, b) => (a.parsed[0] - b.parsed[0]) || (a.parsed[1] - b.parsed[1]));

  const above = sorted.filter(
    (x) => x.parsed[0] > cur[0] || (x.parsed[0] === cur[0] && x.parsed[1] > cur[1]),
  );
  return above[0]?.info ?? null;
}

/**
 * Format timestamp or relative age deterministically.
 * Callers must pass `nowMs` from state/effect rather than calling `Date.now()` in render.
 */
export function formatAge(createdAt: number | string | undefined | null, nowMs: number | null): string {
  if (createdAt === undefined || createdAt === null || createdAt === "") return dash;
  const ms = typeof createdAt === "number" ? createdAt : Date.parse(createdAt);
  if (!Number.isFinite(ms)) return String(createdAt);
  if (nowMs === null) return when(ms);
  const diffSec = Math.max(0, Math.floor((nowMs - ms) / 1000));
  if (diffSec < 60) return `${diffSec}s`;
  const mins = Math.floor(diffSec / 60);
  if (mins < 60) return `${mins}m`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 48) return `${hrs}h`;
  const days = Math.floor(hrs / 24);
  return `${days}d`;
}
