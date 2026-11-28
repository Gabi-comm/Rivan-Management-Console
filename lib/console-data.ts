import "server-only";
import { db, newId } from "./db";
import { costBetween, monthStart, summarizeCost, type CostSummary, type MeteredResource, type UsageRecord } from "./cost";

export function recordVisit(accountUuid: string, service: string) {
  db.prepare(
    `INSERT INTO service_visits (account_id, service, visited_at) VALUES (?, ?, ?)
     ON CONFLICT(account_id, service) DO UPDATE SET visited_at = excluded.visited_at`,
  ).run(accountUuid, service, Date.now());
}

export function recentVisits(accountUuid: string, limit = 8): { service: string; visitedAt: number }[] {
  return (
    db
      .prepare(
        "SELECT service, visited_at FROM service_visits WHERE account_id = ? ORDER BY visited_at DESC LIMIT ?",
      )
      .all(accountUuid, limit) as { service: string; visited_at: number }[]
  ).map((r) => ({ service: r.service, visitedAt: r.visited_at }));
}

export type NotificationItem = {
  id: string;
  kind: string;
  message: string;
  read: boolean;
  createdAt: number;
};

export function addNotification(accountUuid: string, kind: string, message: string) {
  db.prepare(
    "INSERT INTO notifications (id, account_id, kind, message, created_at) VALUES (?, ?, ?, ?, ?)",
  ).run(newId(), accountUuid, kind, message, Date.now());
}

export function listNotifications(accountUuid: string, limit = 20): NotificationItem[] {
  return (
    db
      .prepare(
        "SELECT id, kind, message, read, created_at FROM notifications WHERE account_id = ? ORDER BY created_at DESC LIMIT ?",
      )
      .all(accountUuid, limit) as { id: string; kind: string; message: string; read: number; created_at: number }[]
  ).map((r) => ({ id: r.id, kind: r.kind, message: r.message, read: !!r.read, createdAt: r.created_at }));
}

export function markNotificationsRead(accountUuid: string) {
  db.prepare("UPDATE notifications SET read = 1 WHERE account_id = ?").run(accountUuid);
}

export type RunningResource = { id: string; service: string; type: string; name: string; region: string };

export function runningResources(accountUuid: string): RunningResource[] {
  return db
    .prepare(
      "SELECT id, service, type, name, region FROM resources WHERE account_id = ? AND stopped_at IS NULL ORDER BY started_at DESC",
    )
    .all(accountUuid) as RunningResource[];
}

export function getCostSummary(accountUuid: string, now = Date.now()): CostSummary {
  const resources = (
    db
      .prepare("SELECT service, hourly_rate, started_at, stopped_at FROM resources WHERE account_id = ?")
      .all(accountUuid) as { service: string; hourly_rate: number; started_at: number; stopped_at: number | null }[]
  ).map<MeteredResource>((r) => ({
    service: r.service,
    hourlyRate: r.hourly_rate,
    startedAt: r.started_at,
    stoppedAt: r.stopped_at,
  }));
  const usage = db
    .prepare("SELECT service, month, amount FROM usage_records WHERE account_id = ?")
    .all(accountUuid) as UsageRecord[];
  return summarizeCost(resources, usage, now);
}

export type BillLine = {
  id: string;
  service: string;
  type: string;
  name: string;
  region: string;
  hourlyRate: number;
  startedAt: number;
  stoppedAt: number | null;
  monthToDate: number;
};

/** Every meter that ran this month (UTC), with its month-to-date cost, for the Billing page. */
export function billLines(accountUuid: string, now = Date.now()): BillLine[] {
  const from = monthStart(now);
  const rows = db
    .prepare(
      `SELECT id, service, type, name, region, hourly_rate, started_at, stopped_at FROM resources
       WHERE account_id = ? AND (stopped_at IS NULL OR stopped_at > ?) ORDER BY started_at DESC`,
    )
    .all(accountUuid, from) as {
    id: string; service: string; type: string; name: string; region: string;
    hourly_rate: number; started_at: number; stopped_at: number | null;
  }[];
  return rows.map((r) => ({
    id: r.id,
    service: r.service,
    type: r.type,
    name: r.name,
    region: r.region,
    hourlyRate: r.hourly_rate,
    startedAt: r.started_at,
    stoppedAt: r.stopped_at,
    monthToDate: costBetween(
      { service: r.service, hourlyRate: r.hourly_rate, startedAt: r.started_at, stoppedAt: r.stopped_at },
      from,
      now,
    ),
  }));
}

/** Everything the Billing page shows, computed at one instant. */
export function billingView(accountUuid: string) {
  const now = Date.now();
  return { now, summary: getCostSummary(accountUuid, now), lines: billLines(accountUuid, now) };
}
