"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { CheckCircle2, Info, MinusCircle, Shield } from "lucide-react";
import type { Acl, BlockPublicAccess, BucketOp, BucketView, ObjectOwnership } from "@/lib/s3-types";
import { ErrorAlert, KeyValue, Modal, Panel, send } from "@/components/vpc/ui";
import { btn, btnPrimary, field, fieldError } from "@/components/vpc/styles";
import { AclEditor, aclGrantsPublic, AclSummaryTable } from "./AclEditor";
import {
  AccessBadge,
  anyPublicAllowed,
  BlockPublicAccessEditor,
  BPA_FIELDS,
  ObjectOwnershipEditor,
} from "./S3Ui";
import { dash, objectOwnershipLabel } from "./format";

export type GatewayEndpointInfo = {
  id: string;
  vpcId: string;
  vpcName: string;
  routeTableIds: string[];
};

function formatJson(raw: string | null): string {
  if (!raw) return "";
  try {
    return JSON.stringify(JSON.parse(raw), null, 2);
  } catch {
    return raw;
  }
}

const CORS_EXAMPLE = JSON.stringify(
  [
    {
      AllowedHeaders: ["*"],
      AllowedMethods: ["GET", "HEAD"],
      AllowedOrigins: ["https://example.com"],
      ExposeHeaders: ["ETag"],
      MaxAgeSeconds: 3000,
    },
  ],
  null,
  2,
);

