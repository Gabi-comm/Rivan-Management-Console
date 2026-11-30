/** Shared S3 formatting and validation helpers (plain module: safe for server and client). */

import { locationLabel } from "@/lib/regions";
import type {
  BatchJobStatus,
  BucketAccess,
  BucketView,
  ChecksumAlgorithm,
  EncryptionConfig,
  ObjectOwnership,
  StorageClass,
  TieringTier,
} from "@/lib/s3-types";
export { dash, formatHourly, formatMonthly, when } from "@/components/ec2/format";

/** Deterministic US number formatting safe across SSR and client hydration. */
export function formatNumber(n: number): string {
  return n.toLocaleString("en-US");
}

/** Determine whether the signed-in account owns a bucket (uses backend isOwner when present). */
export function isBucketOwner(
  bucket: BucketView & { isOwner?: boolean },
  currentAccountId?: string,
): boolean {
  if (typeof bucket.isOwner === "boolean") return bucket.isOwner;
  if (currentAccountId) return bucket.ownerId === currentAccountId;
  return true;
}

/** Format an S3 API error, highlighting HTTP 403 clearly as Access denied. */
export function formatS3Error(
  status: number,
  serverError?: string | null,
  fallback = "Request failed.",
): string {
  const trimmed = serverError?.trim();
  if (status === 403) {
    if (!trimmed) return "Access denied. You do not have permission to perform this action.";
    const cleaned = trimmed.replace(/^AccessDenied:?\s*/i, "");
    if (!cleaned) return "Access denied. You do not have permission to perform this action.";
    return /^access denied\b/i.test(cleaned) ? cleaned : `Access denied: ${cleaned}`;
  }
  return trimmed || fallback;
}

/** JSON request helper for S3 APIs that preserves HTTP status and formats 403 as Access denied. */
export async function s3Send(
  url: string,
  method: string,
  body?: unknown,
): Promise<
  { ok: boolean; status: number; error?: string; errors?: Record<string, string> } & Record<string, unknown>
