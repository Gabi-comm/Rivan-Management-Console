/** Client-safe types and informational AWS list pricing for Amazon EKS Anywhere Enterprise Subscriptions. */

export type EksAnywhereTag = { key: string; value: string };

export type EksAnywhereSubscriptionStatus = "ACTIVE" | "CANCELLED" | "EXPIRED";

export type EksAnywhereTermYears = 1 | 3;

export type EksAnywhereSubscription = {
  id: string;
  arn: string;
  name: string;
  region: string;
  termYears: EksAnywhereTermYears;
  licenseQuantity: number;
  autoRenew: boolean;
  status: EksAnywhereSubscriptionStatus;
  /** Informational AWS list price for the full term (USD). Never billed in Rivan. */
  listPriceUsd: number;
  tags: EksAnywhereTag[];
  createdAt: number;
  expiresAt: number;
  cancelledAt: number | null;
};

export type CreateEksAnywhereSubscriptionInput = {
  name: string;
  termYears: EksAnywhereTermYears;
  licenseQuantity: number;
  autoRenew?: boolean;
  tags?: EksAnywhereTag[];
};

export type UpdateEksAnywhereSubscriptionInput = {
  autoRenew?: boolean;
  status?: "CANCELLED";
};

/** Informational AWS EKS Anywhere Enterprise Subscription list prices (USD per cluster license per year). */
export const EKS_ANYWHERE_LIST_PRICE_PER_YEAR: Record<EksAnywhereTermYears, number> = {
  1: 24_000,
  3: 18_000,
};

export function computeEksAnywhereListPrice(termYears: EksAnywhereTermYears, licenseQuantity: number) {
  const qty = Math.max(1, Math.floor(licenseQuantity || 1));
  const perLicensePerYear = EKS_ANYWHERE_LIST_PRICE_PER_YEAR[termYears];
  const annualTotalUsd = perLicensePerYear * qty;
  const totalTermUsd = annualTotalUsd * termYears;
  return {
    perLicensePerYear,
    annualTotalUsd,
    totalTermUsd,
  };
}

export function formatUsdWhole(amount: number): string {
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
    maximumFractionDigits: 0,
  }).format(amount);
}

export const EKS_ANYWHERE_ROUTES = {
  subscriptions: "/api/eks/eks-anywhere/subscriptions",
  subscription: (id: string) => `/api/eks/eks-anywhere/subscriptions/${encodeURIComponent(id)}`,
} as const;
