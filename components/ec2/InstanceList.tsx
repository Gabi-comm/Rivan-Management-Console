"use client";

import { InfoLink } from "@/components/console/InfoLink";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { ChevronDown, ChevronUp, Settings } from "lucide-react";
import { TRANSITIONAL_STATES } from "@/lib/ec2-catalog";
import type { Ec2LaunchOptions, InstanceView } from "@/lib/ec2-types";
import { FilterBar } from "@/components/vpc/VpcDetails";
import { RefreshButton, useLastUpdated } from "@/components/vpc/VpcList";
import { btnPrimary } from "@/components/vpc/styles";
import { InstanceControls } from "./InstanceControls";
import { InstanceDetails } from "./InstanceDetails";
import { InstanceStateBadge } from "./InstanceStateBadge";
import { dash, when } from "./format";

export function InstanceList({
  instances,
  securityGroups,
  region,
}: {
  instances: InstanceView[];
  securityGroups: Ec2LaunchOptions["securityGroups"];
  region: string;
}) {
  const router = useRouter();
  const [query, setQuery] = useState("");
  const [selectedIds, setSelectedIds] = useState<string[]>(() =>
    instances.length === 1 ? [instances[0].id] : [],
  );
  const [paneOpen, setPaneOpen] = useState(true);
  const selectAllRef = useRef<HTMLInputElement>(null);
  const updated = useLastUpdated();

  // Auto-refresh while any listed instance is transitioning (pending / stopping / shutting-down).
  const hasTransitional = instances.some((i) => TRANSITIONAL_STATES.includes(i.state));
  useEffect(() => {
    if (!hasTransitional) return;
    const timer = setInterval(() => {
      router.refresh();
    }, 2500);
    return () => clearInterval(timer);
  }, [hasTransitional, router]);

  const rows = instances.filter((inst) =>
    [
      inst.name,
      inst.id,
      inst.state,
      inst.instanceType,
      inst.az,
      inst.publicIp ?? "",
      inst.privateIp,
      inst.keyName ?? "",
      inst.platform,
      ...inst.securityGroups.map((g) => `${g.name} ${g.id}`),
      ...inst.tags.map((t) => `${t.key}:${t.value}`),
    ]
      .join(" ")
      .toLowerCase()
      .includes(query.toLowerCase()),
  );

  const selectedInstances = instances.filter((i) => selectedIds.includes(i.id));
  const selectedSingle = selectedInstances.length === 1 ? selectedInstances[0] : null;
  const visibleSelectedCount = rows.filter((r) => selectedIds.includes(r.id)).length;
  const allVisibleSelected = rows.length > 0 && visibleSelectedCount === rows.length;
  const someVisibleSelected = visibleSelectedCount > 0 && !allVisibleSelected;

  useEffect(() => {
    if (selectAllRef.current) {
      selectAllRef.current.indeterminate = someVisibleSelected;
    }
  }, [someVisibleSelected]);

  function toggleOne(id: string) {
    setSelectedIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
    setPaneOpen(true);
  }

  function toggleAllVisible() {
    if (allVisibleSelected) {
      const visibleIds = new Set(rows.map((r) => r.id));
      setSelectedIds((prev) => prev.filter((id) => !visibleIds.has(id)));
    } else {
      setSelectedIds((prev) => [...new Set([...prev, ...rows.map((r) => r.id)])]);
    }
  }

  const columns: [string, (i: InstanceView) => ReactNode][] = [
    ["Name", (i) => i.name || dash],
    [
      "Instance ID",
      (i) => (
        <Link
          href={`/console/ec2/instances/${i.id}`}
          onClick={(e) => e.stopPropagation()}
          className="font-mono text-xs underline decoration-1 underline-offset-2 hover:text-link"
        >
          {i.id}
        </Link>
      ),
    ],
    ["Instance state", (i) => <InstanceStateBadge state={i.state} />],
    ["Instance type", (i) => i.instanceType],
    ["Availability Zone", (i) => i.az],
    ["Public IPv4 address", (i) => (i.publicIp ? <span className="font-mono text-xs">{i.publicIp}</span> : dash)],
    ["Private IPv4 address", (i) => <span className="font-mono text-xs">{i.privateIp}</span>],
    ["Key name", (i) => i.keyName || dash],
    [
      "Security group name(s)",
      (i) => (i.securityGroups.length ? i.securityGroups.map((g) => g.name).join(", ") : dash),
    ],
    ["Launch time", (i) => when(i.launchTime)],
    ["Platform", (i) => i.platform],
  ];

  return (
    <div>
      <div className="px-4 sm:px-6">
        <section className="rounded-2xl border border-line bg-white px-5 py-4 shadow-sm">
          <div className="flex flex-wrap items-start gap-3">
            <h1 className="text-xl font-bold">
              Instances{" "}
              <span className="font-normal text-muted">
                ({selectedInstances.length}/{rows.length})
              </span>
              <InfoLink topic="instances" />
            </h1>
            <div className="ml-auto flex flex-wrap items-center gap-2">
              <span className="text-right text-xs leading-tight text-muted">
                Last updated
                <br />
                {updated.label}
              </span>
              <RefreshButton onRefresh={updated.touch} />
              <InstanceControls
                selected={selectedInstances}
                securityGroups={securityGroups}
                region={region}
              />
              <Link href="/console/ec2/instances/launch" className={btnPrimary}>
                Launch instances
              </Link>
            </div>
          </div>

          <div className="mt-3">
            <FilterBar value={query} onChange={setQuery} placeholder="Find instance by attribute or tag" />
          </div>

          <div className="mt-2 overflow-x-auto">
            <table className="w-full min-w-[1250px] text-sm">
              <thead>
                <tr className="border-b border-[#c6c6cd] text-left">
                  <th className="w-10 py-2 pl-3">
                    <input
                      ref={selectAllRef}
                      type="checkbox"
                      checked={allVisibleSelected}
                      disabled={rows.length === 0}
                      onChange={toggleAllVisible}
                      aria-label="Select all instances"
                    />
                  </th>
                  {columns.map(([header]) => (
                    <th
                      key={header}
                      className="whitespace-nowrap border-l border-line px-3 py-2 font-bold first:border-0"
                    >
                      {header}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {rows.map((inst) => {
                  const on = selectedIds.includes(inst.id);
                  return (
                    <tr
                      key={inst.id}
                      onClick={() => toggleOne(inst.id)}
                      className={`cursor-pointer border-b border-line ${
                        on
                          ? "bg-[#f0f7ff] outline outline-2 -outline-offset-2 outline-link"
                          : "hover:bg-[#f9f9fa]"
                      }`}
                    >
                      <td className="py-2 pl-3">
                        <input
                          type="checkbox"
                          checked={on}
                          onChange={() => toggleOne(inst.id)}
                          onClick={(e) => e.stopPropagation()}
                          aria-label={`Select ${inst.id}`}
                        />
                      </td>
                      {columns.map(([header, cell]) => (
                        <td key={header} className="whitespace-nowrap px-3 py-2">
                          {cell(inst)}
                        </td>
                      ))}
                    </tr>
                  );
                })}
              </tbody>
            </table>

            {rows.length === 0 && (
              <div className="py-10 text-center text-sm">
                <p className="font-bold">
                  {instances.length === 0
                    ? "No instances found in this Region"
                    : "No matching instances"}
                </p>
                <p className="mt-1 text-muted">
                  {instances.length === 0
                    ? "Launch a virtual server in your VPC to get started."
                    : "Try clearing or adjusting your filter."}
                </p>
                {instances.length === 0 && (
                  <Link href="/console/ec2/instances/launch" className={`${btnPrimary} mt-4`}>
                    Launch instances
                  </Link>
                )}
              </div>
            )}
          </div>
        </section>
      </div>

      {/* Bottom split-pane details */}
      <div className="mt-6 border-t border-[#c6c6cd] bg-console px-4 pb-6 pt-4 sm:px-6">
        {selectedSingle ? (
          <>
            <div className="flex items-center gap-3">
              <h2 className="min-w-0 truncate text-lg font-bold">
                {selectedSingle.id}
                {selectedSingle.name && ` (${selectedSingle.name})`}
              </h2>
              <Settings size={17} className="ml-auto shrink-0" aria-hidden />
              <button
                type="button"
                onClick={() => setPaneOpen((o) => !o)}
                aria-label={paneOpen ? "Collapse details" : "Expand details"}
                aria-expanded={paneOpen}
                className="rounded p-1 hover:bg-black/5"
              >
                {paneOpen ? <ChevronDown size={18} /> : <ChevronUp size={18} />}
              </button>
            </div>
            {paneOpen && (
              <div className="mt-3">
                <InstanceDetails key={selectedSingle.id} instance={selectedSingle} />
              </div>
            )}
          </>
        ) : selectedInstances.length > 1 ? (
          <p className="py-6 text-center text-base font-bold text-[#414d5c]">
            {selectedInstances.length} instances selected. Select a single instance to view its details.
          </p>
        ) : (
          <p className="py-6 text-center text-lg font-bold text-[#414d5c]">Select an instance above</p>
        )}
      </div>
    </div>
  );
}
