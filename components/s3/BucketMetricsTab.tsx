"use client";

import { useRouter } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import { Info, Plus, RotateCw, Trash2 } from "lucide-react";
import type {
  BucketOp,
  BucketView,
  MetricsConfig,
  S3MetricPoint,
  S3RequestMetricPoint,
  S3RequestMetrics,
} from "@/lib/s3-types";
import type { Tag } from "@/lib/vpc-plan";
import { LineChart } from "@/components/charts/LineChart";
import { ErrorAlert, Modal, Panel, send } from "@/components/vpc/ui";
import { btn, btnPrimary, field } from "@/components/vpc/styles";
import { S3TagEditor } from "./S3Ui";
import { CHART_COLORS, formatBytes, formatNumber, scaleByteSeries } from "./format";

export function BucketMetricsTab({
  bucket,
  points,
}: {
  bucket: BucketView;
  points: S3MetricPoint[];
}) {
  const router = useRouter();
  const [filterId, setFilterId] = useState("EntireBucket");
  const [hours, setHours] = useState(3);
  const [reqPoints, setReqPoints] = useState<S3RequestMetricPoint[]>([]);
  const [reqLoading, setReqLoading] = useState(true);
  const [reloadKey, setReloadKey] = useState(0);
  const [reqError, setReqError] = useState<string | null>(null);
  const [filterModal, setFilterModal] = useState<{ open: true; initial: MetricsConfig | null } | null>(null);
  const [filterError, setFilterError] = useState<string | null>(null);

  const loadRequestMetrics = useCallback(() => {
    setReqLoading(true);
    setReloadKey((k) => k + 1);
  }, []);

  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const qs = new URLSearchParams({ filter: filterId, hours: String(hours) });
        const res = await fetch(
          `/api/s3/buckets/${encodeURIComponent(bucket.name)}/request-metrics?${qs.toString()}`,
          { cache: "no-store" },
        );
        const data = (await res.json().catch(() => ({}))) as Partial<S3RequestMetrics> & { error?: string };
        if (!active) return;
        if (!res.ok) {
          setReqError(data.error ?? "Couldn't load request metrics.");
          return;
        }
        setReqError(null);
        setReqPoints(data.points ?? []);
      } catch {
        if (active) setReqError("Network error while loading request metrics.");
      } finally {
        if (active) setReqLoading(false);
      }
    })();
    return () => {
      active = false;
    };
  }, [bucket.name, filterId, hours, reloadKey]);

  async function deleteFilter(id: string) {
    setFilterError(null);
    const res = await send(`/api/s3/buckets/${encodeURIComponent(bucket.name)}`, "PATCH", {
      op: "metrics",
      configs: bucket.metricsConfigs.filter((c) => c.id !== id),
    } satisfies BucketOp);
    if (!res.ok) {
      setFilterError(res.error ?? "Couldn't delete metrics filter.");
      return;
    }
    if (filterId === id) setFilterId("EntireBucket");
    router.refresh();
  }

  const scaledStorage = scaleByteSeries([
    { label: "Total bucket size", color: "#0972d3", points: points.map((p) => ({ t: p.t, bytes: p.bytes })) },
  ]);

  const scaledTransfer = scaleByteSeries([
    { label: "BytesDownloaded", color: CHART_COLORS[0], points: reqPoints.map((p) => ({ t: p.t, bytes: p.bytesDownloaded })) },
    { label: "BytesUploaded", color: CHART_COLORS[1], points: reqPoints.map((p) => ({ t: p.t, bytes: p.bytesUploaded })) },
  ]);

  const rtcRules = bucket.replicationRules.filter((r) => r.rtc && r.enabled);
  const rtcMetrics = bucket.replicationMetrics ?? [];
  const totalReqSum = reqPoints.reduce((s, p) => s + p.allRequests, 0);
  const totalDownloaded = reqPoints.reduce((s, p) => s + p.bytesDownloaded, 0);
  const totalUploaded = reqPoints.reduce((s, p) => s + p.bytesUploaded, 0);
  const total4xx = reqPoints.reduce((s, p) => s + p.errors4xx, 0);
  const total5xx = reqPoints.reduce((s, p) => s + p.errors5xx, 0);
  const latencyPoints = reqPoints.filter((p) => p.allRequests > 0 && p.totalRequestLatencyMs > 0);
  const avgLatencyMs =
    latencyPoints.length > 0
      ? Math.round(latencyPoints.reduce((s, p) => s + p.totalRequestLatencyMs, 0) / latencyPoints.length)
      : 0;
  const filterOptions = [
    { id: "EntireBucket", label: "EntireBucket (default)" },
    ...bucket.metricsConfigs
      .filter((c) => c.id !== "EntireBucket")
      .map((c) => ({ id: c.id, label: c.id })),
  ];

  return (
    <div className="space-y-4">
      {/* Storage metrics */}
      <div className="grid gap-4 lg:grid-cols-2">
        <Panel title="Total bucket size">
          <p className="mb-3 text-xs text-muted">
            Current total across all stored versions: <b className="text-[#0f141a]">{formatBytes(bucket.sizeBytes)}</b>
          </p>
          <LineChart
            series={scaledStorage.series}
            unit={scaledStorage.unit}
            utc
            xAxis="date"
            integerY={scaledStorage.unit === " B"}
            height={200}
            empty="Not enough daily metric points yet. Storage metrics are recorded daily."
          />
        </Panel>

        <Panel title="Total number of objects">
          <p className="mb-3 text-xs text-muted">
            Current object count: <b className="text-[#0f141a]">{formatNumber(bucket.objectCount)}</b>
          </p>
          <LineChart
            series={[
              {
                label: "NumberOfObjects",
                color: "#2ea597",
                points: points.map((p) => ({ t: p.t, v: p.objects })),
              },
            ]}
            utc
            xAxis="date"
            integerY
            height={200}
            empty="Not enough daily metric points yet. Storage metrics are recorded daily."
          />
        </Panel>
      </div>

      {/* Request metrics */}
      <Panel
        title="Request metrics"
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <label className="flex items-center gap-1.5 text-xs font-bold">
              Filter:
              <select
                aria-label="Request metrics filter"
                className={`${field} w-auto py-1 text-xs font-normal`}
                value={filterId}
                onChange={(e) => setFilterId(e.target.value)}
              >
                {filterOptions.map((o) => (
                  <option key={o.id} value={o.id}>
                    {o.label}
                  </option>
                ))}
              </select>
            </label>
            <label className="flex items-center gap-1.5 text-xs font-bold">
              Window:
              <select
                aria-label="Metrics time range"
                className={`${field} w-auto py-1 text-xs font-normal`}
                value={hours}
                onChange={(e) => setHours(Number(e.target.value))}
              >
                <option value={1}>1 hour</option>
                <option value={3}>3 hours</option>
                <option value={12}>12 hours</option>
                <option value={24}>24 hours</option>
              </select>
            </label>
            <button type="button" className={btn} disabled={reqLoading} onClick={loadRequestMetrics}>
              <RotateCw size={14} className={reqLoading ? "animate-spin" : ""} aria-hidden /> Refresh
            </button>
            <button type="button" className={btnPrimary} onClick={() => setFilterModal({ open: true, initial: null })}>
              <Plus size={14} aria-hidden /> Create filter
            </button>
          </div>
        }
      >
        <ErrorAlert message={reqError ?? filterError} />
        <p className="text-xs text-[#414d5c]">
          1-minute CloudWatch request metrics (24-hour retention) for filter <code className="font-mono">{filterId}</code>.
        </p>

        <div className="mt-3 grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
          <div className="rounded-xl border border-line bg-[#f9f9fa] px-3.5 py-2.5">
            <div className="text-[11px] font-bold uppercase tracking-wide text-muted">Total requests ({hours}h)</div>
            <div className="mt-0.5 text-lg font-bold text-[#0f141a]">{formatNumber(totalReqSum)}</div>
          </div>
          <div className="rounded-xl border border-line bg-[#f9f9fa] px-3.5 py-2.5">
            <div className="text-[11px] font-bold uppercase tracking-wide text-muted">Downloaded</div>
            <div className="mt-0.5 text-lg font-bold text-[#0f141a]">{formatBytes(totalDownloaded)}</div>
          </div>
          <div className="rounded-xl border border-line bg-[#f9f9fa] px-3.5 py-2.5">
            <div className="text-[11px] font-bold uppercase tracking-wide text-muted">Uploaded</div>
            <div className="mt-0.5 text-lg font-bold text-[#0f141a]">{formatBytes(totalUploaded)}</div>
          </div>
          <div className="rounded-xl border border-line bg-[#f9f9fa] px-3.5 py-2.5">
            <div className="text-[11px] font-bold uppercase tracking-wide text-muted">4xx / 5xx errors</div>
            <div className="mt-0.5 text-lg font-bold text-[#0f141a]">
              {formatNumber(total4xx)} / {formatNumber(total5xx)}
            </div>
          </div>
          <div className="rounded-xl border border-line bg-[#f9f9fa] px-3.5 py-2.5">
            <div className="text-[11px] font-bold uppercase tracking-wide text-muted">Avg latency</div>
            <div className="mt-0.5 text-lg font-bold text-[#0f141a]">{avgLatencyMs} ms</div>
          </div>
        </div>

        <div className="mt-4 grid gap-4 lg:grid-cols-2">
          <div className="rounded-xl border border-line p-3.5">
            <h3 className="mb-2 text-sm font-bold">All requests &amp; operations</h3>
            <LineChart
              series={[
                { label: "AllRequests", color: CHART_COLORS[0], points: reqPoints.map((p) => ({ t: p.t, v: p.allRequests })) },
                { label: "GetRequests", color: CHART_COLORS[1], points: reqPoints.map((p) => ({ t: p.t, v: p.getRequests })) },
                { label: "PutRequests", color: CHART_COLORS[2], points: reqPoints.map((p) => ({ t: p.t, v: p.putRequests })) },
                { label: "PostRequests", color: "#545b64", points: reqPoints.map((p) => ({ t: p.t, v: p.postRequests })) },
                { label: "DeleteRequests", color: CHART_COLORS[3], points: reqPoints.map((p) => ({ t: p.t, v: p.deleteRequests })) },
                { label: "HeadRequests", color: CHART_COLORS[4], points: reqPoints.map((p) => ({ t: p.t, v: p.headRequests })) },
                { label: "ListRequests", color: CHART_COLORS[5], points: reqPoints.map((p) => ({ t: p.t, v: p.listRequests })) },
              ]}
              integerY
              height={190}
              empty="No request metric points in this time range yet."
            />
          </div>

          <div className="rounded-xl border border-line p-3.5">
            <h3 className="mb-2 text-sm font-bold">Data transfer (Bytes downloaded / uploaded)</h3>
            <LineChart
              series={scaledTransfer.series}
              unit={scaledTransfer.unit}
              integerY={scaledTransfer.unit === " B"}
              height={190}
              empty="No transfer data points in this time range yet."
            />
          </div>

          <div className="rounded-xl border border-line p-3.5">
            <h3 className="mb-2 text-sm font-bold">HTTP errors (4xx / 5xx)</h3>
            <LineChart
              series={[
                { label: "4xxErrors", color: "#ed7100", points: reqPoints.map((p) => ({ t: p.t, v: p.errors4xx })) },
                { label: "5xxErrors", color: "#db0000", points: reqPoints.map((p) => ({ t: p.t, v: p.errors5xx })) },
              ]}
              integerY
              height={190}
              empty="No error metric points in this time range yet."
            />
          </div>

          <div className="rounded-xl border border-line p-3.5">
            <h3 className="mb-2 text-sm font-bold">Latency (ms)</h3>
            <LineChart
              series={[
                { label: "FirstByteLatency", color: CHART_COLORS[0], points: reqPoints.map((p) => ({ t: p.t, v: p.firstByteLatencyMs })) },
                { label: "TotalRequestLatency", color: CHART_COLORS[2], points: reqPoints.map((p) => ({ t: p.t, v: p.totalRequestLatencyMs })) },
              ]}
              unit=" ms"
              height={190}
              empty="No latency metric points in this time range yet."
            />
          </div>
        </div>

        {/* Custom filters table */}
        {bucket.metricsConfigs.length > 0 && (
          <div className="mt-4 border-t border-line pt-4">
            <h3 className="text-sm font-bold">Configured request metrics filters ({bucket.metricsConfigs.length})</h3>
            <div className="mt-2 overflow-x-auto">
              <table className="w-full text-xs sm:text-sm">
                <thead>
                  <tr className="border-b border-line text-left">
                    <th className="py-1.5 pr-4 font-bold">Filter ID</th>
                    <th className="py-1.5 pr-4 font-bold">Prefix</th>
                    <th className="py-1.5 pr-4 font-bold">Tags</th>
                    <th className="py-1.5 pr-4 font-bold">Access Point</th>
                    <th className="py-1.5 text-right font-bold">Action</th>
                  </tr>
                </thead>
                <tbody>
                  {bucket.metricsConfigs.map((cfg) => (
                    <tr key={cfg.id} className="border-b border-line last:border-0">
                      <td className="py-2 pr-4 font-semibold">{cfg.id}</td>
                      <td className="py-2 pr-4 font-mono text-xs">{cfg.filter.prefix || "Whole bucket"}</td>
                      <td className="py-2 pr-4 text-xs">
                        {cfg.filter.tags.map((t) => `${t.key}=${t.value}`).join(", ") || "–"}
                      </td>
                      <td className="py-2 pr-4 font-mono text-xs">{cfg.filter.accessPoint || "–"}</td>
                      <td className="whitespace-nowrap py-2 text-right">
                        <div className="inline-flex items-center gap-2">
                          <button
                            type="button"
                            className={btn}
                            onClick={() => setFilterModal({ open: true, initial: cfg })}
                          >
                            Edit
                          </button>
                          <button
                            type="button"
                            className={btn}
                            onClick={() => deleteFilter(cfg.id)}
                            aria-label={`Delete metrics filter ${cfg.id}`}
                          >
                            <Trash2 size={13} aria-hidden /> Delete
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </Panel>

      {/* Replication metrics (RTC) */}
      <Panel title="Replication metrics" count={rtcMetrics.length > 0 ? `(${rtcMetrics.length})` : undefined}>
        {rtcMetrics.length > 0 ? (
          <div className="mt-2 overflow-x-auto">
            <table className="w-full min-w-[640px] text-sm">
              <thead>
                <tr className="border-b border-[#c6c6cd] text-left">
                  <th className="py-2 pr-4 font-bold">Replication rule ID</th>
                  <th className="py-2 pr-4 font-bold">Completed operations</th>
                  <th className="py-2 pr-4 font-bold">Operations pending</th>
                  <th className="py-2 pr-4 font-bold">Bytes pending</th>
                  <th className="py-2 pr-4 font-bold">Failed operations</th>
                  <th className="py-2 font-bold">Max replication latency</th>
                </tr>
              </thead>
              <tbody>
                {rtcMetrics.map((m) => (
                  <tr key={m.ruleId} className="border-b border-line last:border-0">
                    <td className="py-2 pr-4 font-semibold">{m.ruleId}</td>
                    <td className="py-2 pr-4 font-medium text-[#00802f]">{formatNumber(m.completedOperations)}</td>
                    <td className="py-2 pr-4">{formatNumber(m.operationsPending)}</td>
                    <td className="py-2 pr-4">{formatBytes(m.bytesPending)}</td>
                    <td className={`py-2 pr-4 ${m.failedOperations > 0 ? "font-bold text-[#b80000]" : ""}`}>
                      {formatNumber(m.failedOperations)}
                    </td>
                    <td className="py-2 font-mono text-xs">{formatNumber(m.maxLatencyMs)} ms</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <div
            role="note"
            className="mt-1 flex items-start gap-2.5 rounded-lg border-l-4 border-link bg-[#f0f7ff] px-3.5 py-2.5 text-xs text-[#0f141a]"
          >
            <Info size={15} className="mt-0.5 shrink-0 text-link" aria-hidden />
            <div>
              <p className="font-bold">S3 Replication Time Control (RTC) and replication metrics</p>
              <p className="mt-0.5 leading-relaxed text-[#414d5c]">
                {rtcRules.length > 0
                  ? `${rtcRules.length} enabled replication rule${rtcRules.length === 1 ? "" : "s"} on this bucket (${rtcRules
                      .map((r) => r.id)
                      .join(
                        ", ",
                      )}) have RTC metrics turned on. Replication latency, bytes pending, and operations pending will appear once objects replicate.`
                  : "No enabled replication rules have Replication Time Control (RTC) turned on. Enable RTC on a replication rule in the Management tab to track replication metrics."}
              </p>
            </div>
          </div>
        )}
      </Panel>

      {filterModal && (
        <MetricsFilterModal
          bucket={bucket}
          initial={filterModal.initial}
          onClose={() => setFilterModal(null)}
          onSaved={(id) => {
            setFilterId(id);
            router.refresh();
          }}
        />
      )}
    </div>
  );
}

function MetricsFilterModal({
  bucket,
  initial,
  onClose,
  onSaved,
}: {
  bucket: BucketView;
  initial: MetricsConfig | null;
  onClose: () => void;
  onSaved: (id: string) => void;
}) {
  const [id, setId] = useState(initial?.id ?? "");
  const [prefix, setPrefix] = useState(initial?.filter.prefix ?? "");
  const [tags, setTags] = useState<Tag[]>(initial?.filter.tags.map((t) => ({ ...t })) ?? []);
  const [accessPoint, setAccessPoint] = useState(initial?.filter.accessPoint ?? "");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function save() {
    setError(null);
    const trimmedId = id.trim();
    if (!trimmedId) {
      setError("Enter a filter name.");
      return;
    }
    if (bucket.metricsConfigs.some((c) => c.id === trimmedId && c.id !== initial?.id)) {
      setError(`Filter "${trimmedId}" already exists.`);
      return;
    }
    const nextCfg: MetricsConfig = {
      id: trimmedId,
      filter: {
        prefix: prefix.trim(),
        tags: tags.filter((t) => t.key.trim() !== ""),
        accessPoint: accessPoint.trim() || null,
      },
    };
    const nextConfigs = initial
      ? bucket.metricsConfigs.map((c) => (c.id === initial.id ? nextCfg : c))
      : [...bucket.metricsConfigs, nextCfg];
    setBusy(true);
    const res = await send(`/api/s3/buckets/${encodeURIComponent(bucket.name)}`, "PATCH", {
      op: "metrics",
      configs: nextConfigs,
    } satisfies BucketOp);
    setBusy(false);
    if (!res.ok) {
      setError(res.error ?? "Couldn't save metrics filter.");
      return;
    }
    onSaved(trimmedId);
    onClose();
  }

  return (
    <Modal
      title={initial ? `Edit request metrics filter: ${initial.id}` : "Create request metrics filter"}
      onClose={onClose}
      wide
      footer={
        <>
          <button type="button" className={btn} onClick={onClose}>
            Cancel
          </button>
          <button type="button" className={btnPrimary} disabled={busy} onClick={save}>
            {busy ? "Saving…" : initial ? "Save changes" : "Create filter"}
          </button>
        </>
      }
    >
      <ErrorAlert message={error} />
      <div className="space-y-4">
        <label className="block text-sm font-bold">
          Filter name
          <input
            className={`${field} mt-1 font-normal`}
            value={id}
            placeholder="api-uploads"
            onChange={(e) => setId(e.target.value)}
          />
        </label>
        <label className="block text-sm font-bold">
          Prefix <span className="font-normal italic text-muted">- optional</span>
          <input
            className={`${field} mt-1 font-normal`}
            value={prefix}
            placeholder="uploads/"
            onChange={(e) => setPrefix(e.target.value)}
          />
        </label>
        <label className="block text-sm font-bold">
          Access Point ARN or name <span className="font-normal italic text-muted">- optional</span>
          <input
            className={`${field} mt-1 font-mono text-xs font-normal`}
            value={accessPoint}
            placeholder="my-access-point"
            onChange={(e) => setAccessPoint(e.target.value)}
          />
        </label>
        <div>
          <div className="text-sm font-bold">Object tags - optional</div>
          <div className="mt-1.5">
            <S3TagEditor tags={tags} onChange={setTags} max={10} />
          </div>
        </div>
      </div>
    </Modal>
  );
}
