"use client";

import { useState } from "react";
import { AlertTriangle, Globe, ShieldCheck } from "lucide-react";
import type {
  AccessPointView,
  BlockPublicAccess,
  CreateAccessPointInput,
} from "@/lib/s3-types";
import { CopyButton, ErrorAlert, KeyValue, Modal, send } from "@/components/vpc/ui";
import { btn, btnPrimary, field, fieldError } from "@/components/vpc/styles";
import { anyPublicAllowed, BlockPublicAccessEditor, useOrigin } from "./S3Ui";
import { regionLabel, when } from "./format";

export function CreateAccessPointModal({
  defaultBucket,
  buckets,
  vpcs,
  accountId,
  defaultRegion,
  onClose,
  onCreated,
}: {
  defaultBucket?: string;
  buckets: { name: string; region: string }[];
  vpcs: { id: string; name: string; region: string }[];
  accountId: string;
  defaultRegion: string;
  onClose: () => void;
  onCreated: () => void;
}) {
  const [name, setName] = useState("");
  const [bucketMode, setBucketMode] = useState<"own" | "other">(
    defaultBucket && !buckets.some((b) => b.name === defaultBucket) ? "other" : "own",
  );
  const [bucketOwn, setBucketOwn] = useState(defaultBucket ?? buckets[0]?.name ?? "");
  const [bucketOther, setBucketOther] = useState(defaultBucket ?? "");
  const [networkOrigin, setNetworkOrigin] = useState<"Internet" | "VPC">("Internet");
  const initialBucket = defaultBucket ?? buckets[0]?.name ?? "";
  const initialRegion = buckets.find((b) => b.name === initialBucket)?.region ?? defaultRegion;
  const [vpcId, setVpcId] = useState(() => vpcs.find((v) => v.region === initialRegion)?.id ?? "");
  const [bpa, setBpa] = useState<BlockPublicAccess>({
    blockPublicAcls: true,
    ignorePublicAcls: true,
    blockPublicPolicy: true,
    restrictPublicBuckets: true,
  });
  const [bpaAck, setBpaAck] = useState(false);
  const [bpaAckError, setBpaAckError] = useState<string | undefined>(undefined);
  const [policyText, setPolicyText] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const selectedBucket = bucketMode === "own" ? bucketOwn : bucketOther.trim();
  const bucketRegion = buckets.find((b) => b.name === selectedBucket)?.region ?? defaultRegion;
  const regionVpcs = vpcs.filter((v) => v.region === bucketRegion);
  const effectiveVpcId =
    regionVpcs.length > 0 && !regionVpcs.some((v) => v.id === vpcId) ? regionVpcs[0].id : vpcId;

  const examplePolicy = JSON.stringify(
    {
      Version: "2012-10-17",
      Statement: [
        {
          Sid: "AllowReadViaAccessPoint",
          Effect: "Allow",
          Principal: { AWS: `arn:rivan:iam::${accountId}:root` },
          Action: ["s3:GetObject", "s3:ListBucket"],
          Resource: [
            `arn:rivan:s3:${bucketRegion}:${accountId}:accesspoint/${name.trim() || "my-ap"}`,
            `arn:rivan:s3:${bucketRegion}:${accountId}:accesspoint/${name.trim() || "my-ap"}/object/*`,
          ],
        },
      ],
    },
    null,
    2,
  );

  async function submit() {
    setError(null);
    setBpaAckError(undefined);
    const trimmedName = name.trim();
    if (!/^[a-z0-9][a-z0-9-]{1,48}[a-z0-9]$/.test(trimmedName)) {
      setError(
        "Access point name must be 3–50 characters (lowercase letters, numbers, and hyphens) and begin and end with a letter or number.",
      );
      return;
    }
    if (!selectedBucket) {
      setError("Choose or enter a bucket name.");
      return;
    }
    if (networkOrigin === "VPC" && !effectiveVpcId.trim()) {
      setError(`Select a VPC in ${bucketRegion} for VPC network origin.`);
      return;
    }
    if (anyPublicAllowed(bpa) && !bpaAck) {
      setBpaAckError("Acknowledge that turning off Block Public Access might make this access point public.");
      return;
    }
    const trimmedPolicy = policyText.trim();
    if (trimmedPolicy) {
      try {
        JSON.parse(trimmedPolicy);
      } catch {
        setError("Access point policy must be valid JSON.");
        return;
      }
    }

    const body: CreateAccessPointInput = {
      name: trimmedName,
      bucket: selectedBucket,
      networkOrigin,
      vpcId: networkOrigin === "VPC" ? effectiveVpcId.trim() : null,
      blockPublicAccess: bpa,
      policy: trimmedPolicy || null,
    };

    setBusy(true);
    const res = await send("/api/s3/access-points", "POST", body);
    setBusy(false);
    if (!res.ok) {
      setError(res.error ?? "Couldn't create access point.");
      return;
    }
    onCreated();
    onClose();
  }

  return (
    <Modal
      title="Create access point"
      onClose={onClose}
      wide
      footer={
        <>
          <button type="button" className={btn} onClick={onClose}>
            Cancel
          </button>
          <button type="button" className={btnPrimary} disabled={busy} onClick={submit}>
            {busy ? "Creating…" : "Create access point"}
          </button>
        </>
      }
    >
      <ErrorAlert message={error} />
      <div className="space-y-4 text-sm">
        <label className="block font-bold">
          Access point name
          <input
            className={`${field} mt-1 font-normal`}
            value={name}
            placeholder="finance-readonly"
            onChange={(e) => setName(e.target.value)}
          />
          <span className="mt-0.5 block text-xs font-normal text-muted">
            3–50 characters; lowercase letters, numbers, and hyphens. Must be unique in this account and Region.
          </span>
        </label>

        {defaultBucket ? (
          <KeyValue label="Bucket name">
            <span className="font-mono text-xs">{defaultBucket}</span>
          </KeyValue>
        ) : (
          <fieldset className="space-y-2 rounded-xl border border-line bg-[#f9f9fa] p-3">
            <legend className="px-1 font-bold">Bucket</legend>
            <div className="flex flex-wrap gap-5 text-xs">
              <label className="flex cursor-pointer items-center gap-2">
                <input
                  type="radio"
                  name="ap-bucket-mode"
                  checked={bucketMode === "own"}
                  onChange={() => setBucketMode("own")}
                />
                Bucket in this account
              </label>
              <label className="flex cursor-pointer items-center gap-2">
                <input
                  type="radio"
                  name="ap-bucket-mode"
                  checked={bucketMode === "other"}
                  onChange={() => setBucketMode("other")}
                />
                Bucket in another account
              </label>
            </div>
            {bucketMode === "own" ? (
              <select
                aria-label="Bucket name"
                className={field}
                value={bucketOwn}
                onChange={(e) => setBucketOwn(e.target.value)}
              >
                {buckets.map((b) => (
                  <option key={b.name} value={b.name}>
                    {b.name} ({b.region})
                  </option>
                ))}
              </select>
            ) : (
              <input
                aria-label="Bucket name"
                className={field}
                placeholder="shared-bucket-name"
                value={bucketOther}
                onChange={(e) => setBucketOther(e.target.value)}
              />
            )}
          </fieldset>
        )}

        {/* Network origin */}
        <fieldset className="space-y-2 rounded-xl border border-line bg-[#f9f9fa] p-3">
          <legend className="px-1 font-bold">Network origin</legend>
          <label className="flex cursor-pointer items-start gap-2">
            <input
              type="radio"
              name="ap-origin"
              className="mt-0.5"
              checked={networkOrigin === "Internet"}
              onChange={() => setNetworkOrigin("Internet")}
            />
            <span>
              <b>Internet</b> — Accessible from the internet (subject to policies and Block Public Access).
            </span>
          </label>
          <label className="flex cursor-pointer items-start gap-2">
            <input
              type="radio"
              name="ap-origin"
              className="mt-0.5"
              checked={networkOrigin === "VPC"}
              onChange={() => setNetworkOrigin("VPC")}
            />
            <span>
              <b>Virtual Private Cloud (VPC)</b> — Restricts access to requests originating from the specified VPC.
            </span>
          </label>
          {networkOrigin === "VPC" && (
            <div className="pt-1">
              {regionVpcs.length > 0 ? (
                <select
                  aria-label="VPC ID"
                  className={field}
                  value={effectiveVpcId}
                  onChange={(e) => setVpcId(e.target.value)}
                >
                  {regionVpcs.map((v) => (
                    <option key={v.id} value={v.id}>
                      {v.id} {v.name ? `(${v.name})` : ""} — {v.region}
                    </option>
                  ))}
                </select>
              ) : (
                <div className="space-y-1.5">
                  <p className="text-xs text-[#b80000]">
                    No VPCs found in {bucketRegion}. Create a VPC in {bucketRegion} first or enter a valid VPC ID in
                    that Region.
                  </p>
                  <input
                    aria-label="VPC ID"
                    className={`${field} font-mono text-xs`}
                    placeholder="vpc-0123456789abcdef0"
                    value={vpcId}
                    onChange={(e) => setVpcId(e.target.value)}
                  />
                </div>
              )}
            </div>
          )}
        </fieldset>

        {/* Block public access */}
        <div className="space-y-2">
          <div className="font-bold">Block Public Access settings for this Access Point</div>
          <BlockPublicAccessEditor
            value={bpa}
            onChange={setBpa}
            acknowledged={bpaAck}
            onAcknowledgeChange={(v) => {
              setBpaAck(v);
              if (v) setBpaAckError(undefined);
            }}
            ackError={bpaAckError}
            subjectLabel="this access point"
          />
        </div>

        {/* Policy */}
        <div>
          <div className="flex items-center justify-between gap-2">
            <label htmlFor="ap-create-policy" className="font-bold">
              Access Point policy <span className="font-normal italic text-muted">- optional</span>
            </label>
            <button
              type="button"
              className="text-xs font-bold text-link hover:underline"
              onClick={() => setPolicyText(examplePolicy)}
            >
              Insert example
            </button>
          </div>
          <textarea
            id="ap-create-policy"
            rows={7}
            spellCheck={false}
            className={`${field} mt-1 font-mono text-xs`}
            placeholder={`{\n  "Version": "2012-10-17",\n  "Statement": []\n}`}
            value={policyText}
            onChange={(e) => setPolicyText(e.target.value)}
          />
        </div>
      </div>
    </Modal>
  );
}

