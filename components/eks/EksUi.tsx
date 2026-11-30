"use client";

import { useState, type ReactNode } from "react";
import { AlertTriangle, CheckCircle2, Info, ShieldAlert, X, XCircle } from "lucide-react";
import type { EksAvailability, EksLimits } from "@/lib/eks-types";
import type { Tag } from "@/lib/vpc-plan";
import { CopyButton, ErrorAlert, KeyValue, Modal } from "@/components/vpc/ui";
import { btn, btnPrimary, field, fieldError } from "@/components/vpc/styles";

const TRANSITIONAL_STATUSES = new Set([
  "CREATING",
  "UPDATING",
  "DELETING",
  "PENDING",
  "CONTAINERCREATING",
  "TERMINATING",
  "PROVISIONING",
  "INPROGRESS",
  "IN_PROGRESS",
]);

const OK_STATUSES = new Set([
  "ACTIVE",
  "READY",
  "RUNNING",
  "SUCCEEDED",
  "SUCCESSFUL",
  "AVAILABLE",
  "INSTALLED",
]);

const WARN_STATUSES = new Set(["DEGRADED", "WARNING", "UNKNOWN"]);

const ERROR_STATUSES = new Set([
  "FAILED",
  "CREATE_FAILED",
  "DELETE_FAILED",
  "NOTREADY",
  "CRASHLOOPBACKOFF",
  "ERROR",
  "IMAGEPULLBACKOFF",
  "ERRIMAGEPULL",
]);

/** Status indicator for EKS clusters, node groups, add-ons, updates, and Kubernetes objects. */
export function EksStatusBadge({ status }: { status?: string | null }) {
  const raw = (status ?? "UNKNOWN").trim();
  const normalized = raw.toUpperCase().replace(/[\s-]+/g, "_");
  const compact = normalized.replace(/_/g, "");

  if (OK_STATUSES.has(normalized) || OK_STATUSES.has(compact)) {
    return (
      <span className="inline-flex items-center gap-1.5 text-sm font-medium text-[#00802f]">
        <CheckCircle2 size={14} className="shrink-0" aria-hidden />
        <span>{raw}</span>
      </span>
    );
  }

  if (TRANSITIONAL_STATUSES.has(normalized) || TRANSITIONAL_STATUSES.has(compact)) {
    return (
      <span className="inline-flex items-center gap-1.5 text-sm font-medium text-link">
        <span
          className="h-3 w-3 shrink-0 animate-spin rounded-full border-2 border-link border-t-transparent"
          aria-hidden
        />
        <span>{raw}</span>
      </span>
    );
  }

  if (WARN_STATUSES.has(normalized)) {
    return (
      <span className="inline-flex items-center gap-1.5 text-sm font-medium text-[#8a5a00]">
        <AlertTriangle size={14} className="shrink-0" aria-hidden />
        <span>{raw}</span>
      </span>
    );
  }

  if (ERROR_STATUSES.has(normalized) || ERROR_STATUSES.has(compact)) {
    return (
      <span className="inline-flex items-center gap-1.5 text-sm font-semibold text-[#db0000]">
        <XCircle size={14} className="shrink-0" aria-hidden />
        <span>{raw}</span>
      </span>
    );
  }

  return (
    <span className="inline-flex items-center gap-1.5 text-sm text-muted">
      <span>{raw}</span>
    </span>
  );
}

/** Banner displayed when EKS is unavailable (missing Sysbox / disabled / unreachable) or simulated. */
export function EksUnavailableBanner({ availability }: { availability?: EksAvailability | null }) {
  if (!availability) return null;

  if (!availability.enabled) {
    const title =
      availability.reason === "no-sysbox"
        ? "EKS unavailable: install Sysbox"
        : availability.reason === "disabled"
          ? "EKS unavailable: disabled"
          : "EKS unavailable: agent unreachable";

    return (
      <div
        role="alert"
        className="flex items-start gap-3 rounded-xl border border-[#f5b5b5] border-l-4 border-l-[#b80000] bg-[#fffaf5] px-4 py-3 text-sm text-[#0f141a]"
      >
        <ShieldAlert size={18} className="mt-0.5 shrink-0 text-[#b80000]" aria-hidden />
        <div className="min-w-0">
          <p className="font-bold text-[#b80000]">{title}</p>
          <p className="mt-0.5 break-words text-xs leading-relaxed text-[#414d5c]">
            {availability.message}
          </p>
          {availability.reason === "no-sysbox" && (
            <p className="mt-1 text-xs text-[#664900]">
              Install the Sysbox runtime (<code className="font-mono">--runtime=sysbox-runc</code>) on the Docker host,
              or set <code className="font-mono">EKS_ALLOW_PRIVILEGED=1</code> in a trusted single-user lab.
            </p>
          )}
        </div>
      </div>
    );
  }

  if (availability.simulated) {
    return (
      <div
        role="status"
        className="flex items-start gap-3 rounded-lg border-l-4 border-[#ed7100] bg-[#fffaf5] px-4 py-3 text-sm text-[#0f141a]"
      >
        <Info size={17} className="mt-0.5 shrink-0 text-[#ed7100]" aria-hidden />
        <div className="min-w-0">
          <p className="font-bold">Simulation mode</p>
          <p className="mt-0.5 break-words text-xs text-[#414d5c]">
            {availability.message ||
              "EKS_AGENT_URL is not configured on this server, so clusters and node groups are recorded without running containers."}
          </p>
        </div>
      </div>
    );
  }

  return null;
}

