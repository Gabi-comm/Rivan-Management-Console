"use client";

import { useState } from "react";
import { AlertTriangle, Info } from "lucide-react";
import type { Acl, ObjectLockMode, ObjectOp, ObjectView, RestoreTier } from "@/lib/s3-types";
import { ErrorAlert, Modal } from "@/components/vpc/ui";
import { btn, btnPrimary, field } from "@/components/vpc/styles";
import { AclEditor, aclGrantsPublic } from "./AclEditor";
import { s3Send } from "./format";

export function InitiateRestoreModal({
  bucket,
  obj,
  versionId,
  onClose,
  onRestored,
}: {
  bucket: string;
  obj: ObjectView;
  versionId?: string | null;
  onClose: () => void;
  onRestored: () => void;
}) {
  const isDeepArchive = obj.storageClass === "DEEP_ARCHIVE" || obj.tieringTier === "DEEP_ARCHIVE_ACCESS";
  const [days, setDays] = useState("7");
  const [tier, setTier] = useState<RestoreTier>("Standard");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit() {
    setError(null);
    const n = Number(days);
    if (!Number.isInteger(n) || n < 1 || n > 365) {
      setError("Number of days must be a whole number between 1 and 365.");
      return;
    }
    setBusy(true);
    const body: ObjectOp = {
      op: "restore",
      key: obj.key,
      ...(versionId !== undefined ? { versionId } : {}),
      days: n,
      tier,
    };
    const res = await s3Send(`/api/s3/buckets/${encodeURIComponent(bucket)}/object-op`, "POST", body);
    setBusy(false);
    if (!res.ok) {
      setError(res.error ?? "Couldn't initiate restore.");
      return;
    }
    onRestored();
    onClose();
  }

  return (
    <Modal
      title="Initiate restore"
      onClose={onClose}
      wide
      footer={
        <>
          <button type="button" className={btn} onClick={onClose}>
            Cancel
          </button>
          <button type="button" className={btnPrimary} disabled={busy} onClick={submit}>
            {busy ? "Initiating…" : "Initiate restore"}
          </button>
        </>
      }
    >
      <ErrorAlert message={error} />
      <p className="text-sm text-[#414d5c]">
        {obj.restore && !obj.restore.ongoing && obj.readable ? (
          <>
            Extend the temporary restored copy availability for <code className="break-all">{obj.key}</code>.
          </>
        ) : (
          <>
            Create a temporary readable copy of archived object <code className="break-all">{obj.key}</code>.
          </>
        )}
      </p>

      <div
        role="note"
        className="mt-3 flex items-start gap-2 rounded-lg border-l-4 border-link bg-[#f0f7ff] px-3.5 py-2.5 text-xs text-[#0f141a]"
      >
        <Info size={15} className="mt-0.5 shrink-0 text-link" aria-hidden />
        <p>
          Retrieval delays are <b>lab-scaled</b> for interactive testing (Glacier Flexible Retrieval: Expedited ~1 min,
          Standard ~5 min, Bulk ~15 min; Glacier Deep Archive: Standard ~12 min, Bulk ~30 min). Once ready, the
          restored copy remains readable for the number of days you specify below.
        </p>
      </div>

      <div className="mt-4 space-y-4 text-sm">
        <label className="block font-bold">
          Number of days that the restored copy is available
          <input
            type="number"
            min={1}
            max={365}
            className={`${field} mt-1 w-36 font-normal`}
            value={days}
            onChange={(e) => setDays(e.target.value)}
          />
        </label>

        <fieldset className="space-y-2">
          <legend className="font-bold">Retrieval tier</legend>
          {!isDeepArchive && (
            <label className="flex cursor-pointer items-start gap-2 rounded-xl border border-line p-3">
              <input
                type="radio"
                name="restore-tier"
                className="mt-0.5"
                checked={tier === "Expedited"}
                onChange={() => setTier("Expedited")}
              />
              <span>
                <b>Expedited retrieval</b> — Fastest option (lab-scaled: ~1 minute).
              </span>
            </label>
          )}
          <label className="flex cursor-pointer items-start gap-2 rounded-xl border border-line p-3">
            <input
              type="radio"
              name="restore-tier"
              className="mt-0.5"
              checked={tier === "Standard"}
              onChange={() => setTier("Standard")}
            />
            <span>
              <b>Standard retrieval</b> — Default option (lab-scaled:{" "}
              {isDeepArchive ? "~12 minutes" : "~5 minutes"}).
            </span>
          </label>
          <label className="flex cursor-pointer items-start gap-2 rounded-xl border border-line p-3">
            <input
              type="radio"
              name="restore-tier"
              className="mt-0.5"
              checked={tier === "Bulk"}
              onChange={() => setTier("Bulk")}
            />
            <span>
              <b>Bulk retrieval</b> — Lowest cost option (lab-scaled:{" "}
              {isDeepArchive ? "~30 minutes" : "~15 minutes"}).
            </span>
          </label>
        </fieldset>
      </div>
    </Modal>
  );
}

