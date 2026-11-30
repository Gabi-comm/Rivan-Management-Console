"use client";

import Link from "next/link";
import { useCallback, useState, type ReactNode } from "react";
import {
  ArrowDown,
  ArrowUp,
  Ban,
  Eye,
  FileBadge2,
  Info,
  RotateCw,
} from "lucide-react";
import { FilterBar } from "@/components/vpc/VpcDetails";
import { useLastUpdated } from "@/components/vpc/VpcList";
import { ErrorAlert, KeyValue, Modal, Toggle } from "@/components/vpc/ui";
import { btn, btnPrimary, field, fieldError } from "@/components/vpc/styles";
import type { Tag } from "@/lib/vpc-plan";
import {
  EKS_ANYWHERE_LIST_PRICE_PER_YEAR,
  EKS_ANYWHERE_ROUTES,
  computeEksAnywhereListPrice,
  formatUsdWhole,
  type EksAnywhereSubscription,
  type EksAnywhereTermYears,
} from "./eks-anywhere-types";
import { EksSection, EksStatusBadge, EksTagEditor } from "./EksUi";
import { eksSend, when } from "./format";

type SortKey =
  | "name"
  | "status"
  | "termYears"
  | "licenseQuantity"
  | "autoRenew"
  | "listPriceUsd"
  | "createdAt";

function subscriptionHref(id: string) {
  return `/console/eks/eks-anywhere/subscriptions/${encodeURIComponent(id)}`;
}

