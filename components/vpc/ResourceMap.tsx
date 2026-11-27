"use client";

import { useCallback, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { GraphNode, ResourceGraph } from "@/lib/vpc-graph";

type Edge = { from: string; to: string };
type Path = Edge & { d: string };

/**
 * VPC → Subnets → Route tables → Network connections, with elbow connector lines
 * measured from the rendered boxes. Hover a box to trace its traffic path.
 */
export function ResourceMap({
  graph,
  showDetails,
  compact,
}: {
  graph: ResourceGraph;
  showDetails: boolean;
  compact?: boolean; // narrower preview inside the Create VPC form
}) {
  const wrap = useRef<HTMLDivElement>(null);
  const nodes = useRef(new Map<string, HTMLElement>());
  const [paths, setPaths] = useState<Path[]>([]);
  const [size, setSize] = useState({ w: 0, h: 0 });
  const [hover, setHover] = useState<string | null>(null);

  const edges = useMemo<Edge[]>(() => {
    const out: Edge[] = [];
    for (const rt of graph.routeTables) {
      for (const s of rt.subnetIds) out.push({ from: s, to: rt.id });
      for (const t of rt.targetIds) out.push({ from: rt.id, to: t });
    }
    return out;
  }, [graph]);

  const measure = useCallback(() => {
    const box = wrap.current;
    if (!box) return;
    const origin = box.getBoundingClientRect();
    const next: Path[] = [];
    for (const e of edges) {
      const a = nodes.current.get(e.from)?.getBoundingClientRect();
      const b = nodes.current.get(e.to)?.getBoundingClientRect();
      if (!a || !b) continue;
      const x1 = a.right - origin.left;
      const y1 = a.top + a.height / 2 - origin.top;
      const x2 = b.left - origin.left;
      const y2 = b.top + b.height / 2 - origin.top;
      const mx = (x1 + x2) / 2;
      const dy = y2 - y1;
      const r = Math.min(10, Math.abs(dy) / 2, (x2 - x1) / 4);
      const sign = dy > 0 ? 1 : -1;
      const d =
        Math.abs(dy) < 1
          ? `M${x1},${y1} H${x2}`
          : `M${x1},${y1} H${mx - r} Q${mx},${y1} ${mx},${y1 + sign * r} V${y2 - sign * r} Q${mx},${y2} ${mx + r},${y2} H${x2}`;
      next.push({ ...e, d });
    }
    setPaths(next);
    setSize({ w: box.scrollWidth, h: box.scrollHeight });
  }, [edges]);

  useLayoutEffect(() => {
    measure();
    const ro = new ResizeObserver(measure);
    if (wrap.current) ro.observe(wrap.current);
    return () => ro.disconnect();
  }, [measure, showDetails, graph]);

  // Everything on the hovered box's traffic path, both directions.
  const lit = useMemo(() => {
    if (!hover) return null;
    const set = new Set([hover]);
    const walk = (id: string, dir: "fwd" | "back") => {
      for (const e of edges) {
        const [src, dst] = dir === "fwd" ? [e.from, e.to] : [e.to, e.from];
        if (src === id && !set.has(dst)) {
          set.add(dst);
          walk(dst, dir);
        }
      }
    };
    walk(hover, "fwd");
    walk(hover, "back");
    return set;
  }, [hover, edges]);

  const ref = (id: string) => (el: HTMLElement | null) => {
    if (el) nodes.current.set(id, el);
    else nodes.current.delete(id);
  };

  const nodeProps = (id: string) => ({
    ref: ref(id),
    onMouseEnter: () => setHover(id),
    onMouseLeave: () => setHover(null),
    onFocus: () => setHover(id),
    onBlur: () => setHover(null),
    tabIndex: 0,
    state: (lit ? (lit.has(id) ? "on" : "dim") : "idle") as "on" | "dim" | "idle",
  });

  const azs = [...new Set(graph.subnets.map((s) => s.az))];
  const gap = compact ? "gap-5" : "gap-10";

  return (
    <div className="overflow-x-auto">
      <div
        ref={wrap}
        className={`relative grid ${gap} ${compact ? "min-w-[680px] grid-cols-4" : "min-w-[1100px] grid-cols-4"} items-start`}
      >
        <svg className="pointer-events-none absolute left-0 top-0" width={size.w} height={size.h} aria-hidden>
          {paths.map((p) => {
            const on = lit && lit.has(p.from) && lit.has(p.to);
            return (
              <path
                key={`${p.from}-${p.to}`}
                d={p.d}
                fill="none"
                stroke={on ? "#0972d3" : "#8c8c94"}
                strokeWidth={on ? 2.5 : 2}
                opacity={lit && !on ? 0.35 : 1}
              />
            );
          })}
        </svg>

        <Column compact={compact} title="VPC" subtitle="Your Rivan virtual network">
          <Box node={graph.vpc} showDetails={showDetails} {...nodeProps(graph.vpc.id)} />
        </Column>

        <Column compact={compact} title="Subnets" count={graph.subnets.length} subtitle="Subnets within this VPC">
          {azs.length === 0 && <Empty>No subnets</Empty>}
          {azs.map((az) => (
            <div key={az} className="mb-2">
              <div className="mb-1.5 px-3 text-sm font-bold">{az}</div>
              <div className="space-y-2">
                {graph.subnets
                  .filter((s) => s.az === az)
                  .map((s) => (
                    <Box
                      key={s.id}
                      node={s}
                      showDetails={showDetails}
                      badge={
                        <span
                          className={`grid h-[18px] w-[18px] shrink-0 place-items-center text-[10px] font-bold text-white ${
                            s.public ? "rounded-full bg-[#1d8102]" : "rounded-[3px] bg-[#0972d3]"
                          }`}
                          title={s.public ? "Public subnet" : "Private subnet"}
                        >
                          {s.badge}
                        </span>
                      }
                      {...nodeProps(s.id)}
                    />
                  ))}
              </div>
            </div>
          ))}
        </Column>

        <Column compact={compact} title="Route tables" count={graph.routeTables.length} subtitle="Route network traffic to resources">
          {graph.routeTables.length === 0 && <Empty>No route tables</Empty>}
          <div className="space-y-2">
            {graph.routeTables.map((r) => (
              <Box key={r.id} node={r} showDetails={showDetails} {...nodeProps(r.id)} />
            ))}
          </div>
        </Column>

        <Column compact={compact} title="Network Connections" count={graph.connections.length} subtitle="Connections to other networks">
          {graph.connections.length === 0 && <Empty>No network connections</Empty>}
          <div className="space-y-2">
            {graph.connections.map((c) => (
              <Box key={c.id} node={c} showDetails={showDetails} {...nodeProps(c.id)} />
            ))}
          </div>
        </Column>
      </div>
    </div>
  );
}

function Column({
  title,
  count,
  subtitle,
  children,
  compact,
}: {
  compact?: boolean;
  title: string;
  count?: number;
  subtitle: string;
  children: ReactNode;
}) {
  return (
    <div className={`rounded-sm border border-[#e9ebed] bg-white ${compact ? "px-3 py-4" : "p-5"}`}>
      <h3 className={`${compact ? "text-base" : "text-lg"} font-bold`}>
        {title}
        {count !== undefined && <span className="font-normal"> ({count})</span>}
      </h3>
      <p className="mb-4 mt-1 text-[13px]">{subtitle}</p>
      {children}
    </div>
  );
}

function Empty({ children }: { children: ReactNode }) {
  return <p className="rounded border border-dashed border-[#c6c6cd] px-3 py-2 text-[13px] text-muted">{children}</p>;
}

function Box({
  node,
  showDetails,
  badge,
  state,
  ref,
  ...events
}: {
  node: GraphNode;
  showDetails: boolean;
  badge?: ReactNode;
  state: "on" | "dim" | "idle";
  ref: (el: HTMLElement | null) => void;
  onMouseEnter: () => void;
  onMouseLeave: () => void;
  onFocus: () => void;
  onBlur: () => void;
  tabIndex: number;
}) {
  return (
    <div className={`transition-opacity ${state === "dim" ? "opacity-45" : ""}`}>
      <div
        ref={ref}
        {...events}
        className={`flex cursor-default items-center gap-3 rounded-[3px] border bg-white px-3 py-[5px] text-[13px] outline-none ${
          state === "on" ? "border-link bg-[#f0f7ff] ring-1 ring-link" : "border-[#8c8c94]"
        }`}
      >
        {badge}
        <span className="truncate" title={node.label}>
          {node.label}
        </span>
      </div>
      {showDetails && node.details.length > 0 && (
        <div className="mb-1 mt-1 px-3 text-xs leading-[1.35] text-[#414d5c]">
          {node.details.map((d, i) => (
            <div key={i}>{d}</div>
          ))}
        </div>
      )}
    </div>
  );
}
