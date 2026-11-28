"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, type ReactNode } from "react";
import { Check, Circle, Lock, Shield } from "lucide-react";
import { REGIONS } from "@/lib/regions";
import type { BlockPublicAccess, CreateBucketInput } from "@/lib/s3-types";
import type { Tag } from "@/lib/vpc-plan";
import { ErrorAlert, send } from "@/components/vpc/ui";
import { btn, btnPrimary, field, fieldError } from "@/components/vpc/styles";
import { anyPublicAllowed, BlockPublicAccessEditor, S3TagEditor } from "./S3Ui";
import { bucketHref, bucketNameRules } from "./format";

export function CreateBucketForm({ defaultRegion }: { defaultRegion: string }) {
  const router = useRouter();
  const [region, setRegion] = useState(defaultRegion);
  const [name, setName] = useState("");
  const [blockPublicAccess, setBlockPublicAccess] = useState<BlockPublicAccess>({
    blockPublicAcls: true,
    ignorePublicAcls: true,
    blockPublicPolicy: true,
    restrictPublicBuckets: true,
  });
  const [acknowledged, setAcknowledged] = useState(false);
  const [ackError, setAckError] = useState<string | undefined>(undefined);
  const [versioning, setVersioning] = useState(false);
  const [tags, setTags] = useState<Tag[]>([]);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const rules = bucketNameRules(name.trim());
  const needsAck = anyPublicAllowed(blockPublicAccess);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setAckError(undefined);
    setErrors({});
    setFormError(null);

    if (needsAck && !acknowledged) {
      setAckError("Acknowledge that turning off Block Public Access might make this bucket public.");
      return;
    }

    const body: CreateBucketInput = {
      name: name.trim(),
      region,
      blockPublicAccess,
      versioning,
      tags: tags.filter((t) => t.key.trim() !== "" || t.value.trim() !== ""),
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
          Create bucket <span className="ml-1 text-xs font-bold text-link">Info</span>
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
      </Section>

      <Section title="Object Ownership">
        <div className="flex items-start gap-3 rounded-xl border border-line bg-[#f9f9fa] p-3.5 text-sm">
          <Shield size={18} className="mt-0.5 shrink-0 text-link" aria-hidden />
          <div>
            <p className="font-bold">
              ACLs disabled (recommended) <span className="ml-1 font-normal text-muted">— BucketOwnerEnforced</span>
            </p>
            <p className="mt-0.5 text-xs text-[#414d5c]">
              All objects in this bucket are owned by this account. Access to this bucket and its objects is
              specified using only bucket policies.
            </p>
          </div>
        </div>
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
          acknowledged={acknowledged}
          onAcknowledgeChange={(v) => {
            setAcknowledged(v);
            if (v) setAckError(undefined);
          }}
          ackError={ackError}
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
            <label className="flex cursor-pointer items-center gap-2">
              <input
                type="radio"
                name="versioning"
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
      </Section>

      <Section title="Tags - optional">
        <p className="text-xs text-[#414d5c]">
          You can use bucket tags to track storage costs and organize buckets.
        </p>
        <S3TagEditor tags={tags} onChange={setTags} errors={errors} />
      </Section>

      <Section title="Default encryption">
        <div className="flex items-start gap-3 rounded-xl border border-line bg-[#f9f9fa] p-3.5 text-sm">
          <Lock size={17} className="mt-0.5 shrink-0 text-[#00802f]" aria-hidden />
          <div>
            <p className="font-bold">Server-side encryption with Amazon S3 managed keys (SSE-S3)</p>
            <p className="mt-0.5 text-xs text-[#414d5c]">
              New objects stored in this bucket are automatically protected with default SSE-S3 encryption.
            </p>
          </div>
        </div>
      </Section>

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