> {
  try {
    const res = await fetch(url, {
      method,
      headers: body !== undefined ? { "Content-Type": "application/json" } : undefined,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const data = (await res.json().catch(() => ({}))) as {
      error?: string;
      errors?: Record<string, string>;
    } & Record<string, unknown>;
    const error = res.ok ? undefined : formatS3Error(res.status, data.error);
    return { ...data, ok: res.ok, status: res.status, error };
  } catch {
    return { ok: false, status: 0, error: "Network error. Check your connection and try again." };
  }
}

/** Canonical system-defined metadata headers accepted by the S3 console and backend. */
export const SYSTEM_METADATA_KEYS = [
  "Content-Type",
  "Cache-Control",
  "Content-Disposition",
  "Content-Encoding",
  "Content-Language",
  "Expires",
  "x-amz-website-redirect-location",
] as const;

export type SystemMetadataKey = (typeof SYSTEM_METADATA_KEYS)[number];

const SYSTEM_META_LOWER_MAP = new Map<string, SystemMetadataKey>(
  SYSTEM_METADATA_KEYS.map((k) => [k.toLowerCase(), k]),
);

/** Map a system metadata header name case-insensitively to its canonical casing. */
export function canonicalSystemMetaKey(raw: string): SystemMetadataKey | null {
  return SYSTEM_META_LOWER_MAP.get(raw.trim().toLowerCase()) ?? null;
}

/** Case-insensitive lookup in a systemMetadata map. */
export function findSystemMetadataValue(
  raw: Record<string, string> | null | undefined,
  canonicalKey: SystemMetadataKey,
): string | undefined {
  if (!raw) return undefined;
  if (raw[canonicalKey] !== undefined) return raw[canonicalKey];
  const lower = canonicalKey.toLowerCase();
  for (const [k, v] of Object.entries(raw)) {
    if (k.toLowerCase() === lower) return v;
  }
  return undefined;
}

/** Normalize systemMetadata keys to canonical header casing, deduplicating case-insensitively. */
export function normalizeSystemMetadata(raw?: Record<string, string> | null): [string, string][] {
  if (!raw) return [];
  const byLower = new Map<string, [string, string]>();
  for (const [k, v] of Object.entries(raw)) {
    const canonical = canonicalSystemMetaKey(k);
    const displayKey = canonical ?? k;
    const lower = displayKey.toLowerCase();
    // Prefer exact canonical key if both canonical and lowercase exist.
    if (!byLower.has(lower) || k === displayKey) {
      byLower.set(lower, [displayKey, v]);
    }
  }
  return [...byLower.values()];
}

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

export type StorageClassInfo = {
  value: StorageClass;
  label: string;
  description: string;
  availabilityZones: string;
  minStorageDuration: string;
  minBillableSize: string;
  considerations: string;
};

export const STORAGE_CLASSES: StorageClassInfo[] = [
  {
    value: "STANDARD",
    label: "Standard",
    description: "Frequently accessed data (more than once a month) with milliseconds access.",
    availabilityZones: "≥ 3",
    minStorageDuration: "None",
    minBillableSize: "None",
    considerations: "Default general-purpose class with no retrieval fees.",
  },
  {
    value: "INTELLIGENT_TIERING",
    label: "Intelligent-Tiering",
    description: "Data with changing or unknown access patterns; automatically moves objects between tiers.",
    availabilityZones: "≥ 3",
    minStorageDuration: "None",
    minBillableSize: "None",
    considerations: "Small monthly monitoring fee per object; optional Archive / Deep Archive tiers.",
  },
  {
    value: "STANDARD_IA",
    label: "Standard-IA",
    description: "Long-lived, infrequently accessed data (once a month) with milliseconds access.",
    availabilityZones: "≥ 3",
    minStorageDuration: "30 days",
    minBillableSize: "128 KB",
    considerations: "Per-GB retrieval fees apply.",
  },
  {
    value: "ONEZONE_IA",
    label: "One Zone-IA",
    description: "Recreatable, infrequently accessed data stored in a single Availability Zone.",
    availabilityZones: "1",
    minStorageDuration: "30 days",
    minBillableSize: "128 KB",
    considerations: "Lower cost than Standard-IA; per-GB retrieval fees apply.",
  },
  {
    value: "GLACIER_IR",
    label: "Glacier Instant Retrieval",
    description: "Long-lived archive data accessed once a quarter with instant retrieval in milliseconds.",
    availabilityZones: "≥ 3",
    minStorageDuration: "90 days",
    minBillableSize: "128 KB",
    considerations: "Per-GB retrieval fees apply.",
  },
  {
    value: "GLACIER",
    label: "Glacier Flexible Retrieval (formerly Glacier)",
    description: "Long-lived archive data accessed once a year with retrieval of minutes to hours.",
    availabilityZones: "≥ 3",
    minStorageDuration: "90 days",
    minBillableSize: "40 KB",
    considerations: "Must be restored before GET/download. Expedited, Standard, and Bulk tiers.",
  },
  {
    value: "DEEP_ARCHIVE",
    label: "Glacier Deep Archive",
    description: "Long-lived archive data accessed less than once a year with retrieval of hours.",
    availabilityZones: "≥ 3",
    minStorageDuration: "180 days",
    minBillableSize: "40 KB",
    considerations: "Lowest cost storage. Must be restored before GET/download (Standard or Bulk).",
  },
];

export const CHECKSUM_ALGORITHMS: { value: ChecksumAlgorithm; label: string }[] = [
  { value: "CRC32", label: "CRC32" },
  { value: "CRC32C", label: "CRC32C" },
  { value: "CRC64NVME", label: "CRC64NVME" },
  { value: "SHA1", label: "SHA-1" },
  { value: "SHA256", label: "SHA-256" },
];

export function storageClassLabel(sc: StorageClass): string {
  return STORAGE_CLASSES.find((s) => s.value === sc)?.label ?? sc;
}

export function isArchiveStorageClass(sc: StorageClass): boolean {
  return sc === "GLACIER" || sc === "DEEP_ARCHIVE";
}

export function encryptionLabel(enc: EncryptionConfig | string | undefined | null): string {
  if (!enc) return "Server-side encryption with Amazon S3 managed keys (SSE-S3)";
  const type = typeof enc === "string" ? enc : enc.type;
  if (type === "SSE-KMS") {
    return "Server-side encryption with AWS Key Management Service keys (SSE-KMS)";
  }
  if (type === "DSSE-KMS") {
    return "Dual-layer server-side encryption with AWS Key Management Service keys (DSSE-KMS)";
  }
  return "Server-side encryption with Amazon S3 managed keys (SSE-S3)";
}

export function encryptionShortLabel(enc: EncryptionConfig | string | undefined | null): string {
  if (!enc) return "SSE-S3";
  return typeof enc === "string" ? enc : enc.type;
}

export function objectOwnershipLabel(oo: ObjectOwnership): string {
  if (oo === "BucketOwnerPreferred") return "Bucket owner preferred (ACLs enabled)";
  if (oo === "ObjectWriter") return "Object writer (ACLs enabled)";
  return "Bucket owner enforced (ACLs disabled)";
}

export function tieringTierLabel(tier: TieringTier | null): string {
  if (!tier) return "–";
  switch (tier) {
    case "FREQUENT_ACCESS":
      return "Frequent Access";
    case "INFREQUENT_ACCESS":
      return "Infrequent Access";
    case "ARCHIVE_INSTANT_ACCESS":
      return "Archive Instant Access";
    case "ARCHIVE_ACCESS":
      return "Archive Access";
    case "DEEP_ARCHIVE_ACCESS":
      return "Deep Archive Access";
  }
}

export function batchStatusTone(status: BatchJobStatus): "ok" | "warn" | "danger" | "info" | "muted" {
  switch (status) {
    case "Complete":
      return "ok";
    case "Suspended":
    case "Pausing":
    case "Paused":
      return "warn";
    case "Failed":
    case "Failing":
      return "danger";
    case "Active":
    case "Preparing":
    case "Ready":
    case "New":
      return "info";
    default:
      return "muted";
  }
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

/** Download an object under a custom local filename via Blob URL. */
export async function downloadObjectAs(url: string, filename: string): Promise<{ ok: boolean; error?: string }> {
  try {
    const res = await fetch(url, { cache: "no-store" });
    if (!res.ok) {
      const data = (await res.json().catch(() => ({}))) as { error?: string };
      return { ok: false, error: formatS3Error(res.status, data.error, `Download failed (HTTP ${res.status}).`) };
    }
    const blob = await res.blob();
    const blobUrl = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = blobUrl;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(blobUrl), 5000);
    return { ok: true };
  } catch {
    return { ok: false, error: "Network error while downloading object." };
  }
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
      label: "No adjacent periods (..), not an IPv4 address, must not start with xn-- or end with -s3alias",
      ok:
        name.length > 0 &&
        !name.includes("..") &&
        !isIp &&
        !name.startsWith("xn--") &&
        !name.endsWith("-s3alias"),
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

export function accessTone(access: BucketAccess): "danger" | "warn" | "safe" | "account" {
  if (access === "Public") return "danger";
  if (access === "Objects can be public") return "warn";
  if (access === "Only authorized users of this account") return "account";
  return "safe";
}