export function BucketPermissionsTab({
  bucket,
  endpoints,
}: {
  bucket: BucketView;
  endpoints: GatewayEndpointInfo[];
}) {
  const router = useRouter();
  const [bpaModal, setBpaModal] = useState(false);
  const [ownershipModal, setOwnershipModal] = useState(false);
  const [aclModal, setAclModal] = useState(false);

  // Bucket policy
  const [policyText, setPolicyText] = useState(() => formatJson(bucket.policy));
  const [policyError, setPolicyError] = useState<string | null>(null);
  const [policySaved, setPolicySaved] = useState(false);
  const [policyBusy, setPolicyBusy] = useState(false);
  const [confirmDeletePolicy, setConfirmDeletePolicy] = useState(false);

  // CORS
  const [corsText, setCorsText] = useState(() => formatJson(bucket.cors));
  const [corsError, setCorsError] = useState<string | null>(null);
  const [corsSaved, setCorsSaved] = useState(false);
  const [corsBusy, setCorsBusy] = useState(false);

  const policyExamples: { label: string; doc: unknown }[] = [
    {
      label: "Public read",
      doc: {
        Version: "2012-10-17",
        Statement: [
          {
            Sid: "PublicReadGetObject",
            Effect: "Allow",
            Principal: "*",
            Action: "s3:GetObject",
            Resource: `arn:rivan:s3:::${bucket.name}/*`,
          },
        ],
      },
    },
    {
      label: "Cross-account read",
      doc: {
        Version: "2012-10-17",
        Statement: [
          {
            Sid: "CrossAccountRead",
            Effect: "Allow",
            Principal: { AWS: "arn:rivan:iam::123456789012:root" },
            Action: ["s3:ListBucket", "s3:GetObject"],
            Resource: [`arn:rivan:s3:::${bucket.name}`, `arn:rivan:s3:::${bucket.name}/*`],
          },
        ],
      },
    },
    {
      label: "Deny by IP",
      doc: {
        Version: "2012-10-17",
        Statement: [
          {
            Sid: "DenyOutsideLabNetwork",
            Effect: "Deny",
            Principal: "*",
            Action: "s3:*",
            Resource: [`arn:rivan:s3:::${bucket.name}`, `arn:rivan:s3:::${bucket.name}/*`],
            Condition: { NotIpAddress: { "aws:SourceIp": ["10.0.0.0/8", "192.168.0.0/16"] } },
          },
        ],
      },
    },
    {
      label: "Require HTTPS",
      doc: {
        Version: "2012-10-17",
        Statement: [
          {
            Sid: "DenyInsecureTransport",
            Effect: "Deny",
            Principal: "*",
            Action: "s3:*",
            Resource: [`arn:rivan:s3:::${bucket.name}`, `arn:rivan:s3:::${bucket.name}/*`],
            Condition: { Bool: { "aws:SecureTransport": "false" } },
          },
        ],
      },
    },
    {
      label: "Access Point delegation",
      doc: {
        Version: "2012-10-17",
        Statement: [
          {
            Sid: "DelegateToAccessPoints",
            Effect: "Allow",
            Principal: "*",
            Action: "s3:*",
            Resource: [`arn:rivan:s3:::${bucket.name}`, `arn:rivan:s3:::${bucket.name}/*`],
            Condition: { StringEquals: { "s3:DataAccessPointAccount": bucket.ownerId } },
          },
        ],
      },
    },
  ];

  async function savePolicy() {
    setPolicyBusy(true);
    setPolicyError(null);
    setPolicySaved(false);
    const trimmed = policyText.trim();
    const res = await send(`/api/s3/buckets/${encodeURIComponent(bucket.name)}`, "PATCH", {
      op: "policy",
      policy: trimmed ? trimmed : null,
    } satisfies BucketOp);
    setPolicyBusy(false);
    if (!res.ok) {
      setPolicyError(res.errors?.policy ?? res.error ?? "Couldn't save bucket policy.");
      return;
    }
    setPolicyText(formatJson(trimmed || null));
    setPolicySaved(true);
    router.refresh();
  }

  async function deletePolicy() {
    setPolicyBusy(true);
    setPolicyError(null);
    setPolicySaved(false);
    const res = await send(`/api/s3/buckets/${encodeURIComponent(bucket.name)}`, "PATCH", {
      op: "policy",
      policy: null,
    } satisfies BucketOp);
    setPolicyBusy(false);
    if (!res.ok) {
      setPolicyError(res.error ?? "Couldn't delete bucket policy.");
      return;
    }
    setPolicyText("");
    setConfirmDeletePolicy(false);
    router.refresh();
  }

  async function saveCors() {
    setCorsBusy(true);
    setCorsError(null);
    setCorsSaved(false);
    const trimmed = corsText.trim();
    if (trimmed) {
      try {
        const parsed = JSON.parse(trimmed) as unknown;
        const rules = Array.isArray(parsed)
          ? parsed
          : parsed && typeof parsed === "object" && "CORSRules" in parsed
            ? (parsed as { CORSRules?: unknown }).CORSRules
            : null;
        if (!Array.isArray(rules)) {
          setCorsBusy(false);
          setCorsError('CORS configuration must be a JSON array of rules (or an object with a "CORSRules" array).');
          return;
        }
      } catch {
        setCorsBusy(false);
        setCorsError("CORS configuration must be valid JSON.");
        return;
      }
    }
    const res = await send(`/api/s3/buckets/${encodeURIComponent(bucket.name)}`, "PATCH", {
      op: "cors",
      cors: trimmed ? trimmed : null,
    } satisfies BucketOp);
    setCorsBusy(false);
    if (!res.ok) {
      setCorsError(res.errors?.cors ?? res.error ?? "Couldn't save CORS configuration.");
      return;
    }
    setCorsText(formatJson(trimmed || null));
    setCorsSaved(true);
    router.refresh();
  }

  const anyAccountOverride = BPA_FIELDS.some(
    (item) => !bucket.blockPublicAccess[item.key] && bucket.effectiveBlockPublicAccess[item.key],
  );
  const aclsDisabled = bucket.objectOwnership === "BucketOwnerEnforced";

  return (
    <div className="space-y-4">
      <Panel title="Permissions overview">
        <div className="mt-2 flex flex-wrap items-center gap-6">
          <KeyValue label="Access">
            <div className="mt-1">
              <AccessBadge access={bucket.access} />
            </div>
          </KeyValue>
          <KeyValue label="Object Ownership">{objectOwnershipLabel(bucket.objectOwnership)}</KeyValue>
        </div>
      </Panel>

      {/* Block public access */}
      <Panel
        title="Block public access (bucket settings)"
        actions={
          <button type="button" className={btn} onClick={() => setBpaModal(true)}>
            Edit
          </button>
        }
      >
        {anyAccountOverride && (
          <div
            role="note"
            className="mb-3 flex items-start gap-2 rounded-lg border-l-4 border-link bg-[#f0f7ff] px-3.5 py-2.5 text-xs text-[#0f141a]"
          >
            <Info size={15} className="mt-0.5 shrink-0 text-link" aria-hidden />
            <p>
              One or more settings below are turned off on this bucket, but are currently <b>enforced as On</b> by{" "}
              <Link href="/console/s3/account-bpa" className="font-bold text-link underline">
                Block Public Access settings for this account
              </Link>
              .
            </p>
          </div>
        )}

        <div className="mt-2 space-y-2.5 text-sm">
          {BPA_FIELDS.map((item) => {
            const bucketOn = bucket.blockPublicAccess[item.key];
            const effectiveOn = bucket.effectiveBlockPublicAccess[item.key];
            const overriddenByAccount = !bucketOn && effectiveOn;
            return (
              <div
                key={item.key}
                className="flex flex-wrap items-start justify-between gap-2 border-b border-line pb-2.5 last:border-0 last:pb-0"
              >
                <div className="min-w-0 flex-1">
                  <p className="font-medium text-[#0f141a]">{item.label}</p>
                  <p className="text-xs text-muted">{item.description}</p>
                </div>
                <div className="flex shrink-0 flex-col items-end gap-0.5">
                  <span
                    className={`inline-flex items-center gap-1 text-xs font-bold ${
                      bucketOn ? "text-[#00802f]" : "text-[#8a4b00]"
                    }`}
                  >
                    {bucketOn ? (
                      <>
                        <CheckCircle2 size={14} aria-hidden /> On
                      </>
                    ) : (
                      <>
                        <MinusCircle size={14} aria-hidden /> Off
                      </>
                    )}
                  </span>
                  {overriddenByAccount && (
                    <span className="rounded bg-[#e6f2ff] px-1.5 py-0.5 text-[11px] font-semibold text-link">
                      Overridden by account (On)
                    </span>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      </Panel>

      {/* Bucket policy */}
      <Panel
        title="Bucket policy"
        actions={
          <button
            type="button"
            className={btn}
            disabled={!bucket.policy && !policyText.trim()}
            onClick={() => setConfirmDeletePolicy(true)}
          >
            Delete
          </button>
        }
      >
        <p className="text-xs text-[#414d5c]">
          The bucket policy, written in JSON, provides access to the objects stored in this bucket. Bucket ARN:{" "}
          <code className="font-mono">{bucket.arn}</code>
        </p>

        <div className="mt-2 flex flex-wrap items-center gap-1.5">
          <span className="text-xs font-bold text-muted">Examples:</span>
          {policyExamples.map((ex) => (
            <button
              key={ex.label}
              type="button"
              className="rounded-md border border-line bg-[#f9f9fa] px-2.5 py-1 text-xs font-semibold text-link hover:bg-[#f0f7ff]"
              onClick={() => {
                setPolicyText(JSON.stringify(ex.doc, null, 2));
                setPolicyError(null);
                setPolicySaved(false);
              }}
            >
              {ex.label}
            </button>
          ))}
        </div>

        <div className="mt-3">
          <ErrorAlert message={policyError} />
          {policySaved && (
            <div
              role="status"
              className="mb-3 rounded-lg border border-[#00802f] bg-[#f2fcf3] px-3 py-2 text-sm text-[#00592b]"
            >
              Bucket policy saved.
            </div>
          )}
          <label htmlFor="s3-bucket-policy" className="sr-only">
            Bucket policy JSON
          </label>
          <textarea
            id="s3-bucket-policy"
            rows={12}
            spellCheck={false}
            className={`${field} font-mono text-xs leading-relaxed ${policyError ? fieldError : ""}`}
            placeholder={`{\n  "Version": "2012-10-17",\n  "Statement": []\n}`}
            value={policyText}
            onChange={(e) => {
              setPolicyText(e.target.value);
              setPolicySaved(false);
            }}
          />
        </div>
        <div className="mt-3 flex flex-wrap justify-end gap-2">
          <button
            type="button"
            className={btn}
            disabled={policyBusy}
            onClick={() => {
              setPolicyText(formatJson(bucket.policy));
              setPolicyError(null);
              setPolicySaved(false);
            }}
          >
            Reset
          </button>
          <button type="button" className={btnPrimary} disabled={policyBusy} onClick={savePolicy}>
            {policyBusy ? "Saving…" : "Save changes"}
          </button>
        </div>
      </Panel>

      {/* Object Ownership */}
      <Panel
        title="Object Ownership"
        actions={
          <button type="button" className={btn} onClick={() => setOwnershipModal(true)}>
            Edit
          </button>
        }
      >
        <div className="mt-2 flex items-start gap-3 text-sm">
          <Shield size={18} className="mt-0.5 shrink-0 text-link" aria-hidden />
          <div>
            <p className="font-bold">{objectOwnershipLabel(bucket.objectOwnership)}</p>
            <p className="mt-0.5 text-xs text-[#414d5c]">
              {aclsDisabled
                ? "ACLs are disabled. All objects in this bucket are owned by this account, and access is controlled exclusively through policies."
                : "ACLs are enabled. Access to this bucket and its objects can be specified using both policies and ACLs."}
            </p>
          </div>
        </div>
      </Panel>

      {/* Access control list (ACL) */}
      <Panel
        title="Access control list (ACL)"
        actions={
          <button
            type="button"
            className={btn}
            disabled={aclsDisabled}
            title={aclsDisabled ? "ACLs are disabled under Bucket owner enforced" : "Edit bucket ACL"}
            onClick={() => setAclModal(true)}
          >
            Edit
          </button>
        }
      >
        {aclsDisabled && (
          <div
            role="note"
            className="mb-3 flex items-start gap-2 rounded-lg border-l-4 border-link bg-[#f0f7ff] px-3.5 py-2.5 text-xs text-[#0f141a]"
          >
            <Info size={15} className="mt-0.5 shrink-0 text-link" aria-hidden />
            <p>
              The bucket does not allow ACLs because Object Ownership is set to <b>Bucket owner enforced</b>. To edit
              ACLs, change Object Ownership above to enable ACLs.
            </p>
          </div>
        )}
        <AclSummaryTable acl={bucket.acl} scope="bucket" />
      </Panel>

      {/* CORS */}
      <Panel
        title="Cross-origin resource sharing (CORS)"
        actions={
          <button
            type="button"
            className={btn}
            onClick={() => {
              setCorsText(CORS_EXAMPLE);
              setCorsError(null);
              setCorsSaved(false);
            }}
          >
            Insert example
          </button>
        }
      >
        <p className="text-xs text-[#414d5c]">
          The CORS configuration, written in JSON, defines a way for client web applications loaded in one domain to
          interact with resources in a different domain. Applied to object, presigned, and static website endpoints.
        </p>
        <div className="mt-3">
          <ErrorAlert message={corsError} />
          {corsSaved && (
            <div
              role="status"
              className="mb-3 rounded-lg border border-[#00802f] bg-[#f2fcf3] px-3 py-2 text-sm text-[#00592b]"
            >
              CORS configuration saved.
            </div>
          )}
          <label htmlFor="s3-bucket-cors" className="sr-only">
            CORS JSON
          </label>
          <textarea
            id="s3-bucket-cors"
            rows={8}
            spellCheck={false}
            className={`${field} font-mono text-xs leading-relaxed ${corsError ? fieldError : ""}`}
            placeholder="[]"
            value={corsText}
            onChange={(e) => {
              setCorsText(e.target.value);
              setCorsSaved(false);
            }}
          />
        </div>
        <div className="mt-3 flex flex-wrap justify-end gap-2">
          <button
            type="button"
            className={btn}
            disabled={corsBusy}
            onClick={() => {
              setCorsText(formatJson(bucket.cors));
              setCorsError(null);
              setCorsSaved(false);
            }}
          >
            Reset
          </button>
          <button
            type="button"
            className={btn}
            disabled={corsBusy}
            onClick={() => {
              setCorsText("");
              setCorsError(null);
              setCorsSaved(false);
            }}
          >
            Clear
          </button>
          <button type="button" className={btnPrimary} disabled={corsBusy} onClick={saveCors}>
            {corsBusy ? "Saving…" : "Save changes"}
          </button>
        </div>
      </Panel>

      {/* VPC gateway endpoints */}
      <Panel
        title="VPC gateway endpoints for S3"
        count={`(${endpoints.length})`}
        actions={
          <Link href="/console/vpc/endpoints" className={btn}>
            Manage VPC endpoints
          </Link>
        }
      >
        <p className="text-xs text-[#414d5c]">
          S3 Gateway VPC endpoints in <b>{bucket.region}</b> allow private traffic from your VPC route tables to reach
          Amazon S3 without traversing the internet.
        </p>
        {endpoints.length === 0 ? (
          <p className="mt-3 text-sm text-muted">
            No S3 gateway endpoints found in {bucket.region}.{" "}
            <Link href="/console/vpc/endpoints?create=1" className="text-link underline">
              Create one in the VPC console
            </Link>
            .
          </p>
        ) : (
          <div className="mt-3 overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-line text-left">
                  <th className="py-2 pr-4 font-bold">Endpoint ID</th>
                  <th className="py-2 pr-4 font-bold">VPC</th>
                  <th className="py-2 pr-4 font-bold">Route tables</th>
                </tr>
              </thead>
              <tbody>
                {endpoints.map((ep) => (
                  <tr key={ep.id} className="border-b border-line last:border-0">
                    <td className="whitespace-nowrap py-2 pr-4 font-mono text-xs">
                      <Link href="/console/vpc/endpoints" className="text-link underline">
                        {ep.id}
                      </Link>
                    </td>
                    <td className="whitespace-nowrap py-2 pr-4">
                      <Link href={`/console/vpc/vpcs/${ep.vpcId}`} className="text-link underline">
                        {ep.vpcId}
                        {ep.vpcName ? ` (${ep.vpcName})` : ""}
                      </Link>
                    </td>
                    <td className="py-2 pr-4 font-mono text-xs text-muted">
                      {ep.routeTableIds.length ? ep.routeTableIds.join(", ") : dash}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Panel>

      {bpaModal && <EditBpaModal bucket={bucket} onClose={() => setBpaModal(false)} />}
      {ownershipModal && <EditOwnershipModal bucket={bucket} onClose={() => setOwnershipModal(false)} />}
      {aclModal && <EditBucketAclModal bucket={bucket} onClose={() => setAclModal(false)} />}

      {confirmDeletePolicy && (
        <Modal
          title="Delete bucket policy"
          onClose={() => setConfirmDeletePolicy(false)}
          footer={
            <>
              <button type="button" className={btn} onClick={() => setConfirmDeletePolicy(false)}>
                Cancel
              </button>
              <button type="button" className={btnPrimary} disabled={policyBusy} onClick={deletePolicy}>
                {policyBusy ? "Deleting…" : "Delete policy"}
              </button>
            </>
          }
        >
          <p className="text-sm text-[#414d5c]">
            Remove the bucket policy from <b>{bucket.name}</b>? Access granted by this policy will stop immediately.
          </p>
        </Modal>
      )}
    </div>
  );
}

function EditBpaModal({ bucket, onClose }: { bucket: BucketView; onClose: () => void }) {
  const router = useRouter();
  const [settings, setSettings] = useState<BlockPublicAccess>({ ...bucket.blockPublicAccess });
  const [acknowledged, setAcknowledged] = useState(false);
  const [ackError, setAckError] = useState<string | undefined>(undefined);
  const [confirmWord, setConfirmWord] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const needsAck = anyPublicAllowed(settings);

  async function save() {
    setAckError(undefined);
    if (needsAck && !acknowledged) {
      setAckError("Acknowledge that turning off Block Public Access might make this bucket public.");
      return;
    }
    if (needsAck && confirmWord.trim() !== "confirm") {
      setError('Type "confirm" to save these Block Public Access settings.');
      return;
    }
    setBusy(true);
    setError(null);
    const res = await send(`/api/s3/buckets/${encodeURIComponent(bucket.name)}`, "PATCH", {
      op: "block-public-access",
      settings,
    } satisfies BucketOp);
    setBusy(false);
    if (!res.ok) {
      setError(res.error ?? "Couldn't update Block Public Access settings.");
      return;
    }
    router.refresh();
    onClose();
  }

  return (
    <Modal
      title="Edit Block Public Access (bucket settings)"
      onClose={onClose}
      wide
      footer={
        <>
          <button type="button" className={btn} onClick={onClose}>
            Cancel
          </button>
          <button
            type="button"
            className={btnPrimary}
            disabled={busy || (needsAck && confirmWord.trim() !== "confirm")}
            onClick={save}
          >
            {busy ? "Saving…" : "Save changes"}
          </button>
        </>
      }
    >
      <ErrorAlert message={error} />
      <BlockPublicAccessEditor
        value={settings}
        onChange={setSettings}
        acknowledged={acknowledged}
        onAcknowledgeChange={(v) => {
          setAcknowledged(v);
          if (v) setAckError(undefined);
        }}
        ackError={ackError}
      />
      {needsAck && (
        <label className="mt-4 block text-sm">
          To confirm these settings, type <b>confirm</b> in the field:
          <input
            className={`${field} mt-1.5`}
            value={confirmWord}
            onChange={(e) => setConfirmWord(e.target.value)}
            placeholder="confirm"
          />
        </label>
      )}
    </Modal>
  );
}

function EditOwnershipModal({ bucket, onClose }: { bucket: BucketView; onClose: () => void }) {
  const router = useRouter();
  const [ownership, setOwnership] = useState<ObjectOwnership>(bucket.objectOwnership);
  const [ack, setAck] = useState(bucket.objectOwnership !== "BucketOwnerEnforced");
  const [ackError, setAckError] = useState<string | undefined>(undefined);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function save() {
    setAckError(undefined);
    if (ownership !== "BucketOwnerEnforced" && !ack) {
      setAckError("Acknowledge that ACLs will be restored.");
      return;
    }
    setBusy(true);
    setError(null);
    const res = await send(`/api/s3/buckets/${encodeURIComponent(bucket.name)}`, "PATCH", {
      op: "object-ownership",
      objectOwnership: ownership,
    } satisfies BucketOp);
    setBusy(false);
    if (!res.ok) {
      setError(res.error ?? "Couldn't update Object Ownership.");
      return;
    }
    router.refresh();
    onClose();
  }

  return (
    <Modal
      title="Edit Object Ownership"
      onClose={onClose}
      wide
      footer={
        <>
          <button type="button" className={btn} onClick={onClose}>
            Cancel
          </button>
          <button type="button" className={btnPrimary} disabled={busy} onClick={save}>
            {busy ? "Saving…" : "Save changes"}
          </button>
        </>
      }
    >
      <ErrorAlert message={error} />
      <ObjectOwnershipEditor
        value={ownership}
        onChange={setOwnership}
        acknowledged={ack}
        onAcknowledgeChange={(v) => {
          setAck(v);
          if (v) setAckError(undefined);
        }}
        ackError={ackError}
      />
    </Modal>
  );
}

function EditBucketAclModal({ bucket, onClose }: { bucket: BucketView; onClose: () => void }) {
  const router = useRouter();
  const [acl, setAcl] = useState<Acl>(() => ({
    ...bucket.acl,
    grants: bucket.acl.grants.map((g) => ({ ...g, grantee: { ...g.grantee } })),
  }));
  const [pubAck, setPubAck] = useState(false);
  const [ackError, setAckError] = useState<string | undefined>(undefined);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function save() {
    setAckError(undefined);
    if (aclGrantsPublic(acl) && !pubAck) {
      setAckError("Confirm that you understand the effects of public ACL grants.");
      return;
    }
    setBusy(true);
    setError(null);
    const res = await send(`/api/s3/buckets/${encodeURIComponent(bucket.name)}`, "PATCH", {
      op: "acl",
      acl,
    } satisfies BucketOp);
    setBusy(false);
    if (!res.ok) {
      setError(res.error ?? "Couldn't update bucket ACL.");
      return;
    }
    router.refresh();
    onClose();
  }

  return (
    <Modal
      title="Edit Access Control List (ACL)"
      onClose={onClose}
      wide
      footer={
        <>
          <button type="button" className={btn} onClick={onClose}>
            Cancel
          </button>
          <button type="button" className={btnPrimary} disabled={busy} onClick={save}>
            {busy ? "Saving…" : "Save changes"}
          </button>
        </>
      }
    >
      <ErrorAlert message={error} />
      <AclEditor
        value={acl}
        onChange={setAcl}
        scope="bucket"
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