/** Banner displayed when an account or host limit (ResourceLimitExceededException) blocks an action. */
export function EksLimitBanner({
  message,
  onDismiss,
}: {
  message?: string | null;
  onDismiss?: () => void;
}) {
  if (!message) return null;
  return (
    <div
      role="alert"
      className="flex items-start gap-3 rounded-xl border border-[#f5b5b5] border-l-4 border-l-[#db0000] bg-[#fff7f7] px-4 py-3 text-sm text-[#0f141a]"
    >
      <AlertTriangle size={18} className="mt-0.5 shrink-0 text-[#db0000]" aria-hidden />
      <div className="min-w-0 flex-1">
        <p className="font-bold text-[#db0000]">ResourceLimitExceededException</p>
        <p className="mt-0.5 break-words text-xs text-[#414d5c]">{message}</p>
      </div>
      {onDismiss && (
        <button
          type="button"
          onClick={onDismiss}
          aria-label="Dismiss limit alert"
          className="rounded p-1 text-black/50 hover:bg-black/5"
        >
          <X size={15} />
        </button>
      )}
    </div>
  );
}

/** Compact responsive strip summarizing account and host-wide EKS cluster/node quotas. */
export function EksLimitsBar({ limits }: { limits?: EksLimits | null }) {
  if (!limits) return null;
  const items = [
    {
      label: "Account clusters",
      used: limits.usage.clusters,
      max: limits.clustersPerAccount,
    },
    {
      label: "Account nodes",
      used: limits.usage.nodes,
      max: limits.nodesPerAccount,
    },
    {
      label: "Host total nodes",
      used: limits.usage.nodesTotal,
      max: limits.nodesTotal,
    },
  ];
  return (
    <div className="flex flex-wrap items-center gap-x-5 gap-y-2 rounded-xl border border-line bg-white px-4 py-2.5 text-xs shadow-sm">
      <span className="font-bold uppercase tracking-wide text-muted">Service quotas</span>
      {items.map((item) => {
        const atLimit = item.used >= item.max;
        return (
          <span key={item.label} className="inline-flex items-center gap-1.5">
            <span className="text-[#414d5c]">{item.label}:</span>
            <span className={`font-bold ${atLimit ? "text-[#b80000]" : "text-[#0f141a]"}`}>
              {item.used} / {item.max}
            </span>
          </span>
        );
      })}
    </div>
  );
}

