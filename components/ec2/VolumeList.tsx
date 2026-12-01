"use client";

import { InfoLink } from "@/components/console/InfoLink";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import type { VolumeView } from "@/lib/ec2-types";
import { FilterBar } from "@/components/vpc/VpcDetails";
import { RefreshButton, useLastUpdated } from "@/components/vpc/VpcList";
import { ErrorAlert, KeyValue, Modal, send } from "@/components/vpc/ui";
import { btn, btnPrimary } from "@/components/vpc/styles";
import { DropdownMenu } from "./DropdownMenu";
import { VolumeStateBadge } from "./InstanceStateBadge";
import { dash, formatHourly, when } from "./format";

export function VolumeList({ volumes }: { volumes: VolumeView[] }) {
  const router = useRouter();
  const [query, setQuery] = useState("");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [deleting, setDeleting] = useState(false);
  const updated = useLastUpdated();

  const visible = volumes.filter((v) =>
    [v.name, v.id, v.type, v.state, v.az, v.attachedTo ?? "", v.device ?? ""]
      .join(" ")
      .toLowerCase()
      .includes(query.toLowerCase()),
  );
  const selected = volumes.find((v) => v.id === selectedId) ?? null;
  const canDelete = !!selected && selected.state === "available";

  return (
    <>
      <section className="rounded-2xl border border-line bg-white px-5 py-4 shadow-sm">
        <div className="flex flex-wrap items-start gap-3">
          <h1 className="text-xl font-bold">
            Volumes{" "}
            <span className="font-normal text-muted">
              ({selected ? 1 : 0}/{visible.length})
            </span>
            <InfoLink topic="volumes" />
          </h1>
          <div className="ml-auto flex flex-wrap items-center gap-2">
            <span className="text-right text-xs leading-tight text-muted">
              Last updated
              <br />
              {updated.label}
            </span>
            <RefreshButton onRefresh={updated.touch} />
            <DropdownMenu
              label="Actions"
              widthClass="w-52"
              footerHint={
                !selected
                  ? "Select a volume first."
                  : selected.state !== "available"
                    ? "Only available (unattached) volumes can be deleted."
                    : undefined
              }
              items={[
                {
                  id: "delete",
                  label: "Delete volume",
                  disabled: !canDelete,
                  danger: true,
                  onSelect: () => setDeleting(true),
                },
              ]}
            />
          </div>
        </div>

        <div className="mt-3">
          <FilterBar value={query} onChange={setQuery} placeholder="Filter volumes" />
        </div>

        <div className="mt-2 overflow-x-auto">
          <table className="w-full min-w-[1250px] text-sm">
            <thead>
              <tr className="border-b border-[#c6c6cd] text-left">
                <th className="w-10" aria-label="Select" />
                {[
                  "Name",
                  "Volume ID",
                  "Type",
                  "Size",
                  "IOPS",
                  "Throughput",
                  "Volume state",
                  "Availability Zone",
                  "Attached resource",
                  "Delete on termination",
                  "Created",
                  "Cost per hour",
                ].map((h) => (
                  <th key={h} className="whitespace-nowrap px-3 py-2 font-bold">
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {visible.map((v) => {
                const on = v.id === selectedId;
                return (
                  <tr
                    key={v.id}
                    onClick={() => setSelectedId(on ? null : v.id)}
                    className={`cursor-pointer border-b border-line ${
                      on
                        ? "bg-[#f0f7ff] outline outline-2 -outline-offset-2 outline-link"
                        : "hover:bg-[#f9f9fa]"
                    }`}
                  >
                    <td className="pl-3">
                      <input
                        type="radio"
                        name="selected-volume"
                        checked={on}
                        onChange={() => setSelectedId(v.id)}
                        onClick={(e) => e.stopPropagation()}
                        aria-label={`Select ${v.id}`}
                      />
                    </td>
                    <td className="whitespace-nowrap px-3 py-2">{v.name || dash}</td>
                    <td className="whitespace-nowrap px-3 py-2 font-mono text-xs">{v.id}</td>
                    <td className="whitespace-nowrap px-3 py-2">{v.type}</td>
                    <td className="whitespace-nowrap px-3 py-2">{v.sizeGiB} GiB</td>
                    <td className="whitespace-nowrap px-3 py-2">{v.iops}</td>
                    <td className="whitespace-nowrap px-3 py-2">{v.throughput}</td>
                    <td className="whitespace-nowrap px-3 py-2">
                      <VolumeStateBadge state={v.state} />
                    </td>
                    <td className="whitespace-nowrap px-3 py-2">{v.az}</td>
                    <td className="whitespace-nowrap px-3 py-2">
                      {v.attachedTo ? (
                        <span>
                          <Link
                            href={`/console/ec2/instances/${v.attachedTo}`}
                            onClick={(e) => e.stopPropagation()}
                            className="font-mono text-xs text-link underline decoration-1 underline-offset-2"
                          >
                            {v.attachedTo}
                          </Link>
                          {v.device && <span className="text-muted"> ({v.device})</span>}
                        </span>
                      ) : (
                        dash
                      )}
                    </td>
                    <td className="whitespace-nowrap px-3 py-2">
                      {v.deleteOnTermination ? "Yes" : "No"}
                    </td>
                    <td className="whitespace-nowrap px-3 py-2">{when(v.createdAt)}</td>
                    <td className="whitespace-nowrap px-3 py-2">{formatHourly(v.hourlyRate)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>

          {visible.length === 0 && (
            <div className="py-8 text-center text-sm">
              <p className="font-bold">No volumes found in this Region</p>
              <p className="mt-1 text-muted">
                EBS root volumes are created automatically when you launch EC2 instances.
              </p>
            </div>
          )}
        </div>
      </section>

      {deleting && selected && (
        <DeleteVolumeModal
          volume={selected}
          onClose={() => setDeleting(false)}
          onDeleted={() => {
            setSelectedId(null);
            router.refresh();
          }}
        />
      )}
    </>
  );
}

function DeleteVolumeModal({
  volume,
  onClose,
  onDeleted,
}: {
  volume: VolumeView;
  onClose: () => void;
  onDeleted: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function confirm() {
    setBusy(true);
    setError(null);
    const res = await send(`/api/ec2/volumes/${volume.id}`, "DELETE");
    setBusy(false);
    if (!res.ok) {
      setError(res.error ?? "Couldn't delete volume.");
      return;
    }
    onClose();
    onDeleted();
  }

  return (
    <Modal
      title="Delete volume"
      onClose={onClose}
      footer={
        <>
          <button type="button" className={btn} onClick={onClose}>
            Cancel
          </button>
          <button type="button" className={btnPrimary} disabled={busy} onClick={confirm}>
            {busy ? "Deleting…" : "Delete"}
          </button>
        </>
      }
    >
      <ErrorAlert message={error} />
      <p className="text-sm text-[#414d5c]">
        Are you sure you want to permanently delete this volume? This action cannot be undone and stops hourly EBS billing for it.
      </p>
      <div className="mt-4 grid gap-3 rounded-xl border border-line bg-[#f9f9fa] p-3 sm:grid-cols-3">
        <KeyValue label="Volume ID">
          <span className="font-mono text-xs">{volume.id}</span>
        </KeyValue>
        <KeyValue label="Size & Type">
          {volume.sizeGiB} GiB ({volume.type})
        </KeyValue>
        <KeyValue label="Availability Zone">{volume.az}</KeyValue>
      </div>
    </Modal>
  );
}