export function EnterpriseSubscriptionsList({
  region,
  initialSubscriptions,
}: {
  region: string;
  initialSubscriptions: EksAnywhereSubscription[];
}) {
  const [subscriptions, setSubscriptions] =
    useState<EksAnywhereSubscription[]>(initialSubscriptions);
  const [refreshing, setRefreshing] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [query, setQuery] = useState("");
  const [sortKey, setSortKey] = useState<SortKey>("createdAt");
  const [sortDir, setSortDir] = useState<"asc" | "desc">("desc");
  const [selectedId, setSelectedId] = useState<string | null>(null);

  const [createOpen, setCreateOpen] = useState(false);
  const [cancelTarget, setCancelTarget] = useState<EksAnywhereSubscription | null>(null);

  const updated = useLastUpdated();

  const refresh = useCallback(async () => {
    setRefreshing(true);
    const res = await eksSend(EKS_ANYWHERE_ROUTES.subscriptions, "GET");
    setRefreshing(false);
    updated.touch();
    if (!res.ok) {
      setLoadError(res.error ?? "Couldn't load subscriptions.");
      return;
    }
    setLoadError(null);
    const list = Array.isArray(res.subscriptions)
      ? (res.subscriptions as EksAnywhereSubscription[])
      : [];
    setSubscriptions(list);
  }, [updated]);

  const filtered = subscriptions.filter((s) =>
    [
      s.name,
      s.id,
      s.status,
      `${s.termYears} year`,
      ...s.tags.map((t) => `${t.key}:${t.value}`),
    ]
      .join(" ")
      .toLowerCase()
      .includes(query.toLowerCase()),
  );

  const rows = [...filtered].sort((a, b) => {
    const mul = sortDir === "asc" ? 1 : -1;
    switch (sortKey) {
      case "name":
        return a.name.localeCompare(b.name) * mul;
      case "status":
        return a.status.localeCompare(b.status) * mul;
      case "termYears":
        return (a.termYears - b.termYears) * mul;
      case "licenseQuantity":
        return (a.licenseQuantity - b.licenseQuantity) * mul;
      case "autoRenew":
        return (Number(a.autoRenew) - Number(b.autoRenew)) * mul;
      case "listPriceUsd":
        return (a.listPriceUsd - b.listPriceUsd) * mul;
      default:
        return (a.createdAt - b.createdAt) * mul;
    }
  });

  function toggleSort(key: SortKey) {
    if (sortKey === key) {
      setSortDir((d) => (d === "asc" ? "desc" : "asc"));
    } else {
      setSortKey(key);
      setSortDir(key === "createdAt" || key === "listPriceUsd" ? "desc" : "asc");
    }
  }

  const selected = subscriptions.find((s) => s.id === selectedId) ?? null;
  const activeSubs = subscriptions.filter((s) => s.status === "ACTIVE");
  const activeLicenses = activeSubs.reduce((sum, s) => sum + s.licenseQuantity, 0);
  const activeAnnualListUsd = activeSubs.reduce(
    (sum, s) => sum + computeEksAnywhereListPrice(s.termYears, s.licenseQuantity).annualTotalUsd,
    0,
  );

  const columns: [string, SortKey, (s: EksAnywhereSubscription) => ReactNode][] = [
    [
      "Subscription name",
      "name",
      (s) => (
        <Link
          href={subscriptionHref(s.id)}
          onClick={(e) => e.stopPropagation()}
          className="font-semibold text-link underline decoration-1 underline-offset-2 hover:text-[#065299]"
        >
          {s.name}
        </Link>
      ),
    ],
    ["Status", "status", (s) => <EksStatusBadge status={s.status} />],
    [
      "Term",
      "termYears",
      (s) => `${s.termYears} ${s.termYears === 1 ? "year" : "years"}`,
    ],
    ["Licenses", "licenseQuantity", (s) => String(s.licenseQuantity)],
    ["Auto-renew", "autoRenew", (s) => (s.autoRenew ? "Enabled" : "Disabled")],
    [
      "AWS list price (info)",
      "listPriceUsd",
      (s) => (
        <span className="font-medium">
          {formatUsdWhole(s.listPriceUsd)}
          <span className="ml-1 text-xs font-normal text-muted">
            /{s.termYears}yr
          </span>
        </span>
      ),
    ],
    ["Created", "createdAt", (s) => when(s.createdAt)],
  ];

  return (
    <div className="space-y-4 px-4 pb-10 pt-3 sm:px-6">
      <div className="flex flex-wrap items-center gap-3">
        <div>
          <div className="flex flex-wrap items-center gap-2.5">
            <h1 className="text-2xl font-bold">Enterprise Subscriptions</h1>
            <span className="rounded-full border border-line bg-white px-2.5 py-0.5 text-xs font-medium text-[#414d5c]">
              {region}
            </span>
          </div>
          <p className="mt-0.5 text-sm text-[#414d5c]">
            Manage Amazon EKS Anywhere Enterprise Subscriptions for on-premises Kubernetes clusters.
          </p>
        </div>
      </div>

      <div
        role="status"
        className="flex items-start gap-3 rounded-xl border border-[#b6d4fe] border-l-4 border-l-link bg-[#f0f7ff] px-4 py-3 text-sm text-[#0f141a]"
      >
        <Info size={17} className="mt-0.5 shrink-0 text-link" aria-hidden />
        <div className="min-w-0 text-xs leading-relaxed text-[#414d5c]">
          <b className="text-[#0f141a]">Informational pricing — not billed in Rivan.</b> AWS list prices
          ({formatUsdWhole(EKS_ANYWHERE_LIST_PRICE_PER_YEAR[1])}/license/year for a 1-year term,{" "}
          {formatUsdWhole(EKS_ANYWHERE_LIST_PRICE_PER_YEAR[3])}/license/year for a 3-year term) are shown for
          reference only and are not added to Rivan billing meters.
        </div>
      </div>

      <ErrorAlert message={loadError} />
      {notice && (
        <div role="status" className="rounded-lg border-l-4 border-link bg-[#f0f7ff] px-4 py-3 text-sm">
          {notice}
        </div>
      )}

      {/* Summary KPIs */}
      <EksSection title="Subscription summary">
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <SummaryStat
            label="Active subscriptions"
            value={String(activeSubs.length)}
            sub={`${subscriptions.length} total recorded`}
          />
          <SummaryStat
            label="Active cluster licenses"
            value={String(activeLicenses)}
            sub="Entitled EKS Anywhere clusters"
          />
          <SummaryStat
            label="Informational annual list"
            value={formatUsdWhole(activeAnnualListUsd)}
            sub="Not billed in Rivan"
          />
          <SummaryStat
            label="Cancelled"
            value={String(subscriptions.filter((s) => s.status === "CANCELLED").length)}
            sub="Retained for audit history"
          />
        </div>
      </EksSection>

      {/* Table */}
      <section className="rounded-2xl border border-line bg-white px-5 py-4 shadow-sm">
        <div className="flex flex-wrap items-start gap-3">
          <div>
            <h2 className="text-xl font-bold">
              Subscriptions{" "}
              <span className="font-normal text-muted">
                ({selected ? 1 : 0}/{rows.length})
              </span>
            </h2>
            <p className="mt-0.5 text-sm text-[#414d5c]">
              Select a subscription to view its details or cancel auto-renewal and entitlement.
            </p>
          </div>
          <div className="ml-auto flex flex-wrap items-center gap-2">
            <span className="text-right text-xs leading-tight text-muted">
              Last updated
              <br />
              {updated.label}
            </span>
            <button
              type="button"
              className={`${btn} px-2 py-1.5`}
              aria-label="Refresh"
              disabled={refreshing}
              onClick={refresh}
            >
              <RotateCw size={16} className={refreshing ? "animate-spin" : ""} />
            </button>
            {selected ? (
              <Link href={subscriptionHref(selected.id)} className={btn}>
                <Eye size={14} aria-hidden /> View details
              </Link>
            ) : (
              <button type="button" className={btn} disabled>
                <Eye size={14} aria-hidden /> View details
              </button>
            )}
            <button
              type="button"
              className={btn}
              disabled={!selected || selected.status !== "ACTIVE"}
              onClick={() => selected && setCancelTarget(selected)}
            >
              <Ban size={14} aria-hidden /> Cancel subscription
            </button>
            <button
              type="button"
              className={btnPrimary}
              onClick={() => setCreateOpen(true)}
            >
              Create subscription
            </button>
          </div>
        </div>

        <div className="mt-3">
          <FilterBar
            value={query}
            onChange={setQuery}
            placeholder="Filter subscriptions by name, ID, status, term, or tag"
          />
        </div>

        <div className="mt-2 overflow-x-auto">
          <table className="w-full min-w-[820px] text-sm">
            <thead>
              <tr className="border-b border-[#c6c6cd] text-left">
                <th className="w-10 py-2 pl-3" aria-label="Select" />
                {columns.map(([header, key]) => (
                  <th
                    key={header}
                    className="whitespace-nowrap border-l border-line px-3 py-2 font-bold first:border-0"
                  >
                    <button
                      type="button"
                      onClick={() => toggleSort(key)}
                      className="inline-flex items-center gap-1 hover:text-link"
                    >
                      {header}
                      {sortKey === key &&
                        (sortDir === "asc" ? (
                          <ArrowUp size={13} aria-hidden />
                        ) : (
                          <ArrowDown size={13} aria-hidden />
                        ))}
                    </button>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((s) => {
                const on = s.id === selectedId;
                return (
                  <tr
                    key={s.id}
                    onClick={() => setSelectedId(on ? null : s.id)}
                    className={`cursor-pointer border-b border-line ${
                      on
                        ? "bg-[#f0f7ff] outline outline-2 -outline-offset-2 outline-link"
                        : "hover:bg-[#f9f9fa]"
                    }`}
                  >
                    <td className="py-2 pl-3">
                      <input
                        type="radio"
                        name="selected-eks-anywhere-subscription"
                        checked={on}
                        onChange={() => setSelectedId(s.id)}
                        onClick={(e) => e.stopPropagation()}
                        aria-label={`Select subscription ${s.name}`}
                      />
                    </td>
                    {columns.map(([header, , cell]) => (
                      <td key={header} className="whitespace-nowrap px-3 py-2">
                        {cell(s)}
                      </td>
                    ))}
                  </tr>
                );
              })}
            </tbody>
          </table>

          {rows.length === 0 && (
            <div className="py-10 text-center text-sm">
              <FileBadge2 size={32} className="mx-auto mb-2 text-muted" aria-hidden />
              <p className="font-bold">
                {subscriptions.length === 0 ? "No Enterprise Subscriptions" : "No matching subscriptions"}
              </p>
              <p className="mt-1 text-muted">
                {subscriptions.length === 0
                  ? "Create an Amazon EKS Anywhere Enterprise Subscription to track cluster license entitlements."
                  : "Try clearing or adjusting your filter."}
              </p>
              {subscriptions.length === 0 && (
                <div className="mt-4 inline-block">
                  <button
                    type="button"
                    className={btnPrimary}
                    onClick={() => setCreateOpen(true)}
                  >
                    Create subscription
                  </button>
                </div>
              )}
            </div>
          )}
        </div>
      </section>

      {createOpen && (
        <CreateSubscriptionModal
          onClose={() => setCreateOpen(false)}
          onCreated={(sub) => {
            setCreateOpen(false);
            setSubscriptions((prev) => [sub, ...prev]);
            setSelectedId(sub.id);
            setNotice(`Created Enterprise Subscription ${sub.name} (${sub.licenseQuantity} license${sub.licenseQuantity === 1 ? "" : "s"}, ${sub.termYears}-year term). Not billed in Rivan.`);
          }}
        />
      )}

      {cancelTarget && (
        <CancelSubscriptionModal
          subscription={cancelTarget}
          onClose={() => setCancelTarget(null)}
          onCancelled={(updatedSub) => {
            setCancelTarget(null);
            setSubscriptions((prev) =>
              prev.map((s) => (s.id === updatedSub.id ? updatedSub : s)),
            );
            setNotice(`Cancelled Enterprise Subscription ${updatedSub.name}.`);
          }}
        />
      )}
    </div>
  );
}

function SummaryStat({ label, value, sub }: { label: string; value: string; sub: string }) {
  return (
    <div className="rounded-xl border border-line bg-[#f9f9fa] px-4 py-3">
      <div className="text-xs font-bold uppercase tracking-wide text-muted">{label}</div>
      <div className="mt-1 text-2xl font-bold text-[#0f141a]">{value}</div>
      <div className="mt-0.5 text-xs text-muted">{sub}</div>
    </div>
  );
}

function CreateSubscriptionModal({
  onClose,
  onCreated,
}: {
  onClose: () => void;
  onCreated: (sub: EksAnywhereSubscription) => void;
}) {
  const [name, setName] = useState("");
  const [termYears, setTermYears] = useState<EksAnywhereTermYears>(1);
  const [licenseQuantity, setLicenseQuantity] = useState("1");
  const [autoRenew, setAutoRenew] = useState(true);
  const [tags, setTags] = useState<Tag[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});

  const qtyNum = Math.max(1, Math.min(100, Number.parseInt(licenseQuantity || "1", 10) || 1));
  const price = computeEksAnywhereListPrice(termYears, qtyNum);

  async function submit() {
    setBusy(true);
    setError(null);
    setFieldErrors({});
    const res = await eksSend(EKS_ANYWHERE_ROUTES.subscriptions, "POST", {
      name: name.trim(),
      termYears,
      licenseQuantity: Number.parseInt(licenseQuantity, 10),
      autoRenew,
      tags: tags.filter((t) => t.key.trim() || t.value.trim()),
    });
    setBusy(false);
    if (!res.ok) {
      setError(res.error ?? "Couldn't create subscription.");
      if (res.errors) setFieldErrors(res.errors);
      return;
    }
    onCreated(res.subscription as EksAnywhereSubscription);
  }

  return (
    <Modal
      title="Create EKS Anywhere Enterprise Subscription"
      wide
      onClose={onClose}
      footer={
        <>
          <button type="button" className={btn} onClick={onClose} disabled={busy}>
            Cancel
          </button>
          <button type="button" className={btnPrimary} onClick={submit} disabled={busy}>
            {busy ? "Creating…" : "Create subscription"}
          </button>
        </>
      }
    >
      <ErrorAlert message={error} />

      <div className="space-y-4">
        <label className="block text-sm font-semibold">
          Subscription name
          <input
            className={`${field} mt-1 font-normal ${fieldErrors.name ? fieldError : ""}`}
            placeholder="e.g. prod-onprem-clusters"
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
          <span className="mt-1 block text-xs font-normal text-muted">
            1 to 100 letters, numbers, hyphens, and underscores.
          </span>
          {fieldErrors.name && (
            <span className="mt-1 block text-xs font-normal text-[#db0000]">{fieldErrors.name}</span>
          )}
        </label>

        <div>
          <div className="text-sm font-semibold">Subscription term</div>
          <div className="mt-1.5 grid gap-3 sm:grid-cols-2">
            {([1, 3] as EksAnywhereTermYears[]).map((term) => {
              const selected = termYears === term;
              const perYear = EKS_ANYWHERE_LIST_PRICE_PER_YEAR[term];
              return (
                <button
                  key={term}
                  type="button"
                  onClick={() => setTermYears(term)}
                  className={`rounded-xl border p-3.5 text-left transition ${
                    selected
                      ? "border-link bg-[#f0f7ff] ring-1 ring-link"
                      : "border-line bg-white hover:bg-[#f9f9fa]"
                  }`}
                >
                  <div className="flex items-center justify-between">
                    <span className="font-bold text-[#0f141a]">
                      {term} {term === 1 ? "year" : "years"}
                    </span>
                    {term === 3 && (
                      <span className="rounded bg-[#edf7ed] px-1.5 py-0.5 text-[11px] font-semibold text-[#00802f]">
                        Save 25%
                      </span>
                    )}
                  </div>
                  <div className="mt-1 text-xs text-[#414d5c]">
                    AWS list: <b>{formatUsdWhole(perYear)}</b> / cluster license / year
                  </div>
                </button>
              );
            })}
          </div>
          {fieldErrors.termYears && (
            <p className="mt-1 text-xs text-[#db0000]">{fieldErrors.termYears}</p>
          )}
        </div>

        <div className="grid gap-4 sm:grid-cols-2">
          <label className="block text-sm font-semibold">
            License quantity
            <input
              type="number"
              min={1}
              max={100}
              className={`${field} mt-1 font-normal ${fieldErrors.licenseQuantity ? fieldError : ""}`}
              value={licenseQuantity}
              onChange={(e) => setLicenseQuantity(e.target.value)}
            />
            <span className="mt-1 block text-xs font-normal text-muted">
              Number of on-premises EKS Anywhere cluster licenses (1–100).
            </span>
            {fieldErrors.licenseQuantity && (
              <span className="mt-1 block text-xs font-normal text-[#db0000]">
                {fieldErrors.licenseQuantity}
              </span>
            )}
          </label>

          <div className="pt-1 sm:pt-6">
            <Toggle
              checked={autoRenew}
              onChange={setAutoRenew}
              label="Auto-renew subscription at term end"
            />
            <p className="mt-1 text-xs text-muted">
              You can change auto-renewal or cancel at any time.
            </p>
          </div>
        </div>

        <div className="rounded-xl border border-line bg-[#f9f9fa] p-3.5 text-sm">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <span className="font-bold text-[#0f141a]">AWS list price (informational)</span>
            <span className="text-lg font-bold text-[#0f141a]">
              {formatUsdWhole(price.totalTermUsd)}{" "}
              <span className="text-xs font-normal text-muted">
                total for {termYears} {termYears === 1 ? "year" : "years"}
              </span>
            </span>
          </div>
          <p className="mt-1 text-xs text-[#414d5c]">
            {qtyNum} {qtyNum === 1 ? "license" : "licenses"} × {formatUsdWhole(price.perLicensePerYear)}/year (
            {formatUsdWhole(price.annualTotalUsd)}/year).{" "}
            <b className="text-[#0f141a]">Not billed in Rivan.</b>
          </p>
        </div>

        <div>
          <div className="mb-1.5 text-sm font-semibold">Tags — optional</div>
          <EksTagEditor tags={tags} onChange={setTags} errors={fieldErrors} disabled={busy} />
        </div>
      </div>
    </Modal>
  );
}

export function CancelSubscriptionModal({
  subscription,
  onClose,
  onCancelled,
}: {
  subscription: EksAnywhereSubscription;
  onClose: () => void;
  onCancelled: (sub: EksAnywhereSubscription) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function confirm() {
    setBusy(true);
    setError(null);
    const res = await eksSend(EKS_ANYWHERE_ROUTES.subscription(subscription.id), "DELETE");
    setBusy(false);
    if (!res.ok) {
      setError(res.error ?? "Couldn't cancel subscription.");
      return;
    }
    onCancelled(res.subscription as EksAnywhereSubscription);
  }

  return (
    <Modal
      title={`Cancel subscription: ${subscription.name}`}
      onClose={onClose}
      footer={
        <>
          <button type="button" className={btn} onClick={onClose} disabled={busy}>
            Keep subscription
          </button>
          <button type="button" className={btnPrimary} onClick={confirm} disabled={busy}>
            {busy ? "Cancelling…" : "Cancel subscription"}
          </button>
        </>
      }
    >
      <ErrorAlert message={error} />
      <KeyValue label="Subscription ID">
        <span className="font-mono">{subscription.id}</span>
      </KeyValue>
      <p className="mt-3 text-sm text-[#414d5c]">
        Cancelling marks this Enterprise Subscription as <b>CANCELLED</b> and turns off auto-renewal. The record
        remains visible in your subscription list for reference.
      </p>
    </Modal>
  );
}
