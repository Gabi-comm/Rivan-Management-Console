"use client";

import Link from "next/link";
import { useState } from "react";
import { ArrowLeft, Ban, Info } from "lucide-react";
import { CopyButton, ErrorAlert, KeyValue, Toggle } from "@/components/vpc/ui";
import { btn } from "@/components/vpc/styles";
import {
  EKS_ANYWHERE_ROUTES,
  computeEksAnywhereListPrice,
  formatUsdWhole,
  type EksAnywhereSubscription,
} from "./eks-anywhere-types";
import { EksSection, EksStatusBadge } from "./EksUi";
import { CancelSubscriptionModal } from "./EnterpriseSubscriptionsList";
import { dash, eksSend, when } from "./format";

export function EnterpriseSubscriptionDetail({
  initialSubscription,
}: {
  initialSubscription: EksAnywhereSubscription;
}) {
  const [sub, setSub] = useState<EksAnywhereSubscription>(initialSubscription);
  const [savingAutoRenew, setSavingAutoRenew] = useState(false);
  const [cancelOpen, setCancelOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const price = computeEksAnywhereListPrice(sub.termYears, sub.licenseQuantity);

  async function toggleAutoRenew(next: boolean) {
    if (sub.status !== "ACTIVE" || savingAutoRenew) return;
    setSavingAutoRenew(true);
    setError(null);
    const res = await eksSend(EKS_ANYWHERE_ROUTES.subscription(sub.id), "PATCH", {
      autoRenew: next,
    });
    setSavingAutoRenew(false);
    if (!res.ok) {
      setError(res.error ?? "Couldn't update auto-renewal.");
      return;
    }
    setSub(res.subscription as EksAnywhereSubscription);
    setNotice(`Auto-renewal ${next ? "enabled" : "disabled"} for ${sub.name}.`);
  }

  return (
    <div className="space-y-5 px-4 pb-12 pt-3 sm:px-6">
      <div className="flex flex-wrap items-start gap-3">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-3">
            <h1 className="break-all text-2xl font-bold">{sub.name}</h1>
            <EksStatusBadge status={sub.status} />
          </div>
          <p className="mt-1 font-mono text-xs text-muted">{sub.id}</p>
        </div>
        <div className="ml-auto flex flex-wrap items-center gap-2">
          <Link href="/console/eks/eks-anywhere/subscriptions" className={btn}>
            <ArrowLeft size={14} aria-hidden /> All subscriptions
          </Link>
          <button
            type="button"
            className={btn}
            disabled={sub.status !== "ACTIVE"}
            onClick={() => setCancelOpen(true)}
          >
            <Ban size={14} aria-hidden /> Cancel subscription
          </button>
        </div>
      </div>

      <ErrorAlert message={error} />
      {notice && (
        <div role="status" className="rounded-lg border-l-4 border-link bg-[#f0f7ff] px-4 py-3 text-sm">
          {notice}
        </div>
      )}

      <EksSection title="Subscription details">
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          <KeyValue label="Subscription name">{sub.name}</KeyValue>
          <KeyValue label="Status">
            <EksStatusBadge status={sub.status} />
          </KeyValue>
          <KeyValue label="AWS Region">{sub.region}</KeyValue>
          <KeyValue label="Subscription ID">
            <span className="inline-flex items-center gap-1.5 font-mono text-xs">
              <span>{sub.id}</span>
              <CopyButton value={sub.id} label="ID" />
            </span>
          </KeyValue>
          <KeyValue label="License term">
            {sub.termYears} {sub.termYears === 1 ? "year" : "years"}
          </KeyValue>
          <KeyValue label="License quantity">
            {sub.licenseQuantity} {sub.licenseQuantity === 1 ? "cluster license" : "cluster licenses"}
          </KeyValue>
          <KeyValue label="Auto-renew">
            {sub.status === "ACTIVE" ? (
              <div className="mt-1">
                <Toggle
                  checked={sub.autoRenew}
                  onChange={toggleAutoRenew}
                  label={
                    savingAutoRenew
                      ? "Saving…"
                      : sub.autoRenew
                        ? "Enabled"
                        : "Disabled"
                  }
                />
              </div>
            ) : (
              <span className="text-muted">Disabled</span>
            )}
          </KeyValue>
          <KeyValue label="Created">{when(sub.createdAt)}</KeyValue>
          <KeyValue label="Expiration date">{when(sub.expiresAt)}</KeyValue>
          {sub.cancelledAt && (
            <KeyValue label="Cancelled at">{when(sub.cancelledAt)}</KeyValue>
          )}
          <div className="sm:col-span-2 lg:col-span-3">
            <KeyValue label="Subscription ARN">
              <span className="inline-flex flex-wrap items-center gap-1.5 break-all font-mono text-xs">
                <span>{sub.arn}</span>
                <CopyButton value={sub.arn} label="ARN" />
              </span>
            </KeyValue>
          </div>
        </div>
      </EksSection>

      <EksSection
        title="AWS list price (informational)"
        hint="Displayed for reference only — EKS Anywhere subscriptions are not billed in Rivan."
      >
        <div className="grid gap-4 sm:grid-cols-3">
          <div className="rounded-xl border border-line bg-[#f9f9fa] px-4 py-3">
            <div className="text-xs font-bold uppercase tracking-wide text-muted">
              Per license / year
            </div>
            <div className="mt-1 text-xl font-bold text-[#0f141a]">
              {formatUsdWhole(price.perLicensePerYear)}
            </div>
            <div className="mt-0.5 text-xs text-muted">{sub.termYears}-year term list rate</div>
          </div>
          <div className="rounded-xl border border-line bg-[#f9f9fa] px-4 py-3">
            <div className="text-xs font-bold uppercase tracking-wide text-muted">
              Annual list total
            </div>
            <div className="mt-1 text-xl font-bold text-[#0f141a]">
              {formatUsdWhole(price.annualTotalUsd)}
            </div>
            <div className="mt-0.5 text-xs text-muted">
              {sub.licenseQuantity} {sub.licenseQuantity === 1 ? "license" : "licenses"}
            </div>
          </div>
          <div className="rounded-xl border border-line bg-[#f9f9fa] px-4 py-3">
            <div className="text-xs font-bold uppercase tracking-wide text-muted">
              Full-term list total
            </div>
            <div className="mt-1 text-xl font-bold text-[#0f141a]">
              {formatUsdWhole(sub.listPriceUsd)}
            </div>
            <div className="mt-0.5 text-xs text-muted">Not billed in Rivan</div>
          </div>
        </div>
        <div className="mt-3 flex items-center gap-2 text-xs text-[#414d5c]">
          <Info size={14} className="shrink-0 text-link" aria-hidden />
          <span>No charges from this subscription appear in Rivan Billing and Cost Management.</span>
        </div>
      </EksSection>

      <EksSection
        title={
          <>
            Tags <span className="font-normal text-muted">({sub.tags.length})</span>
          </>
        }
      >
        {sub.tags.length === 0 ? (
          <p className="text-sm text-muted">No tags attached to this subscription.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[400px] text-left text-sm">
              <thead>
                <tr className="border-b border-[#c6c6cd]">
                  <th className="py-2 pr-4 font-bold">Key</th>
                  <th className="py-2 font-bold">Value</th>
                </tr>
              </thead>
              <tbody>
                {sub.tags.map((t) => (
                  <tr key={t.key} className="border-b border-line last:border-0">
                    <td className="py-2 pr-4 font-mono text-xs font-semibold">{t.key}</td>
                    <td className="py-2 font-mono text-xs">{t.value || dash}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </EksSection>

      {cancelOpen && (
        <CancelSubscriptionModal
          subscription={sub}
          onClose={() => setCancelOpen(false)}
          onCancelled={(updatedSub) => {
            setCancelOpen(false);
            setSub(updatedSub);
            setNotice(`Cancelled Enterprise Subscription ${updatedSub.name}.`);
          }}
        />
      )}
    </div>
  );
}