/** Standard white rounded card section matching RDS and S3 console forms/detail views. */
export function EksSection({
  title,
  hint,
  actions,
  children,
}: {
  title: ReactNode;
  hint?: string;
  actions?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="rounded-2xl border border-line bg-white px-5 py-4 shadow-sm">
      <div className="flex flex-wrap items-start gap-3">
        <div className="min-w-0 flex-1">
          <h2 className="text-lg font-bold">{title}</h2>
          {hint && <p className="mt-0.5 text-sm text-[#414d5c]">{hint}</p>}
        </div>
        {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
      </div>
      <div className="mt-3">{children}</div>
    </section>
  );
}

/** Phone-friendly key/value tag editor matching the S3/VPC console pattern. */
export function EksTagEditor({
  tags,
  onChange,
  errors = {},
  max = 50,
  disabled = false,
}: {
  tags: Tag[];
  onChange: (next: Tag[]) => void;
  errors?: Record<string, string>;
  max?: number;
  disabled?: boolean;
}) {
  return (
    <div>
      {errors.tags && <p className="mb-2 text-sm text-[#db0000]">{errors.tags}</p>}
      <div className="space-y-2">
        {tags.map((t, i) => (
          <div key={i}>
            <div className="flex flex-wrap items-center gap-2">
              <input
                aria-label={`Tag ${i + 1} key`}
                disabled={disabled}
                className={`${field} min-w-[140px] flex-1 ${errors[`tag${i}`] ? fieldError : ""}`}
                placeholder="Key"
                value={t.key}
                onChange={(e) =>
                  onChange(tags.map((x, j) => (j === i ? { ...x, key: e.target.value } : x)))
                }
              />
              <input
                aria-label={`Tag ${i + 1} value`}
                disabled={disabled}
                className={`${field} min-w-[140px] flex-1`}
                placeholder="Value - optional"
                value={t.value}
                onChange={(e) =>
                  onChange(tags.map((x, j) => (j === i ? { ...x, value: e.target.value } : x)))
                }
              />
              <button
                type="button"
                className={btn}
                disabled={disabled}
                onClick={() => onChange(tags.filter((_, j) => j !== i))}
              >
                Remove
              </button>
            </div>
            {errors[`tag${i}`] && <p className="mt-1 text-xs text-[#db0000]">{errors[`tag${i}`]}</p>}
          </div>
        ))}
      </div>
      <button
        type="button"
        className={`${btn} mt-3`}
        disabled={disabled || tags.length >= max}
        onClick={() => onChange([...tags, { key: "", value: "" }])}
      >
        Add tag
      </button>
      <p className="mt-1 text-xs text-muted">You can add {Math.max(0, max - tags.length)} more tags.</p>
    </div>
  );
}

/** Dark terminal command block with copy button and optional badge (e.g. "Coming in F5.2"). */
export function CopyableCommand({
  label,
  command,
  badge,
}: {
  label?: string;
  command: string;
  badge?: string;
}) {
  return (
    <div>
      {(label || badge) && (
        <div className="mb-1 flex flex-wrap items-center gap-2">
          {label && <span className="text-xs font-semibold text-[#414d5c]">{label}</span>}
          {badge && (
            <span className="rounded-full border border-[#c6c6cd] bg-[#f3f3f7] px-2 py-0.5 text-[11px] font-semibold text-[#414d5c]">
              {badge}
            </span>
          )}
        </div>
      )}
      <div className="flex items-start gap-2 rounded-lg bg-[#0f141a] px-3 py-2 font-mono text-xs text-white">
        <code className="min-w-0 flex-1 break-all">{command}</code>
        <span className="shrink-0 text-white">
          <CopyButton value={command} />
        </span>
      </div>
    </div>
  );
}

/** Confirmation dialog requiring the user to type the exact resource name before deletion. */
export function TypedDeleteModal({
  title,
  resourceLabel,
  resourceName,
  warning,
  blockedReason,
  onConfirm,
  onClose,
}: {
  title: string;
  resourceLabel: string;
  resourceName: string;
  warning?: string;
  blockedReason?: string | null;
  onConfirm: () => Promise<{ ok: boolean; error?: string }>;
  onClose: () => void;
}) {
  const [confirm, setConfirm] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit() {
    setBusy(true);
    setError(null);
    const res = await onConfirm();
    setBusy(false);
    if (!res.ok) {
      setError(res.error ?? "Couldn't delete the resource.");
      return;
    }
    onClose();
  }

  const disabled = busy || Boolean(blockedReason) || confirm !== resourceName;

  return (
    <Modal
      title={title}
      onClose={onClose}
      footer={
        <>
          <button type="button" className={btn} onClick={onClose}>
            Cancel
          </button>
          <button type="button" className={btnPrimary} disabled={disabled} onClick={submit}>
            {busy ? "Deleting…" : "Delete"}
          </button>
        </>
      }
    >
      <ErrorAlert message={error} />
      {blockedReason && <ErrorAlert message={blockedReason} />}
      <KeyValue label={resourceLabel}>
        <span className="break-all font-mono">{resourceName}</span>
      </KeyValue>
      {warning && <p className="mt-3 text-sm text-[#414d5c]">{warning}</p>}
      <label className="mt-4 block text-sm">
        To confirm deletion, enter <b className="break-all font-mono">{resourceName}</b> in the field:
        <input
          className={`${field} mt-1.5`}
          value={confirm}
          disabled={Boolean(blockedReason)}
          onChange={(e) => setConfirm(e.target.value)}
          placeholder={resourceName}
        />
      </label>
    </Modal>
  );
}
