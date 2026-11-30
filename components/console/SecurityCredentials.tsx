"use client";

import { useCallback, useEffect, useState } from "react";
import { AlertTriangle, CheckCircle2, Download, MinusCircle } from "lucide-react";
import { CopyButton, ErrorAlert, KeyValue, Modal, Panel, send } from "@/components/vpc/ui";
import { btn, btnPrimary, field } from "@/components/vpc/styles";
import type { AccessKeyView, CreatedAccessKey } from "@/lib/access-keys";

const when = (ms: number) => new Date(ms).toISOString().slice(0, 19).replace("T", " ") + " UTC";

function ago(ms: number) {
  const s = Math.max(0, Math.round((Date.now() - ms) / 1000));
  if (s < 60) return `${s} seconds ago`;
  if (s < 3600) return `${Math.round(s / 60)} minutes ago`;
  if (s < 86400) return `${Math.round(s / 3600)} hours ago`;
  return `${Math.round(s / 86400)} days ago`;
}

function downloadCsv(key: CreatedAccessKey) {
  const csv = `Access key ID,Secret access key\n${key.accessKeyId},${key.secretAccessKey}\n`;
  const url = URL.createObjectURL(new Blob([csv], { type: "text/csv" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = "rootkey.csv";
  a.click();
  URL.revokeObjectURL(url);
}

export function SecurityCredentials({
  accountId,
  region,
  endpoint,
}: {
  accountId: string;
  region: string;
  endpoint: string;
}) {
  const [keys, setKeys] = useState<AccessKeyView[] | null>(null);
  const [max, setMax] = useState(2);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [reload, setReload] = useState(0);
  const [acknowledge, setAcknowledge] = useState<boolean | null>(null);
  const [created, setCreated] = useState<CreatedAccessKey | null>(null);
  const [revealed, setRevealed] = useState(false);
  const [pending, setPending] = useState<{ key: AccessKeyView; action: "Active" | "Inactive" | "delete" } | null>(
    null,
  );
  const [confirmId, setConfirmId] = useState("");

  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const res = await fetch("/api/iam/access-keys", { cache: "no-store" });
        const data = (await res.json().catch(() => null)) as { keys?: AccessKeyView[]; max?: number; error?: string };
        if (!active) return;
        if (!res.ok || !data?.keys) return setError(data?.error ?? "Couldn't load access keys.");
        setKeys(data.keys);
        setMax(data.max ?? 2);
      } catch {
        if (active) setError("Network error while loading access keys.");
      }
    })();
    return () => {
      active = false;
    };
  }, [reload]);

  const refresh = useCallback(() => setReload((n) => n + 1), []);

  async function create() {
    setBusy(true);
    setError(null);
    const res = await send("/api/iam/access-keys", "POST");
    setBusy(false);
    setAcknowledge(null);
    if (!res.ok) return setError(res.error ?? "Couldn't create the access key.");
    setCreated(res as unknown as CreatedAccessKey);
    setRevealed(false);
    refresh();
  }

  async function apply() {
    if (!pending) return;
    setBusy(true);
    setError(null);
    const url = `/api/iam/access-keys/${encodeURIComponent(pending.key.accessKeyId)}`;
    const res =
      pending.action === "delete" ? await send(url, "DELETE") : await send(url, "PATCH", { status: pending.action });
    setBusy(false);
    setPending(null);
    setConfirmId("");
    if (!res.ok) setError(res.error ?? "Couldn't update the access key.");
    refresh();
  }

  const full = (keys?.length ?? 0) >= max;

  return (
    <div className="max-w-5xl space-y-5 px-4 pb-10 pt-3 sm:px-6">
      <div>
        <h1 className="text-2xl font-bold">My security credentials</h1>
        <p className="mt-1 text-sm text-[#414d5c]">
          Root user for account {accountId}. Access keys sign programmatic requests (AWS CLI, SDKs) to the Rivan S3
          endpoint.
        </p>
      </div>

      <ErrorAlert message={error} />

      <Panel
        title="Access keys"
        count={keys ? `(${keys.length})` : undefined}
        actions={
          <button type="button" className={btn} disabled={!keys || full || busy} onClick={() => setAcknowledge(false)}>
            Create access key
          </button>
        }
      >
        <p className="text-sm text-[#414d5c]">
          You can have at most {max} access keys (active or inactive) at a time. As a best practice, avoid long-term
          root access keys and rotate them regularly.
        </p>
        <div className="mt-3 overflow-x-auto">
          <table className="w-full min-w-[640px] text-left text-sm">
            <thead className="border-b border-line text-[#414d5c]">
              <tr>
                <th className="py-2 pr-3 font-bold">Access key ID</th>
                <th className="py-2 pr-3 font-bold">Created</th>
                <th className="py-2 pr-3 font-bold">Last used</th>
                <th className="py-2 pr-3 font-bold">Status</th>
                <th className="py-2 font-bold">Actions</th>
              </tr>
            </thead>
            <tbody>
              {keys === null ? (
                <tr>
                  <td colSpan={5} className="py-6 text-center text-muted">
                    Loading access keys…
                  </td>
                </tr>
              ) : keys.length === 0 ? (
                <tr>
                  <td colSpan={5} className="py-6 text-center text-muted">
                    No access keys. Create one to use the AWS CLI with Rivan S3.
                  </td>
                </tr>
              ) : (
                keys.map((k) => (
                  <tr key={k.accessKeyId} className="border-b border-line last:border-0">
                    <td className="py-2 pr-3 font-mono text-xs">
                      <span className="inline-flex items-center gap-1.5">
                        <CopyButton value={k.accessKeyId} label="" />
                        {k.accessKeyId}
                      </span>
                    </td>
                    <td className="py-2 pr-3" title={when(k.createdAt)}>
                      {ago(k.createdAt)}
                    </td>
                    <td className="py-2 pr-3">
                      {k.lastUsed ? (
                        <span title={when(k.lastUsed.at)}>
                          {ago(k.lastUsed.at)} · {k.lastUsed.service} · {k.lastUsed.region}
                        </span>
                      ) : (
                        <span className="text-muted">Never</span>
                      )}
                    </td>
                    <td className="py-2 pr-3">
                      {k.status === "Active" ? (
                        <span className="inline-flex items-center gap-1 text-[#00802f]">
                          <CheckCircle2 size={14} /> Active
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1 text-muted">
                          <MinusCircle size={14} /> Inactive
                        </span>
                      )}
                    </td>
                    <td className="py-2">
                      <div className="flex flex-wrap gap-2">
                        <button
                          type="button"
                          className={btn}
                          onClick={() =>
                            setPending({ key: k, action: k.status === "Active" ? "Inactive" : "Active" })
                          }
                        >
                          {k.status === "Active" ? "Deactivate" : "Activate"}
                        </button>
                        <button
                          type="button"
                          className={btn}
                          onClick={() => {
                            setConfirmId("");
                            setPending({ key: k, action: "delete" });
                          }}
                        >
                          Delete
                        </button>
                      </div>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </Panel>

      <Panel title="Using access keys with Rivan S3">
        <div className="mt-2 grid gap-4 sm:grid-cols-2">
          <KeyValue label="S3 endpoint (path-style)">
            <span className="inline-flex items-center gap-1.5 font-mono text-xs">
              <CopyButton value={endpoint} label="" />
              {endpoint}
            </span>
          </KeyValue>
          <KeyValue label="Default Region">
            <span className="font-mono text-xs">{region}</span>
          </KeyValue>
        </div>
        <p className="mt-3 text-sm text-[#414d5c]">
          RivanShell already has AWS CLI v2 with the endpoint set. Run <code className="font-mono">aws configure</code>{" "}
          and paste your key. From another machine:
        </p>
        <pre className="mt-2 overflow-x-auto rounded-lg bg-[#0f141a] p-3 font-mono text-xs text-white">
          {`aws configure set aws_access_key_id <access-key-id>
aws configure set aws_secret_access_key <secret-access-key>
aws configure set region ${region}
aws configure set s3.addressing_style path
aws --endpoint-url ${endpoint} s3 ls`}
        </pre>
      </Panel>

      {acknowledge !== null && (
        <Modal
          title="Create root access key"
          onClose={() => setAcknowledge(null)}
          footer={
            <>
              <button type="button" className={btn} onClick={() => setAcknowledge(null)}>
                Cancel
              </button>
              <button type="button" className={btnPrimary} disabled={!acknowledge || busy} onClick={create}>
                {busy ? "Creating…" : "Create access key"}
              </button>
            </>
          }
        >
          <div className="flex gap-2 rounded-lg border border-[#8a4b00] bg-[#fffbf0] p-3 text-sm text-[#5a3300]">
            <AlertTriangle size={18} className="shrink-0" />
            <p>
              Root access keys have full access to every resource in this account. Keep them private and delete them
              when you no longer need them.
            </p>
          </div>
          <label className="mt-4 flex items-start gap-2 text-sm">
            <input
              type="checkbox"
              className="mt-0.5"
              checked={acknowledge}
              onChange={(e) => setAcknowledge(e.target.checked)}
            />
            I understand creating a root access key is not a best practice, but I still want to create one.
          </label>
        </Modal>
      )}

      {created && (
        <Modal
          title="Retrieve access key"
          wide
          onClose={() => setCreated(null)}
          footer={
            <>
              <button type="button" className={btn} onClick={() => downloadCsv(created)}>
                <Download size={15} /> Download .csv file
              </button>
              <button type="button" className={btnPrimary} onClick={() => setCreated(null)}>
                Done
              </button>
            </>
          }
        >
          <div className="flex gap-2 rounded-lg border border-[#8a4b00] bg-[#fffbf0] p-3 text-sm text-[#5a3300]">
            <AlertTriangle size={18} className="shrink-0" />
            <p>
              This is the only time the secret access key can be viewed or downloaded. You cannot recover it later.
              You can create a new access key at any time.
            </p>
          </div>
          <div className="mt-4 grid gap-4 sm:grid-cols-2">
            <KeyValue label="Access key">
              <span className="inline-flex items-center gap-1.5 font-mono text-xs">
                <CopyButton value={created.accessKeyId} label="" />
                {created.accessKeyId}
              </span>
            </KeyValue>
            <KeyValue label="Secret access key">
              <span className="inline-flex items-center gap-1.5 break-all font-mono text-xs">
                <CopyButton value={created.secretAccessKey} label="" />
                {revealed ? created.secretAccessKey : "*".repeat(40)}
                <button type="button" className="text-link underline" onClick={() => setRevealed((r) => !r)}>
                  {revealed ? "Hide" : "Show"}
                </button>
              </span>
            </KeyValue>
          </div>
        </Modal>
      )}

      {pending && (
        <Modal
          title={
            pending.action === "delete"
              ? `Delete ${pending.key.accessKeyId}?`
              : `${pending.action === "Active" ? "Activate" : "Deactivate"} ${pending.key.accessKeyId}?`
          }
          onClose={() => setPending(null)}
          footer={
            <>
              <button type="button" className={btn} onClick={() => setPending(null)}>
                Cancel
              </button>
              <button
                type="button"
                className={btnPrimary}
                disabled={
                  busy ||
                  (pending.action === "delete" &&
                    (pending.key.status === "Active" || confirmId.trim() !== pending.key.accessKeyId))
                }
                onClick={apply}
              >
                {pending.action === "delete" ? "Delete" : pending.action === "Active" ? "Activate" : "Deactivate"}
              </button>
            </>
          }
        >
          {pending.action === "delete" ? (
            pending.key.status === "Active" ? (
              <p className="text-sm text-[#414d5c]">
                Deactivate this access key before deleting it, so you can confirm nothing still uses it.
              </p>
            ) : (
              <>
                <p className="text-sm text-[#414d5c]">
                  Deleting an access key is permanent. Requests signed with it will fail.
                </p>
                <label className="mt-4 block text-sm">
                  To confirm deletion, enter the access key ID:
                  <input
                    className={`${field} mt-1.5 font-mono`}
                    value={confirmId}
                    onChange={(e) => setConfirmId(e.target.value)}
                    placeholder={pending.key.accessKeyId}
                  />
                </label>
              </>
            )
          ) : (
            <p className="text-sm text-[#414d5c]">
              {pending.action === "Inactive"
                ? "Requests signed with an inactive access key are rejected. You can activate it again later."
                : "Requests signed with this access key will be accepted again."}
            </p>
          )}
        </Modal>
      )}
    </div>
  );
}