export function EditObjectRetentionModal({
  bucket,
  obj,
  versionId,
  onClose,
  onSaved,
}: {
  bucket: string;
  obj: ObjectView;
  versionId?: string | null;
  onClose: () => void;
  onSaved: () => void;
}) {
  const toLocalInput = (ms: number | null) => {
    const d = new Date(ms ?? Date.now() + 7 * 86400_000);
    const pad = (n: number) => String(n).padStart(2, "0");
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
  };

  const [enabled, setEnabled] = useState(!!obj.objectLock.mode);
  const [mode, setMode] = useState<ObjectLockMode>(obj.objectLock.mode ?? "GOVERNANCE");
  const [retainUntil, setRetainUntil] = useState(() => toLocalInput(obj.objectLock.retainUntil));
  const [bypassGovernance, setBypassGovernance] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [activeCompliance] = useState(
    () =>
      obj.objectLock.mode === "COMPLIANCE" &&
      obj.objectLock.retainUntil !== null &&
      obj.objectLock.retainUntil > Date.now(),
  );

  async function submit() {
    setError(null);
    let ts: number | null = null;
    if (enabled) {
      ts = new Date(retainUntil).getTime();
      if (!Number.isFinite(ts) || ts <= Date.now()) {
        setError("Retain until date must be in the future.");
        return;
      }
    }
    setBusy(true);
    const body: ObjectOp = {
      op: "retention",
      key: obj.key,
      ...(versionId !== undefined ? { versionId } : {}),
      mode: enabled ? mode : null,
      retainUntil: enabled ? ts : null,
      ...(bypassGovernance ? { bypassGovernanceRetention: true } : {}),
    };
    const res = await s3Send(`/api/s3/buckets/${encodeURIComponent(bucket)}/object-op`, "POST", body);
    setBusy(false);
    if (!res.ok) {
      setError(res.error ?? "Couldn't update Object Lock retention.");
      return;
    }
    onSaved();
    onClose();
  }

  return (
    <Modal
      title="Edit Object Lock retention"
      onClose={onClose}
      footer={
        <>
          <button type="button" className={btn} onClick={onClose}>
            Cancel
          </button>
          <button type="button" className={btnPrimary} disabled={busy} onClick={submit}>
            {busy ? "Saving…" : "Save changes"}
          </button>
        </>
      }
    >
      <ErrorAlert message={error} />
      <div className="space-y-4 text-sm">
        {activeCompliance && (
          <div
            role="note"
            className="flex items-start gap-2 rounded-lg border-l-4 border-[#d4a017] bg-[#fffce9] px-3.5 py-2.5 text-xs text-[#664900]"
          >
            <AlertTriangle size={15} className="mt-0.5 shrink-0" aria-hidden />
            <p>
              This version is protected under active <b>Compliance</b> retention. It cannot be removed, switched to
              Governance, or shortened — you may only extend the retain-until date.
            </p>
          </div>
        )}
        <fieldset className="space-y-2">
          <legend className="font-bold">Object Lock retention</legend>
          <div className="flex gap-6">
            <label className={`flex items-center gap-2 ${activeCompliance ? "text-muted" : "cursor-pointer"}`}>
              <input
                type="radio"
                name="obj-ret-on"
                disabled={activeCompliance}
                checked={!enabled}
                onChange={() => setEnabled(false)}
              />
              Disable (remove Governance retention)
            </label>
            <label className="flex cursor-pointer items-center gap-2">
              <input type="radio" name="obj-ret-on" checked={enabled} onChange={() => setEnabled(true)} />
              Enable
            </label>
          </div>
        </fieldset>

        {enabled && (
          <>
            <fieldset className="space-y-2 rounded-xl border border-line bg-[#f9f9fa] p-3">
              <legend className="px-1 font-bold">Retention mode</legend>
              <label className={`flex items-center gap-2 ${activeCompliance ? "text-muted" : "cursor-pointer"}`}>
                <input
                  type="radio"
                  name="obj-ret-mode"
                  disabled={activeCompliance}
                  checked={mode === "GOVERNANCE"}
                  onChange={() => setMode("GOVERNANCE")}
                />
                Governance
              </label>
              <label className="flex cursor-pointer items-center gap-2">
                <input
                  type="radio"
                  name="obj-ret-mode"
                  checked={mode === "COMPLIANCE"}
                  onChange={() => setMode("COMPLIANCE")}
                />
                Compliance (cannot be shortened or deleted by anyone)
              </label>
            </fieldset>

            <label className="block font-bold">
              Retain until date
              <input
                type="datetime-local"
                className={`${field} mt-1 font-normal`}
                value={retainUntil}
                onChange={(e) => setRetainUntil(e.target.value)}
              />
            </label>
          </>
        )}

        {obj.objectLock.mode === "GOVERNANCE" && (
          <label className="flex cursor-pointer items-start gap-2 rounded-lg border border-line bg-[#f9f9fa] p-3 text-xs">
            <input
              type="checkbox"
              className="mt-0.5"
              checked={bypassGovernance}
              onChange={(e) => setBypassGovernance(e.target.checked)}
            />
            <span>
              <b>Bypass governance retention</b> — Required when shortening or removing existing Governance retention.
            </span>
          </label>
        )}
      </div>
    </Modal>
  );
}

