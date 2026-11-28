/** Shapes shared by the CloudWatch pages and the metrics API (client + server safe). */

export type InsightInstance = {
  id: string;
  identifier: string;
  engine: string;
  engineLabel: string;
  engineVersion: string;
  instanceClass: string;
  role: string;
  state: string;
  simulated: boolean;
  alarm: "ALARM" | "OK" | "INSUFFICIENT_DATA";
  alarmReason: string;
  load: number | null;
};

export type MetricPoint = { t: number; cpu: number; memMb: number; memPct: number };
export type MetricsResponse = { simulated: boolean; instances: InsightInstance[]; metrics: Record<string, MetricPoint[]> };