export function AccessPointDetailModal({
  ap,
  onClose,
  onChanged,
}: {
  ap: AccessPointView;
  onClose: () => void;
  onChanged: () => void;
}) {
  const [policyText, setPolicyText] = useState(() => {
    if (!ap.policy) return "";
    try {
      return JSON.stringify(JSON.parse(ap.policy), null, 2);
    } catch {
      return ap.policy;
    }
  });
  const [bpa, setBpa] = useState<BlockPublicAccess>({ ...ap.blockPublicAccess });
  const [bpaAck, setBpaAck] = useState(false);
  const [bpaAckErr, setBpaAckErr] = useState<string | undefined>(undefined);
  const [deleteName, setDeleteName] = useState("");
  const [showDelete, setShowDelete] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [savedMsg, setSavedMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const origin = useOrigin();
  const aliasEndpoint = origin ? `${origin}/s3/${ap.alias}/` : `/s3/${ap.alias}/`;
  const exampleEditPolicy = JSON.stringify(
    {
      Version: "2012-10-17",
      Statement: [
        {
          Sid: "AllowReadViaAccessPoint",
          Effect: "Allow",
          Principal: { AWS: `arn:rivan:iam::${ap.accountId}:root` },
          Action: ["s3:GetObject", "s3:ListBucket"],
          Resource: [ap.arn, `${ap.arn}/object/*`],
        },
      ],
    },
    null,
    2,
  );

  async function savePolicy() {
    setError(null);
    setSavedMsg(null);
    const trimmed = policyText.trim();
    if (trimmed) {
      try {
        JSON.parse(trimmed);
      } catch {
        setError("Access point policy must be valid JSON.");
        return;
      }
    }
    setBusy(true);
    const res = await send(`/api/s3/access-points/${encodeURIComponent(ap.name)}`, "PATCH", {
      policy: trimmed || null,
    });
    setBusy(false);
    if (!res.ok) {
      setError(res.error ?? "Couldn't update access point policy.");
      return;
    }
    setSavedMsg("Access point policy saved.");
    onChanged();
  }

  async function saveBpa() {
    setError(null);
    setSavedMsg(null);
    setBpaAckErr(undefined);
    if (anyPublicAllowed(bpa) && !bpaAck) {
      setBpaAckErr("Acknowledge that turning off Block Public Access might allow public access.");
      return;
    }
    setBusy(true);
    const res = await send(`/api/s3/access-points/${encodeURIComponent(ap.name)}`, "PATCH", {
      blockPublicAccess: bpa,
    });
    setBusy(false);
    if (!res.ok) {
      setError(res.error ?? "Couldn't update Block Public Access.");
      return;
    }
    setSavedMsg("Block Public Access settings saved.");
    onChanged();
  }

  async function deleteAp() {
    setError(null);
    setBusy(true);
    const res = await send(`/api/s3/access-points/${encodeURIComponent(ap.name)}`, "DELETE");
    setBusy(false);
    if (!res.ok) {
      setError(res.error ?? "Couldn't delete access point.");
      return;
    }
    onChanged();
    onClose();
  }

  return (
    <Modal
      title={`Access point: ${ap.name}`}
      onClose={onClose}
      wide
      footer={
        <>
          <button type="button" className={btn} onClick={() => setShowDelete((v) => !v)}>
            Delete access point
          </button>
          <button type="button" className={btnPrimary} onClick={onClose}>
            Done
          </button>
        </>
      }
    >
      <ErrorAlert message={error} />
      {savedMsg && (
        <div
          role="status"
          className="mb-3 rounded-lg border border-[#00802f] bg-[#f2fcf3] px-3 py-2 text-xs font-medium text-[#00592b]"
        >
          {savedMsg}
        </div>
      )}

      <div className="space-y-5 text-sm">
        {/* Properties */}
        <div className="grid gap-4 rounded-xl border border-line bg-[#f9f9fa] p-4 sm:grid-cols-2">
          <KeyValue label="Access point alias">
            <span className="inline-flex items-center gap-1.5 break-all font-mono text-xs">
              <CopyButton value={ap.alias} label="" />
              {ap.alias}
            </span>
            <span className="mt-0.5 block break-all text-[11px] text-muted">
              Endpoint: <code className="font-mono">{aliasEndpoint}&lt;key&gt;</code>
            </span>
          </KeyValue>
          <KeyValue label="Amazon Resource Name (ARN)">
            <span className="inline-flex items-start gap-1.5 break-all font-mono text-xs">
              <CopyButton value={ap.arn} label="" />
              {ap.arn}
            </span>
          </KeyValue>
          <KeyValue label="Bucket">
            {ap.bucket} <span className="text-xs text-muted">({regionLabel(ap.region)})</span>
          </KeyValue>
          <KeyValue label="Network origin">
            {ap.networkOrigin}
            {ap.vpcId ? <span className="ml-1 font-mono text-xs text-muted">({ap.vpcId})</span> : null}
          </KeyValue>
          <KeyValue label="Access">
            {ap.access === "Public" ? (
              <span className="inline-flex items-center gap-1 text-xs font-bold text-[#b80000]">
                <Globe size={13} aria-hidden /> Public
              </span>
            ) : (
              <span className="inline-flex items-center gap-1 text-xs font-medium text-[#006424]">
                <ShieldCheck size={13} aria-hidden /> Not public
              </span>
            )}
          </KeyValue>
          <KeyValue label="Creation date">{when(ap.createdAt)}</KeyValue>
        </div>

        {/* Policy */}
        <div className="space-y-2">
          <div className="flex items-center justify-between gap-2">
            <label htmlFor="ap-edit-policy" className="block font-bold">
              Access Point policy
            </label>
            <button
              type="button"
              className="text-xs font-bold text-link hover:underline"
              onClick={() => setPolicyText(exampleEditPolicy)}
            >
              Insert example
            </button>
          </div>
          <textarea
            id="ap-edit-policy"
            rows={8}
            spellCheck={false}
            className={`${field} font-mono text-xs ${error ? fieldError : ""}`}
            value={policyText}
            onChange={(e) => setPolicyText(e.target.value)}
            placeholder={`{\n  "Version": "2012-10-17",\n  "Statement": []\n}`}
          />
          <div className="flex justify-end gap-2">
            <button type="button" className={btn} disabled={busy} onClick={() => setPolicyText("")}>
              Clear
            </button>
            <button type="button" className={btnPrimary} disabled={busy} onClick={savePolicy}>
              Save policy
            </button>
          </div>
        </div>

        {/* Block public access */}
        <div className="space-y-2 border-t border-line pt-4">
          <div className="font-bold">Block Public Access (access point settings)</div>
          <BlockPublicAccessEditor
            value={bpa}
            onChange={setBpa}
            acknowledged={bpaAck}
            onAcknowledgeChange={(v) => {
              setBpaAck(v);
              if (v) setBpaAckErr(undefined);
            }}
            ackError={bpaAckErr}
            subjectLabel="this access point"
          />
          <div className="flex justify-end">
            <button type="button" className={btn} disabled={busy} onClick={saveBpa}>
              Save Block Public Access
            </button>
          </div>
        </div>

        {/* Delete confirmation */}
        {showDelete && (
          <div className="rounded-xl border border-[#db0000] bg-[#fff7f7] p-4">
            <p className="flex items-start gap-2 font-bold text-[#b80000]">
              <AlertTriangle size={16} className="mt-0.5 shrink-0" aria-hidden />
              Delete access point {ap.name}
            </p>
            <p className="mt-1 text-xs text-[#414d5c]">
              Applications using alias <code>{ap.alias}</code> will immediately lose access. Type <b>{ap.name}</b> to
              confirm deletion.
            </p>
            <div className="mt-2.5 flex flex-wrap items-center gap-2">
              <input
                aria-label="Confirm access point name"
                className={`${field} max-w-xs`}
                value={deleteName}
                onChange={(e) => setDeleteName(e.target.value)}
                placeholder={ap.name}
              />
              <button
                type="button"
                className={btnPrimary}
                disabled={busy || deleteName !== ap.name}
                onClick={deleteAp}
              >
                {busy ? "Deleting…" : "Confirm delete"}
              </button>
            </div>
          </div>
        )}
      </div>
    </Modal>
  );
}
