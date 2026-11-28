/** Shared S3 formatting and validation helpers (plain module: safe for server and client). */

import { locationLabel } from "@/lib/regions";
import type { BucketAccess, StorageClass } from "@/lib/s3-types";
export { dash, formatHourly, formatMonthly, when } from "@/components/ec2/format";

/** Format byte counts as B, KB, MB, or GB. */
export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  const kb = bytes / 1024;
  if (kb < 1023.5) return `${kb < 10 ? kb.toFixed(1) : Math.round(kb)} KB`;
  const mb = kb / 1024;
  if (mb < 1023.5) return `${mb < 10 ? mb.toFixed(1) : Math.round(mb)} MB`;
  const gb = mb / 1024;
  return `${gb < 10 ? gb.toFixed(2) : gb.toFixed(1)} GB`;
}

export const STORAGE_CLASSES: { value: StorageClass; label: string; description: string }[] = [
  {
    value: "STANDARD",
    label: "Standard",
    description: "Frequently accessed data with low latency and high throughput.",
  },
  {
    value: "STANDARD_IA",
    label: "Standard-IA",
    description: "Long-lived, infrequently accessed data with rapid access when needed.",
  },
  {
    value: "GLACIER_IR",
    label: "Glacier Instant Retrieval",
    description: "Long-lived archive data that is rarely accessed and requires millisecond retrieval.",
  },
];

export function storageClassLabel(sc: StorageClass): string {
  return STORAGE_CLASSES.find((s) => s.value === sc)?.label ?? sc;
}

export function regionLabel(code: string): string {
  return `${locationLabel(code)} ${code}`;
}

/** Derive a short display type (file extension or content-type subtype) for an object. */
export function objectTypeLabel(key: string, contentType?: string): string {
  if (key.endsWith("/")) return "Folder";
  const base = key.split("/").pop() ?? "";
  const dot = base.lastIndexOf(".");
  if (dot > 0 && dot < base.length - 1) {
    return base.slice(dot + 1).toLowerCase();
  }
  if (contentType) {
    const clean = contentType.split(";")[0]?.trim() ?? "";
    const slash = clean.indexOf("/");
    if (slash > 0) return clean.slice(slash + 1);
    return clean;
  }
  return "–";
}

/** Build the URL for downloading or opening an object via the console API. */
export function objectDownloadUrl(
  bucket: string,
  key: string,
  opts?: { versionId?: string | null; inline?: boolean },
): string {
  const qs = new URLSearchParams({ key });
  if (opts?.versionId !== undefined) {
    qs.set("versionId", opts.versionId === null ? "null" : opts.versionId);
  }
  if (opts?.inline) qs.set("inline", "1");
  return `/api/s3/buckets/${encodeURIComponent(bucket)}/object?${qs.toString()}`;
}

/** Build the console URL for an object overview page. */
export function objectPageHref(bucket: string, key: string, versionId?: string | null): string {
  const qs = new URLSearchParams({ key });
  if (versionId !== undefined) {
    qs.set("versionId", versionId === null ? "null" : versionId);
  }
  return `/console/s3/buckets/${encodeURIComponent(bucket)}/object?${qs.toString()}`;
}

/** Build the console URL for a bucket (optionally with tab and prefix). */
export function bucketHref(bucket: string, opts?: { tab?: string; prefix?: string }): string {
  const qs = new URLSearchParams();
  if (opts?.tab && opts.tab !== "objects") qs.set("tab", opts.tab);
  if (opts?.prefix) qs.set("prefix", opts.prefix);
  const query = qs.toString();
  return `/console/s3/buckets/${encodeURIComponent(bucket)}${query ? `?${query}` : ""}`;
}

/** Live client-side bucket name rule checks (matches S3 naming rules). */
export function bucketNameRules(name: string): { id: string; label: string; ok: boolean }[] {
  const isIp = /^\d{1,3}(\.\d{1,3}){3}$/.test(name);
  return [
    {
      id: "length",
      label: "Between 3 and 63 characters long",
      ok: name.length >= 3 && name.length <= 63,
    },
    {
      id: "chars",
      label: "Only lowercase letters, numbers, dots (.), and hyphens (-)",
      ok: name.length > 0 && /^[a-z0-9.-]+$/.test(name),
    },
    {
      id: "edges",
      label: "Begin and end with a lowercase letter or number",
      ok: name.length > 0 && /^[a-z0-9]/.test(name) && /[a-z0-9]$/.test(name),
    },
    {
      id: "format",
      label: "No adjacent periods (..) and not formatted as an IPv4 address",
      ok: name.length > 0 && !name.includes("..") && !isIp,
    },
  ];
}

/** Scale byte metric series to a readable unit (B, KB, MB, GB) for LineChart. */
export function scaleByteSeries(
  items: { label: string; color: string; points: { t: number; bytes: number }[] }[],
): { unit: string; series: { label: string; color: string; points: { t: number; v: number }[] }[] } {
  const maxBytes = Math.max(0, ...items.flatMap((i) => i.points.map((p) => p.bytes)));
  let divisor = 1;
  let unit = " B";
  if (maxBytes >= 1024 ** 3) {
    divisor = 1024 ** 3;
    unit = " GB";
  } else if (maxBytes >= 1024 ** 2) {
    divisor = 1024 ** 2;
    unit = " MB";
  } else if (maxBytes >= 1024) {
    divisor = 1024;
    unit = " KB";
  }
  return {
    unit,
    series: items.map((item) => ({
      label: item.label,
      color: item.color,
      points: item.points.map((p) => ({ t: p.t, v: p.bytes / divisor })),
    })),
  };
}

export const CHART_COLORS = [
  "#0972d3",
  "#2ea597",
  "#8456ce",
  "#ed7100",
  "#e7157b",
  "#7aa116",
];

export function accessTone(access: BucketAccess): "danger" | "warn" | "safe" {
  if (access === "Public") return "danger";
  if (access === "Objects can be public") return "warn";
  return "safe";
}
