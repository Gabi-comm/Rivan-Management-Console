"use client";

import { InfoLink } from "@/components/console/InfoLink";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, type ReactNode } from "react";
import { AlertTriangle, Check, ChevronDown, ChevronRight, Circle } from "lucide-react";
import { REGIONS } from "@/lib/regions";
import type {
  BlockPublicAccess,
  BucketView,
  CreateBucketInput,
  EncryptionConfig,
  ObjectOwnership,
} from "@/lib/s3-types";
import type { Tag } from "@/lib/vpc-plan";
import { ErrorAlert, send } from "@/components/vpc/ui";
import { btn, btnPrimary, field, fieldError } from "@/components/vpc/styles";
import {
  anyPublicAllowed,
  BlockPublicAccessEditor,
  EncryptionEditor,
  ObjectOwnershipEditor,
  S3TagEditor,
} from "./S3Ui";
import { bucketHref, bucketNameRules } from "./format";

export function CreateBucketForm({
  defaultRegion,
  accountId,
  existingBuckets,
}: {
  defaultRegion: string;
  accountId: string;
  existingBuckets: { name: string; region: string }[];
}) {
  const router = useRouter();
  const [region, setRegion] = useState(defaultRegion);
  const [name, setName] = useState("");
  const [copySettingsFrom, setCopySettingsFrom] = useState<string>("");
  const [objectOwnership, setObjectOwnership] = useState<ObjectOwnership>("BucketOwnerEnforced");
  const [aclAck, setAclAck] = useState(false);
  const [aclAckError, setAclAckError] = useState<string | undefined>(undefined);
  const [blockPublicAccess, setBlockPublicAccess] = useState<BlockPublicAccess>({
    blockPublicAcls: true,
    ignorePublicAcls: true,
    blockPublicPolicy: true,
    restrictPublicBuckets: true,
  });
  const [bpaAck, setBpaAck] = useState(false);
  const [bpaAckError, setBpaAckError] = useState<string | undefined>(undefined);
  const [versioning, setVersioning] = useState(false);
  const [tags, setTags] = useState<Tag[]>([]);
  const [encryption, setEncryption] = useState<EncryptionConfig>({
    type: "SSE-S3",
    kmsKeyArn: null,
    bucketKey: false,
  });
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [objectLock, setObjectLock] = useState(false);
  const [lockAck, setLockAck] = useState(false);
  const [lockAckError, setLockAckError] = useState<string | undefined>(undefined);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [copyLoading, setCopyLoading] = useState(false);

  const rules = bucketNameRules(name.trim());
  const needsBpaAck = anyPublicAllowed(blockPublicAccess);
  const needsAclAck = objectOwnership !== "BucketOwnerEnforced";

  async function handleCopySettingsChange(sourceName: string) {
    setCopySettingsFrom(sourceName);
    if (!sourceName) return;
    setCopyLoading(true);
    setFormError(null);
    try {
      const res = await fetch(`/api/s3/buckets/${encodeURIComponent(sourceName)}`, { cache: "no-store" });
      if (!res.ok) {
        setFormError(`Couldn't load settings from bucket "${sourceName}".`);
        return;
      }
      const src = (await res.json()) as BucketView;
      if (src.objectOwnership) {
        setObjectOwnership(src.objectOwnership);
        setAclAck(false);
      }
      if (src.blockPublicAccess) {
        setBlockPublicAccess({ ...src.blockPublicAccess });
        setBpaAck(false);
      }
      setVersioning(src.versioning === "Enabled" || !!src.objectLock?.enabled);
      if (Array.isArray(src.tags)) {
        setTags(src.tags.map((t) => ({ ...t })));
      }
      if (src.encryption) {
        setEncryption({ ...src.encryption });
      }
      if (src.objectLock?.enabled) {
        setObjectLock(true);
        setAdvancedOpen(true);
        setLockAck(false);
      } else {
        setObjectLock(false);
      }
    } finally {
      setCopyLoading(false);
    }
  }

  function handleObjectLockChange(enabled: boolean) {
    setObjectLock(enabled);
    setLockAckError(undefined);
    if (enabled) {
      setVersioning(true);
    } else {
      setLockAck(false);
    }
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBpaAckError(undefined);
    setAclAckError(undefined);
    setLockAckError(undefined);
    setErrors({});
    setFormError(null);

    let blocked = false;
    if (needsAclAck && !aclAck) {
      setAclAckError("Acknowledge that ACLs will be enabled on this bucket.");
      blocked = true;
    }
    if (needsBpaAck && !bpaAck) {
      setBpaAckError("Acknowledge that turning off Block Public Access might make this bucket public.");
      blocked = true;
    }
    if (objectLock && !lockAck) {
      setLockAckError("Acknowledge that enabling Object Lock permanently allows objects in this bucket to be locked.");
      setAdvancedOpen(true);
      blocked = true;
    }
    if (blocked) return;

    const body: CreateBucketInput = {
      name: name.trim(),
      region,
      objectOwnership,
      blockPublicAccess,
      versioning: objectLock ? true : versioning,
      tags: tags.filter((t) => t.key.trim() !== "" || t.value.trim() !== ""),
      encryption,
      objectLock,
      ...(copySettingsFrom ? { copySettingsFrom } : {}),
    };

    setBusy(true);
    const res = await send("/api/s3/buckets", "POST", body);
    setBusy(false);

    if (!res.ok) {
      setErrors(res.errors ?? {});
      setFormError(res.error ?? "Couldn't create the bucket.");
      window.scrollTo({ top: 0, behavior: "smooth" });
      return;
    }

    const data = res as Record<string, unknown>;
    const createdName = typeof data.name === "string" ? data.name : body.name;
    router.push(bucketHref(createdName));
    router.refresh();
  }

  return (
    <form onSubmit={submit} className="max-w-4xl space-y-5 px-4 pb-10 pt-3 sm:px-6" noValidate>
      <div>
        <h1 className="text-2xl font-bold">
          Create bucket <InfoLink topic="create-bucket" />
        </h1>
        <p className="mt-1 text-sm text-[#414d5c]">
          Buckets are containers for data stored in Amazon S3.
        </p>
      </div>

      <ErrorAlert message={formError} />

      <Section title="General configuration">
        <div>
          <label htmlFor="s3-region" className="block text-sm font-bold">
            AWS Region
          </label>
          <p className="mt-0.5 text-xs text-[#414d5c]">
            Choose the Region closest to your users or lab resources to minimize latency.
          </p>
          <select
            id="s3-region"
            className={`${field} mt-1.5 max-w-md ${errors.region ? fieldError : ""}`}
            value={region}
            onChange={(e) => setRegion(e.target.value)}
          >
            {REGIONS.map((r) => (
              <option key={r.code} value={r.code}>
                {r.group} ({r.name}) {r.code}
              </option>
            ))}
          </select>
          {errors.region && <p className="mt-1 text-sm text-[#db0000]">{errors.region}</p>}
        </div>

        <div>
          <label htmlFor="s3-bucket-name" className="block text-sm font-bold">
            Bucket name
          </label>
          <p className="mt-0.5 text-xs text-[#414d5c]">
            Bucket name must be globally unique across all Rivan accounts and cannot be changed after creation.
          </p>
          <input
            id="s3-bucket-name"
            type="text"
            autoComplete="off"
            placeholder="my-lab-bucket-01"
            className={`${field} mt-1.5 max-w-md ${errors.name ? fieldError : ""}`}
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
          {errors.name && <p className="mt-1 text-sm text-[#db0000]">{errors.name}</p>}

          <ul className="mt-2.5 space-y-1 text-xs" aria-label="Bucket naming rules">
            {rules.map((r) => (
              <li
                key={r.id}
                className={`flex items-center gap-1.5 ${
                  name.length === 0 ? "text-muted" : r.ok ? "text-[#00802f]" : "text-[#b80000]"
                }`}
              >
                {name.length > 0 && r.ok ? (
                  <Check size={13} aria-hidden />
                ) : (
                  <Circle size={10} className="mx-0.5" aria-hidden />
                )}
                <span>{r.label}</span>
              </li>
            ))}
          </ul>
        </div>

        {existingBuckets.length > 0 && (
          <div className="border-t border-line pt-4">
            <label htmlFor="s3-copy-settings" className="block text-sm font-bold">
              Copy settings from existing bucket <span className="font-normal italic text-muted">- optional</span>
            </label>
            <p className="mt-0.5 text-xs text-[#414d5c]">
              Copy configuration settings (such as Block Public Access, versioning, tags, default encryption, and Object
              Ownership) from an existing bucket in your account.
            </p>
            <select
              id="s3-copy-settings"
              className={`${field} mt-1.5 max-w-md`}
              value={copySettingsFrom}
              disabled={copyLoading}
              onChange={(e) => handleCopySettingsChange(e.target.value)}
            >
              <option value="">Choose bucket (none)</option>
              {existingBuckets.map((b) => (
                <option key={b.name} value={b.name}>
                  {b.name} ({b.region})
                </option>
              ))}
            </select>
            {copySettingsFrom && (
              <p className="mt-1.5 text-xs text-link">
                {copyLoading
                  ? `Loading settings from ${copySettingsFrom}…`
                  : <>Settings from <b>{copySettingsFrom}</b> have been loaded below for review.</>}
              </p>
            )}
          </div>
        )}
      </Section>

      <Section title="Object Ownership">
        <ObjectOwnershipEditor
          value={objectOwnership}
          onChange={setObjectOwnership}
          acknowledged={aclAck}
          onAcknowledgeChange={(v) => {
            setAclAck(v);
            if (v) setAclAckError(undefined);
          }}
          ackError={aclAckError}
        />
      </Section>

      <Section title="Block Public Access settings for this bucket">
        <p className="text-xs text-[#414d5c]">
          Public access is granted to buckets and objects through access control lists (ACLs), bucket policies, or
          both. To ensure that public access to this bucket and its objects is blocked, keep Block all public access
          turned on.
        </p>
        <BlockPublicAccessEditor
          value={blockPublicAccess}
          onChange={setBlockPublicAccess}
          acknowledged={bpaAck}
          onAcknowledgeChange={(v) => {
            setBpaAck(v);
            if (v) setBpaAckError(undefined);
          }}
          ackError={bpaAckError}
        />
      </Section>

      <Section title="Bucket Versioning">
        <p className="text-xs text-[#414d5c]">
          Versioning keeps multiple variants of an object in the same bucket so you can preserve, retrieve, and
          restore every version.
        </p>
        <fieldset>
          <legend className="sr-only">Bucket Versioning</legend>
          <div className="flex flex-wrap gap-6 text-sm">
            <label className={`flex items-center gap-2 ${objectLock ? "text-muted" : "cursor-pointer"}`}>
              <input
                type="radio"
                name="versioning"
                disabled={objectLock}
                checked={!versioning}
                onChange={() => setVersioning(false)}
              />
              Disable
            </label>
            <label className="flex cursor-pointer items-center gap-2">
              <input
                type="radio"
                name="versioning"
                checked={versioning}
                onChange={() => setVersioning(true)}
              />
              Enable
            </label>
          </div>
        </fieldset>
        {objectLock && (
          <p className="text-xs text-[#414d5c]">
            Bucket Versioning is automatically enabled because Object Lock is enabled in Advanced settings.
          </p>
        )}
      </Section>

      <Section title="Tags - optional">
        <p className="text-xs text-[#414d5c]">
          You can use bucket tags to track storage costs and organize buckets.
        </p>
        <S3TagEditor tags={tags} onChange={setTags} errors={errors} />
      </Section>

      <Section title="Default encryption">
        <p className="text-xs text-[#414d5c]">
          Server-side encryption is automatically applied to new objects stored in this bucket.
        </p>
        <EncryptionEditor
          value={encryption}
          onChange={setEncryption}
          region={region}
          accountId={accountId}
          namePrefix="create-bucket-enc"
        />
      </Section>

      {/* Collapsible Advanced settings -> Object Lock */}
      <section className="rounded-2xl border border-line bg-white shadow-sm">
        <button
          type="button"
          aria-expanded={advancedOpen}
          onClick={() => setAdvancedOpen((o) => !o)}
          className="flex w-full items-center gap-2 px-5 py-3.5 text-left text-lg font-bold hover:text-link"
        >
          {advancedOpen ? <ChevronDown size={18} aria-hidden /> : <ChevronRight size={18} aria-hidden />}
          Advanced settings
        </button>
        {advancedOpen && (
          <div className="space-y-3 border-t border-line px-5 py-4">
            <div>
              <h3 className="text-sm font-bold">Object Lock</h3>
              <p className="mt-0.5 text-xs text-[#414d5c]">
                Store objects using a write-once-read-many (WORM) model to help prevent objects from being deleted or
                overwritten for a fixed amount of time or indefinitely.
              </p>
            </div>
            <fieldset className="flex flex-wrap gap-6 text-sm">
              <legend className="sr-only">Object Lock</legend>
              <label className="flex cursor-pointer items-center gap-2">
                <input
                  type="radio"
                  name="object-lock"
                  checked={!objectLock}
                  onChange={() => handleObjectLockChange(false)}
                />
                Disable
              </label>
              <label className="flex cursor-pointer items-center gap-2">
                <input
                  type="radio"
                  name="object-lock"
                  checked={objectLock}
                  onChange={() => handleObjectLockChange(true)}
                />
                Enable
              </label>
            </fieldset>

            {objectLock && (
              <div
                role="alert"
                className="rounded-xl border border-[#d4a017] bg-[#fffce9] p-3.5 text-sm text-[#664900]"
              >
                <p className="flex items-start gap-2 font-bold">
                  <AlertTriangle size={16} className="mt-0.5 shrink-0" aria-hidden />
                  Enabling Object Lock is permanent
                </p>
                <p className="mt-1 text-xs leading-relaxed">
                  Enabling Object Lock automatically enables Bucket Versioning and cannot be disabled after the bucket
                  is created.
                </p>
                <label className="mt-2.5 flex cursor-pointer items-start gap-2 text-sm font-medium text-[#0f141a]">
                  <input
                    type="checkbox"
                    className="mt-0.5"
                    checked={lockAck}
                    onChange={(e) => {
                      setLockAck(e.target.checked);
                      if (e.target.checked) setLockAckError(undefined);
                    }}
                  />
                  <span>
                    I acknowledge that enabling Object Lock will permanently allow objects in this bucket to be locked.
                  </span>
                </label>
                {lockAckError && <p className="mt-1.5 text-xs font-bold text-[#db0000]">{lockAckError}</p>}
              </div>
            )}
          </div>
        )}
      </section>

      <div className="flex flex-wrap justify-end gap-2 pt-1">
        <Link href="/console/s3" className={`${btn} border-transparent`}>
          Cancel
        </Link>
        <button type="submit" className={btnPrimary} disabled={busy}>
          {busy ? "Creating bucket…" : "Create bucket"}
        </button>
      </div>
    </form>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="rounded-2xl border border-line bg-white shadow-sm">
      <h2 className="border-b border-line px-5 py-3.5 text-lg font-bold">{title}</h2>
      <div className="space-y-4 px-5 py-4">{children}</div>
    </section>
  );
}
