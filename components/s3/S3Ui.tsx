"use client";

import { useEffect, useRef } from "react";
import { AlertTriangle, CheckCircle2, Globe, ShieldCheck } from "lucide-react";
import type { BlockPublicAccess, BucketAccess } from "@/lib/s3-types";
import type { Tag } from "@/lib/vpc-plan";
import { btn, field, fieldError } from "@/components/vpc/styles";
import { accessTone } from "./format";

export function AccessBadge({ access }: { access: BucketAccess }) {
  const tone = accessTone(access);
  if (tone === "danger") {
    return (
      <span className="inline-flex items-center gap-1 rounded-full border border-[#f5b5b5] bg-[#fff2f2] px-2.5 py-0.5 text-xs font-bold text-[#b80000]">
        <Globe size={13} aria-hidden /> Public
      </span>
    );
  }
  if (tone === "warn") {
    return (
      <span className="inline-flex items-center gap-1 rounded-full border border-[#e7c66b] bg-[#fffce9] px-2.5 py-0.5 text-xs font-bold text-[#7a5b00]">
        <AlertTriangle size={13} aria-hidden /> Objects can be public
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1 text-xs font-medium text-[#006424]">
      <ShieldCheck size={14} aria-hidden /> Bucket and objects not public
    </span>
  );
}

export const BPA_FIELDS: { key: keyof BlockPublicAccess; label: string; description: string }[] = [
  {
    key: "blockPublicAcls",
    label: "Block public access to buckets and objects granted through new access control lists (ACLs)",
    description: "S3 will block public access permissions applied to newly added buckets or objects, and prevent the creation of new public access ACLs.",
  },
  {
    key: "ignorePublicAcls",
    label: "Block public access to buckets and objects granted through any access control lists (ACLs)",
    description: "S3 will ignore all ACLs that grant public access to buckets and objects.",
  },
  {
    key: "blockPublicPolicy",
    label: "Block public access to buckets and objects granted through new public bucket or access point policies",
    description: "S3 will block new bucket policies that grant public access to buckets and objects.",
  },
  {
    key: "restrictPublicBuckets",
    label: "Block public and cross-account access to buckets and objects through any public bucket or access point policies",
    description: "S3 will ignore public grants in existing bucket policies when serving anonymous requests.",
  },
];

export function anyPublicAllowed(bpa: BlockPublicAccess): boolean {
  return !(bpa.blockPublicAcls && bpa.ignorePublicAcls && bpa.blockPublicPolicy && bpa.restrictPublicBuckets);
}

export function BlockPublicAccessEditor({
  value,
  onChange,
  acknowledged,
  onAcknowledgeChange,
  ackError,
}: {
  value: BlockPublicAccess;
  onChange: (next: BlockPublicAccess) => void;
  acknowledged: boolean;
  onAcknowledgeChange: (v: boolean) => void;
  ackError?: string;
}) {
  const masterRef = useRef<HTMLInputElement>(null);
  const allOn = !anyPublicAllowed(value);
  const anyOn =
    value.blockPublicAcls || value.ignorePublicAcls || value.blockPublicPolicy || value.restrictPublicBuckets;

  useEffect(() => {
    if (masterRef.current) {
      masterRef.current.indeterminate = anyOn && !allOn;
    }
  }, [anyOn, allOn]);

  function setAll(on: boolean) {
    onChange({
      blockPublicAcls: on,
      ignorePublicAcls: on,
      blockPublicPolicy: on,
      restrictPublicBuckets: on,
    });
    if (on) onAcknowledgeChange(false);
  }

  return (
    <div className="space-y-3">
      <label className="flex cursor-pointer items-start gap-2.5 rounded-xl border border-line bg-[#f9f9fa] p-3 text-sm">
        <input
          ref={masterRef}
          type="checkbox"
          className="mt-0.5"
          checked={allOn}
          onChange={(e) => setAll(e.target.checked)}
        />
        <span>
          <span className="font-bold">Block all public access</span>
          <span className="mt-0.5 block text-xs text-[#414d5c]">
            Turning this setting on is the same as turning on all four settings below. Each of the following settings
            are independent of one another.
          </span>
        </span>
      </label>

      <div className="space-y-2.5 pl-4 sm:pl-6">
        {BPA_FIELDS.map((item) => (
          <label key={item.key} className="flex cursor-pointer items-start gap-2.5 text-sm">
            <input
              type="checkbox"
              className="mt-0.5"
              checked={value[item.key]}
              onChange={(e) => {
                const next = { ...value, [item.key]: e.target.checked };
                onChange(next);
                if (!anyPublicAllowed(next)) onAcknowledgeChange(false);
              }}
            />
            <span>
              <span className="font-medium text-[#0f141a]">{item.label}</span>
              <span className="mt-0.5 block text-xs text-muted">{item.description}</span>
            </span>
          </label>
        ))}
      </div>

      {!allOn && (
        <div
          role="alert"
          className="rounded-xl border border-[#d4a017] bg-[#fffce9] p-3.5 text-sm text-[#664900]"
        >
          <p className="flex items-start gap-2 font-bold">
            <AlertTriangle size={16} className="mt-0.5 shrink-0" aria-hidden />
            Turning off Block Public Access might allow public access
          </p>
          <p className="mt-1 text-xs leading-relaxed">
            Rivan recommends keeping all four Block Public Access settings turned on unless you specifically need
            anonymous read access or static website hosting.
          </p>
          <label className="mt-2.5 flex cursor-pointer items-start gap-2 text-sm font-medium text-[#0f141a]">
            <input
              type="checkbox"
              className="mt-0.5"
              checked={acknowledged}
              onChange={(e) => onAcknowledgeChange(e.target.checked)}
            />
            <span>
              I acknowledge that the current settings might result in this bucket and the objects within becoming
              public.
            </span>
          </label>
          {ackError && <p className="mt-1.5 text-xs font-bold text-[#db0000]">{ackError}</p>}
        </div>
      )}
    </div>
  );
}

export function S3TagEditor({
  tags,
  onChange,
  errors = {},
  max = 50,
}: {
  tags: Tag[];
  onChange: (next: Tag[]) => void;
  errors?: Record<string, string>;
  max?: number;
}) {
  return (
    <div>
      {errors.tags && <p className="mb-2 text-sm text-[#db0000]">{errors.tags}</p>}
      <div className="space-y-2">
        {tags.map((t, i) => (
          <div key={i}>
            <div className="flex flex-wrap items-center gap-2">
              <input
                aria-label={`Tag ${i + 1} key`}
                className={`${field} min-w-[140px] flex-1 ${errors[`tag${i}`] ? fieldError : ""}`}
                placeholder="Key"
                value={t.key}
                onChange={(e) =>
                  onChange(tags.map((x, j) => (j === i ? { ...x, key: e.target.value } : x)))
                }
              />
              <input
                aria-label={`Tag ${i + 1} value`}
                className={`${field} min-w-[140px] flex-1`}
                placeholder="Value - optional"
                value={t.value}
                onChange={(e) =>
                  onChange(tags.map((x, j) => (j === i ? { ...x, value: e.target.value } : x)))
                }
              />
              <button
                type="button"
                className={btn}
                onClick={() => onChange(tags.filter((_, j) => j !== i))}
              >
                Remove
              </button>
            </div>
            {errors[`tag${i}`] && <p className="mt-1 text-xs text-[#db0000]">{errors[`tag${i}`]}</p>}
          </div>
        ))}
      </div>
      <button
        type="button"
        className={`${btn} mt-3`}
        disabled={tags.length >= max}
        onClick={() => onChange([...tags, { key: "", value: "" }])}
      >
        Add tag
      </button>
      <p className="mt-1 text-xs text-muted">You can add {Math.max(0, max - tags.length)} more tags.</p>
    </div>
  );
}

export function StatusPill({
  ok,
  label,
}: {
  ok: boolean;
  label: string;
}) {
  return (
    <span
      className={`inline-flex items-center gap-1 text-sm ${ok ? "text-[#00802f]" : "text-muted"}`}
    >
      <CheckCircle2 size={14} aria-hidden className={ok ? "" : "opacity-50"} />
      {label}
    </span>
  );
}