export function EditObjectLegalHoldModal({
  bucket,
  obj,
  versionId,
  onClose,
  onSaved,
}: {
  bucket: string;
  obj: ObjectView;
  versionId?: string | null;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [legalHold, setLegalHold] = useState(obj.objectLock.legalHold);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit() {
    setBusy(true);
    setError(null);
    const body: ObjectOp = {
      op: "legal-hold",
      key: obj.key,
      ...(versionId !== undefined ? { versionId } : {}),
      legalHold,
    };
    const res = await s3Send(`/api/s3/buckets/${encodeURIComponent(bucket)}/object-op`, "POST", body);
    setBusy(false);
    if (!res.ok) {
      setError(res.error ?? "Couldn't update legal hold.");
      return;
    }
    onSaved();
    onClose();
  }

  return (
    <Modal
      title="Edit Object Lock legal hold"
      onClose={onClose}
      footer={
        <>
          <button type="button" className={btn} onClick={onClose}>
            Cancel
          </button>
          <button type="button" className={btnPrimary} disabled={busy} onClick={submit}>
            {busy ? "Saving…" : "Save changes"}
          </button>
        </>
      }
    >
      <ErrorAlert message={error} />
      <p className="text-sm text-[#414d5c]">
        A legal hold prevents an object version from being overwritten or deleted indefinitely until the legal hold is
        explicitly removed.
      </p>
      <fieldset className="mt-4 flex gap-6 text-sm">
        <legend className="sr-only">Legal hold</legend>
        <label className="flex cursor-pointer items-center gap-2">
          <input type="radio" name="obj-lh" checked={!legalHold} onChange={() => setLegalHold(false)} />
          Off
        </label>
        <label className="flex cursor-pointer items-center gap-2">
          <input type="radio" name="obj-lh" checked={legalHold} onChange={() => setLegalHold(true)} />
          On
        </label>
      </fieldset>
    </Modal>
  );
}

export function MakePublicAclModal({
  bucket,
  objectKey,
  versionId,
  onClose,
  onSaved,
}: {
  bucket: string;
  objectKey: string;
  versionId?: string | null;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit() {
    setBusy(true);
    setError(null);
    const body: ObjectOp = {
      op: "acl",
      key: objectKey,
      ...(versionId !== undefined ? { versionId } : {}),
      acl: "public-read",
    };
    const res = await s3Send(`/api/s3/buckets/${encodeURIComponent(bucket)}/object-op`, "POST", body);
    setBusy(false);
    if (!res.ok) {
      setError(res.error ?? "Couldn't make object public using ACL.");
      return;
    }
    onSaved();
    onClose();
  }

  return (
    <Modal
      title="Make public using ACL"
      onClose={onClose}
      footer={
        <>
          <button type="button" className={btn} onClick={onClose}>
            Cancel
          </button>
          <button type="button" className={btnPrimary} disabled={busy} onClick={submit}>
            {busy ? "Updating…" : "Make public"}
          </button>
        </>
      }
    >
      <ErrorAlert message={error} />
      <div className="rounded-lg border border-[#d4a017] bg-[#fffce9] p-3 text-sm text-[#664900]">
        <p className="flex items-start gap-2 font-bold">
          <AlertTriangle size={16} className="mt-0.5 shrink-0" aria-hidden />
          Grant public read access via ACL?
        </p>
        <p className="mt-1 text-xs">
          This sets the <code>public-read</code> ACL on <code className="break-all">{objectKey}</code> so anyone on the
          internet can read it (unless blocked by Block Public Access).
        </p>
      </div>
    </Modal>
  );
}

export function EditObjectAclModal({
  bucket,
  obj,
  versionId,
  onClose,
  onSaved,
}: {
  bucket: string;
  obj: ObjectView;
  versionId?: string | null;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [acl, setAcl] = useState<Acl>(() => ({
    ...obj.acl,
    grants: obj.acl.grants.map((g) => ({ ...g, grantee: { ...g.grantee } })),
  }));
  const [pubAck, setPubAck] = useState(false);
  const [ackError, setAckError] = useState<string | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit() {
    setAckError(undefined);
    if (aclGrantsPublic(acl) && !pubAck) {
      setAckError("Confirm that you understand the effects of public ACL grants.");
      return;
    }
    setBusy(true);
    setError(null);
    const body: ObjectOp = {
      op: "acl",
      key: obj.key,
      ...(versionId !== undefined ? { versionId } : {}),
      acl,
    };
    const res = await s3Send(`/api/s3/buckets/${encodeURIComponent(bucket)}/object-op`, "POST", body);
    setBusy(false);
    if (!res.ok) {
      setError(res.error ?? "Couldn't update object ACL.");
      return;
    }
    onSaved();
    onClose();
  }

  return (
    <Modal
      title="Edit object ACL"
      onClose={onClose}
      wide
      footer={
        <>
          <button type="button" className={btn} onClick={onClose}>
            Cancel
          </button>
          <button type="button" className={btnPrimary} disabled={busy} onClick={submit}>
            {busy ? "Saving…" : "Save changes"}
          </button>
        </>
      }
    >
      <ErrorAlert message={error} />
      <AclEditor
        value={acl}
        onChange={setAcl}
        scope="object"
        publicAck={pubAck}
        onPublicAckChange={(v) => {
          setPubAck(v);
          if (v) setAckError(undefined);
        }}
        ackError={ackError}
      />
    </Modal>
  );
}
