import { COST_SERVICES, type CostService } from "./pricing";

/**
 * Pure cost math (no database), so it can be unit-tested.
 *
 * Month-to-date  = Σ rate × hours the resource ran between the month start and now.
 * Forecast       = month-to-date + (hourly burn of resources still running) × hours left.
 * All month boundaries are in UTC, like a cloud bill.
 */
export type MeteredResource = {
  service: string; // CostService name
  hourlyRate: number;
  startedAt: number; // ms
  stoppedAt: number | null; // ms, null = still running
};

export type UsageRecord = { service: string; month: string; amount: number };

export type MonthBar = { month: string; label: string; total: number } & Record<string, number | string>;

/** "$1,234.56" */
export const usd = (n: number) =>
  n.toLocaleString("en-US", { style: "currency", currency: "USD", minimumFractionDigits: 2 });

export type CostSummary = {
  monthToDate: number;
  forecast: number;
  lastMonth: number;
  runningHourly: number;
  history: MonthBar[];
  hasUsage: boolean;
};
const HOUR = 3_600_000;

export function monthStart(t: number): number {
  const d = new Date(t);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1);
}

export function nextMonthStart(t: number): number {
  const d = new Date(t);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1);
}

export function monthKey(t: number): string {
  const d = new Date(t);
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
}

/** Cost of one resource inside [from, to). */
export function costBetween(r: MeteredResource, from: number, to: number): number {
  const start = Math.max(r.startedAt, from);
  const end = Math.min(r.stoppedAt ?? Infinity, to);
  if (end <= start) return 0;
  return ((end - start) / HOUR) * r.hourlyRate;
}

function normalizeService(s: string): CostService {
  return (COST_SERVICES.find((c) => c.name === s)?.name ?? "Others") as CostService;
}

export function summarizeCost(
  resources: MeteredResource[],
  usage: UsageRecord[],
  now: number,
  months = 6,
): CostSummary {
  const mStart = monthStart(now);
  const mEnd = nextMonthStart(now);
  const monthToDate = resources.reduce((sum, r) => sum + costBetween(r, mStart, now), 0);
  const running = resources.filter((r) => r.stoppedAt === null || r.stoppedAt > now);
  const runningHourly = running.reduce((s, r) => s + r.hourlyRate, 0);
  const forecast = monthToDate + runningHourly * ((mEnd - now) / HOUR);
  // History: last `months` months including the current one (month-to-date).
  const history: MonthBar[] = [];
  for (let i = months - 1; i >= 0; i--) {
    const d = new Date(mStart);
    const from = Date.UTC(d.getUTCFullYear(), d.getUTCMonth() - i, 1);
    const to = i === 0 ? now : Date.UTC(d.getUTCFullYear(), d.getUTCMonth() - i + 1, 1);
    const key = monthKey(from);
    const bar: MonthBar = {
      month: key,
      label: new Date(from).toLocaleString("en-US", { month: "short", year: "2-digit", timeZone: "UTC" }),
      total: 0,
    };
    for (const s of COST_SERVICES) bar[s.name] = 0;
    for (const r of resources) {
      const c = costBetween(r, from, to);
      if (c > 0) bar[normalizeService(r.service)] = (bar[normalizeService(r.service)] as number) + c;
    }
    for (const u of usage) {
      if (u.month === key)
        bar[normalizeService(u.service)] = (bar[normalizeService(u.service)] as number) + u.amount;
    }
    bar.total = COST_SERVICES.reduce((s, c) => s + (bar[c.name] as number), 0);
    history.push(bar);
  }
  const current = history[history.length - 1];
  const usageThisMonth = current.total - monthToDate; // imported usage records for this month
  const lastMonth = history.length > 1 ? history[history.length - 2].total : 0;
  return {
    monthToDate: round(monthToDate + usageThisMonth),
    forecast: round(forecast + usageThisMonth),
    lastMonth: round(lastMonth),
    runningHourly: round(runningHourly, 4),
    history: history.map((b) => {
      const out: MonthBar = { ...b, total: round(b.total) };
      for (const s of COST_SERVICES) out[s.name] = round(b[s.name] as number);
      return out;
    }),
    hasUsage: resources.length > 0 || usage.length > 0,
  };
}

function round(n: number, digits = 2): number {
  const f = 10 ** digits;
  return Math.round(n * f) / f;
}

/** One-off S3 charges use usage_records so they appear beside resource meters. */
export function s3RetrievalCost(bytes: number, perGb: number) {
  return (bytes / 1024 ** 3) * perGb;
}

export function s3EarlyDeletionCost(hourly: number, createdAt: number, minimumDays: number, now: number) {
  return (hourly * Math.max(0, createdAt + minimumDays * 86400_000 - now)) / 3600_000;
}
