"use client";

import { useCallback, useEffect, useState } from "react";
import { CheckCircle2, MinusCircle } from "lucide-react";
import type { BlockPublicAccess, S3AccountSettings } from "@/lib/s3-types";
import { CopyButton, ErrorAlert, KeyValue, Modal, Panel, send } from "@/components/vpc/ui";
import { btn, btnPrimary, field } from "@/components/vpc/styles";
import { BlockPublicAccessEditor, BPA_FIELDS } from "./S3Ui";

export function AccountBpaClient() {
  const [settings, setSettings] = useState<S3AccountSettings | null>(null);
  const [draft, setDraft] = useState<BlockPublicAccess | null>(null);
  const [editing, setEditing] = useState(false);
  const [confirmModal, setConfirmModal] = useState(false);
  const [confirmWord, setConfirmWord] = useState("");
  const [loading, setLoading] = useState(true);
  const [reloadKey, setReloadKey] = useState(0);
  const [busy, setBusy] = useState(false);
  const [savedMsg, setSavedMsg] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(() => {
    setLoading(true);
    setReloadKey((k) => k + 1);
  }, []);

  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const res = await fetch("/api/s3/account-settings", { cache: "no-store" });
        const data = (await res.json().catch(() => null)) as (S3AccountSettings & { error?: string }) | null;
        if (!active) return;
        if (!res.ok || !data?.blockPublicAccess) {
          setError(data?.error ?? "Couldn't load account Block Public Access settings.");
          return;
        }
        setError(null);
        setSettings(data);
        setDraft({ ...data.blockPublicAccess });
      } catch {
        if (active) setError("Network error while loading account settings.");
      } finally {
        if (active) setLoading(false);
      }
    })();
    return () => {
      active = false;
    };
  }, [reloadKey]);

  async function saveConfirmed() {
    if (!draft) return;
    setBusy(true);
    setError(null);
    setSavedMsg(null);
    const res = await send("/api/s3/account-settings", "PUT", { blockPublicAccess: draft });
    setBusy(false);
    if (!res.ok) {
      setError(res.error ?? "Couldn't update account Block Public Access settings.");
      setConfirmModal(false);
      return;
    }
    setConfirmModal(false);
    setConfirmWord("");
    setEditing(false);
    setSavedMsg("Account-level Block Public Access settings updated.");
    load();
  }

  return (
    <div className="max-w-4xl space-y-5 px-4 pb-10 pt-3 sm:px-6">
      <div>
        <h1 className="text-2xl font-bold">Block Public Access settings for this account</h1>
        <p className="mt-1 text-sm text-[#414d5c]">
          Account-level Block Public Access settings apply to every existing and newly created bucket and access point
          in this Rivan account, and override less-restrictive bucket-level settings.
        </p>
      </div>

      <ErrorAlert message={error} />
      {savedMsg && (
        <div
          role="status"
          className="rounded-xl border border-[#00802f] bg-[#f2fcf3] px-4 py-2.5 text-sm font-medium text-[#00592b]"
        >
          {savedMsg}
        </div>
      )}

      {settings && (
        <Panel title="Account identifiers">
          <div className="mt-2 grid gap-4 sm:grid-cols-2">
            <KeyValue label="Account ID">
              <span className="inline-flex items-center gap-1.5 font-mono text-xs">
                <CopyButton value={settings.accountId} label="" />
                {settings.accountId}
              </span>
            </KeyValue>
            <KeyValue label="Canonical user ID">
              <span className="inline-flex items-start gap-1.5 break-all font-mono text-xs">
                <CopyButton value={settings.canonicalUserId} label="" />
                {settings.canonicalUserId}
              </span>
            </KeyValue>
          </div>
        </Panel>
      )}

      <Panel
        title="Block Public Access (account settings)"
        actions={
          !editing &&
          settings && (
            <button
              type="button"
              className={btn}
              onClick={() => {
                setDraft({ ...settings.blockPublicAccess });
                setEditing(true);
                setSavedMsg(null);
              }}
            >
              Edit
            </button>
          )
        }
      >
        {loading && !settings ? (
          <p className="py-6 text-sm text-muted">Loading settings…</p>
        ) : editing && draft ? (
          <div className="mt-2 space-y-4">
            <BlockPublicAccessEditor
              value={draft}
              onChange={setDraft}
              acknowledged
              onAcknowledgeChange={() => {}}
              showAcknowledge={false}
              subjectLabel="all buckets and access points in this account"
            />
            <div className="flex justify-end gap-2">
              <button
                type="button"
                className={btn}
                onClick={() => {
                  if (settings) setDraft({ ...settings.blockPublicAccess });
                  setEditing(false);
                }}
              >
                Cancel
              </button>
              <button
                type="button"
                className={btnPrimary}
                onClick={() => {
                  setConfirmWord("");
                  setConfirmModal(true);
                }}
              >
                Save changes
              </button>
            </div>
          </div>
        ) : settings ? (
          <div className="mt-2 space-y-2.5 text-sm">
            {BPA_FIELDS.map((item) => {
              const on = settings.blockPublicAccess[item.key];
              return (
                <div
                  key={item.key}
                  className="flex flex-wrap items-start justify-between gap-2 border-b border-line pb-2.5 last:border-0 last:pb-0"
                >
                  <div className="min-w-0 flex-1">
                    <p className="font-medium text-[#0f141a]">{item.label}</p>
                    <p className="text-xs text-muted">{item.description}</p>
                  </div>
                  <span
                    className={`inline-flex shrink-0 items-center gap-1 text-xs font-bold ${
                      on ? "text-[#00802f]" : "text-[#8a4b00]"
                    }`}
                  >
                    {on ? (
                      <>
                        <CheckCircle2 size={14} aria-hidden /> On
                      </>
                    ) : (
                      <>
                        <MinusCircle size={14} aria-hidden /> Off
                      </>
                    )}
                  </span>
                </div>
              );
            })}
          </div>
        ) : null}
      </Panel>

      {confirmModal && (
        <Modal
          title="Edit Block Public Access settings for this account"
          onClose={() => setConfirmModal(false)}
          footer={
            <>
              <button type="button" className={btn} onClick={() => setConfirmModal(false)}>
                Cancel
              </button>
              <button
                type="button"
                className={btnPrimary}
                disabled={busy || confirmWord.trim() !== "confirm"}
                onClick={saveConfirmed}
              >
                {busy ? "Saving…" : "Confirm"}
              </button>
            </>
          }
        >
          <p className="text-sm text-[#414d5c]">
            Updating Block Public Access settings for this account affects all buckets and access points in your Rivan
            account. This might affect applications that rely on public access to S3 buckets.
          </p>
          <label className="mt-4 block text-sm">
            To confirm these settings, type <b>confirm</b> in the field:
            <input
              className={`${field} mt-1.5`}
              value={confirmWord}
              onChange={(e) => setConfirmWord(e.target.value)}
              placeholder="confirm"
            />
          </label>
        </Modal>
      )}
    </div>
  );
}
