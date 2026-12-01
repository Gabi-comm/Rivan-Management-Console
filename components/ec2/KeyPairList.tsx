"use client";

import { InfoLink } from "@/components/console/InfoLink";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { AlertTriangle, Info } from "lucide-react";
import type { CreatedKeyPair, KeyPairView } from "@/lib/ec2-types";
import { FilterBar } from "@/components/vpc/VpcDetails";
import { RefreshButton, useLastUpdated } from "@/components/vpc/VpcList";
import { CopyButton, ErrorAlert, KeyValue, Modal, send } from "@/components/vpc/ui";
import { btn, btnPrimary, field } from "@/components/vpc/styles";
import { DropdownMenu } from "./DropdownMenu";
import { CreateKeyPairModal, ImportKeyPairModal } from "./KeyPairModals";
import { dash, when } from "./format";

export function KeyPairList({ keyPairs }: { keyPairs: KeyPairView[] }) {
  const router = useRouter();
  const [query, setQuery] = useState("");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [dialog, setDialog] = useState<"create" | "import" | "delete" | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const updated = useLastUpdated();

  const visible = keyPairs.filter((k) =>
    [k.name, k.id, k.keyType, k.fingerprint, ...k.usedBy]
      .join(" ")
      .toLowerCase()
      .includes(query.toLowerCase()),
  );
  const selected = keyPairs.find((k) => k.id === selectedId) ?? null;

  function onCreated(created: CreatedKeyPair) {
    setSelectedId(created.id);
    setNotice(
      `Downloaded ${created.fileName}. Store the private key safely; Rivan Console doesn't keep a copy.`,
    );
    router.refresh();
  }

  function onImported(imported: { id: string; name: string }) {
    setSelectedId(imported.id);
    setNotice(`Imported public key "${imported.name}".`);
    router.refresh();
  }

  return (
    <>
      {notice && (
        <div
          role="status"
          className="mb-4 flex items-start gap-2 rounded-xl border border-link/40 bg-[#f0f7ff] px-4 py-3 text-sm text-[#0f141a]"
        >
          <Info size={16} className="mt-0.5 shrink-0 text-link" aria-hidden />
          <span>{notice}</span>
        </div>
      )}

      <section className="rounded-2xl border border-line bg-white px-5 py-4 shadow-sm">
        <div className="flex flex-wrap items-start gap-3">
          <h1 className="text-xl font-bold">
            Key pairs{" "}
            <span className="font-normal text-muted">
              ({selected ? 1 : 0}/{visible.length})
            </span>
            <InfoLink topic="key-pairs" />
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
              items={[
                {
                  id: "import",
                  label: "Import key pair",
                  onSelect: () => setDialog("import"),
                },
                {
                  id: "delete",
                  label: "Delete",
                  disabled: !selected,
                  dividerBefore: true,
                  danger: true,
                  onSelect: () => setDialog("delete"),
                },
              ]}
            />
            <button type="button" className={btnPrimary} onClick={() => setDialog("create")}>
              Create key pair
            </button>
          </div>
        </div>

        <div className="mt-3">
          <FilterBar value={query} onChange={setQuery} placeholder="Filter key pairs" />
        </div>

        <div className="mt-2 overflow-x-auto">
          <table className="w-full min-w-[900px] text-sm">
            <thead>
              <tr className="border-b border-[#c6c6cd] text-left">
                <th className="w-10" aria-label="Select" />
                {["Name", "Type", "Created", "Fingerprint", "ID", "Used by"].map((h) => (
                  <th key={h} className="whitespace-nowrap px-3 py-2 font-bold">
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {visible.map((k) => {
                const on = k.id === selectedId;
                return (
                  <tr
                    key={k.id}
                    onClick={() => setSelectedId(on ? null : k.id)}
                    className={`cursor-pointer border-b border-line ${
                      on
                        ? "bg-[#f0f7ff] outline outline-2 -outline-offset-2 outline-link"
                        : "hover:bg-[#f9f9fa]"
                    }`}
                  >
                    <td className="pl-3">
                      <input
                        type="radio"
                        name="selected-key-pair"
                        checked={on}
                        onChange={() => setSelectedId(k.id)}
                        onClick={(e) => e.stopPropagation()}
                        aria-label={`Select ${k.name}`}
                      />
                    </td>
                    <td className="whitespace-nowrap px-3 py-2 font-medium">{k.name}</td>
                    <td className="whitespace-nowrap px-3 py-2 uppercase">{k.keyType}</td>
                    <td className="whitespace-nowrap px-3 py-2">{when(k.createdAt)}</td>
                    <td className="whitespace-nowrap px-3 py-2 font-mono text-xs">{k.fingerprint}</td>
                    <td className="whitespace-nowrap px-3 py-2 font-mono text-xs">{k.id}</td>
                    <td className="whitespace-nowrap px-3 py-2">
                      {k.usedBy.length > 0 ? (
                        <span className="inline-flex flex-wrap gap-1.5">
                          {k.usedBy.map((instId) => (
                            <Link
                              key={instId}
                              href={`/console/ec2/instances/${instId}`}
                              onClick={(e) => e.stopPropagation()}
                              className="font-mono text-xs text-link underline decoration-1 underline-offset-2"
                            >
                              {instId}
                            </Link>
                          ))}
                        </span>
                      ) : (
                        dash
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>

          {visible.length === 0 && (
            <div className="py-8 text-center text-sm">
              <p className="font-bold">No key pairs found in this Region</p>
              {!query && (
                <div className="mt-3 flex justify-center gap-2">
                  <button type="button" className={btn} onClick={() => setDialog("import")}>
                    Import key pair
                  </button>
                  <button type="button" className={btnPrimary} onClick={() => setDialog("create")}>
                    Create key pair
                  </button>
                </div>
              )}
            </div>
          )}
        </div>
      </section>

      {selected && (
        <section className="mt-4 rounded-2xl border border-line bg-white px-5 py-4 shadow-sm">
          <h2 className="text-lg font-bold">
            {selected.name}{" "}
            <span className="font-mono text-sm font-normal text-muted">({selected.id})</span>
          </h2>
          <div className="mt-3 grid gap-x-6 gap-y-3 sm:grid-cols-2 lg:grid-cols-3">
            <KeyValue label="Key pair ID">
              <span className="inline-flex items-center gap-1.5 font-mono text-xs">
                <CopyButton value={selected.id} label="" />
                {selected.id}
              </span>
            </KeyValue>
            <KeyValue label="Key type">
              {selected.keyType.toUpperCase()} {selected.imported ? "(imported)" : "(generated)"}
            </KeyValue>
            <KeyValue label="Created">{when(selected.createdAt)}</KeyValue>
            <KeyValue label="Fingerprint">
              <span className="inline-flex items-center gap-1.5 break-all font-mono text-xs">
                <CopyButton value={selected.fingerprint} label="" />
                {selected.fingerprint}
              </span>
            </KeyValue>
            <KeyValue label="Used by">
              {selected.usedBy.length ? `${selected.usedBy.length} active instance(s)` : "Not in use"}
            </KeyValue>
          </div>
          {selected.publicKey && (
            <div className="mt-4">
              <div className="flex items-center justify-between text-sm font-bold text-[#414d5c]">
                <span>Public key</span>
                <CopyButton value={selected.publicKey} label="Copy public key" />
              </div>
              <pre className="mt-1 max-h-32 overflow-auto rounded-lg bg-[#f9f9fa] p-2.5 font-mono text-xs text-[#0f141a]">
                {selected.publicKey}
              </pre>
            </div>
          )}
        </section>
      )}

      {dialog === "create" && (
        <CreateKeyPairModal onClose={() => setDialog(null)} onCreated={onCreated} />
      )}
      {dialog === "import" && (
        <ImportKeyPairModal onClose={() => setDialog(null)} onImported={onImported} />
      )}
      {dialog === "delete" && selected && (
        <DeleteKeyPairModal
          keyPair={selected}
          onClose={() => setDialog(null)}
          onDeleted={() => {
            setSelectedId(null);
            router.refresh();
          }}
        />
      )}
    </>
  );
}

function DeleteKeyPairModal({
  keyPair,
  onClose,
  onDeleted,
}: {
  keyPair: KeyPairView;
  onClose: () => void;
  onDeleted: () => void;
}) {
  const [confirm, setConfirm] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function remove() {
    setBusy(true);
    setError(null);
    const res = await send(`/api/ec2/key-pairs/${keyPair.id}`, "DELETE");
    setBusy(false);
    if (!res.ok) {
      setError(res.error ?? "Couldn't delete key pair.");
      return;
    }
    onClose();
    onDeleted();
  }

  return (
    <Modal
      title="Delete key pair"
      onClose={onClose}
      footer={
        <>
          <button type="button" className={btn} onClick={onClose}>
            Cancel
          </button>
          <button
            type="button"
            className={btnPrimary}
            disabled={busy || confirm !== "delete"}
            onClick={remove}
          >
            {busy ? "Deleting…" : "Delete"}
          </button>
        </>
      }
    >
      <ErrorAlert message={error} />
      <p className="text-sm">
        Delete key pair <b>{keyPair.name}</b> (<span className="font-mono text-xs">{keyPair.id}</span>)? This action cannot be undone.
      </p>

      {keyPair.usedBy.length > 0 && (
        <div className="mt-3 flex items-start gap-2 rounded-lg border border-[#d4a017] bg-[#fffce9] p-3 text-xs text-[#7a5b00]">
          <AlertTriangle size={15} className="mt-0.5 shrink-0" aria-hidden />
          <span>
            This key pair is used by {keyPair.usedBy.length} active instance
            {keyPair.usedBy.length === 1 ? "" : "s"} ({keyPair.usedBy.join(", ")}). Existing instances will keep working with the key already installed on them, but you won&apos;t be able to select this key pair for new launches.
          </span>
        </div>
      )}

      <label className="mt-4 block text-sm">
        To confirm deletion, type <b>delete</b>
        <input
          className={`${field} mt-1`}
          value={confirm}
          onChange={(e) => setConfirm(e.target.value)}
          placeholder="delete"
        />
      </label>
    </Modal>
  );
}
