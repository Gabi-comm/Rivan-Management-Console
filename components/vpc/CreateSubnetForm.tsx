"use client";

import { InfoLink } from "@/components/console/InfoLink";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { cidrSize, formatCidr, ipCountLabel, overlaps, parseCidr } from "@/lib/cidr";
import { availabilityZones, type Tag } from "@/lib/vpc-plan";
import { ErrorAlert, send } from "./ui";
import { btn, btnPrimary, field, fieldError } from "./styles";

export type VpcChoice = { id: string; name: string; cidrs: string[]; subnetCidrs: string[] };
type Draft = { name: string; az: string; block: string; cidr: string; tags: Tag[] };

/** First free block (/24, or smaller for small VPCs) inside `block`, skipping used ranges. */
function suggest(block: string, used: string[]): string {
  const b = parseCidr(block);
  if (!b) return "";
  const prefix = Math.min(Math.max(b.prefix, 24), 28);
  const step = 2 ** (32 - prefix);
  for (let base = b.base; base < b.base + cidrSize(b); base += step) {
    const c = { base, prefix };
    const clash = used.some((u) => {
      const p = parseCidr(u);
      return p && overlaps(p, c);
    });
    if (!clash) return formatCidr(c);
  }
  return "";
}

function blank(v: VpcChoice, current: Draft[]): Draft {
  const used = [...v.subnetCidrs, ...current.map((d) => d.cidr)];
  return { name: "", az: "", block: v.cidrs[0], cidr: suggest(v.cidrs[0], used), tags: [] };
}

export function CreateSubnetForm({ region, vpcs, initialVpc }: { region: string; vpcs: VpcChoice[]; initialVpc?: string }) {
  const router = useRouter();
  const azs = availabilityZones(region);
  const [vpcId, setVpcId] = useState(initialVpc && vpcs.some((v) => v.id === initialVpc) ? initialVpc : "");
  const vpc = vpcs.find((v) => v.id === vpcId);
  const [drafts, setDrafts] = useState<Draft[]>(() => (vpc ? [blank(vpc, [])] : []));
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  function chooseVpc(id: string) {
    setVpcId(id);
    setErrors({});
    setFormError(null);
    const v = vpcs.find((x) => x.id === id);
    setDrafts(v ? [blank(v, [])] : []);
  }

  const set = (i: number, patch: Partial<Draft>) => setDrafts((ds) => ds.map((d, j) => (j === i ? { ...d, ...patch } : d)));

  async function create() {
    setBusy(true);
    setFormError(null);
    const res = await send("/api/vpc/subnets", "POST", {
      vpcId,
      subnets: drafts.map((d) => ({ name: d.name, az: d.az, cidr: d.cidr, tags: d.tags })),
    });
    setBusy(false);
    if (!res.ok) {
      setErrors(res.errors ?? {});
      setFormError(res.error ?? "Couldn't create the subnet.");
      return;
    }
    const ids = (res as { ids?: string[] }).ids ?? [];
    router.push(`/console/vpc/subnets?vpc=${vpcId}${ids.length === 1 ? `&id=${ids[0]}` : ""}`);
    router.refresh();
  }

  const err = (k: string) => (errors[k] ? <p className="mt-1 text-sm font-normal text-[#db0000]">{errors[k]}</p> : null);
  const hint = "block text-xs font-normal text-[#414d5c]";

  return (
    <div className="mx-auto max-w-[1620px] px-4 pb-10 sm:px-6 xl:px-24">
      <h1 className="pt-3 text-2xl font-bold">
        Create subnet <InfoLink topic="create-subnet" />
      </h1>
      <div className="mt-3">
        <ErrorAlert message={formError} />
      </div>

      <section className="mt-2 rounded-2xl border border-line bg-white px-5 py-4 shadow-sm">
        <h2 className="text-lg font-bold">VPC</h2>
        <label className="mt-2 block text-sm font-bold">
          VPC ID
          <span className={hint}>Create subnets in this VPC.</span>
          <select
            className={`${field} mt-1 max-w-3xl font-normal ${vpcId ? "" : "italic text-[#656871]"} ${errors.vpcId ? fieldError : ""}`}
            value={vpcId}
            onChange={(e) => chooseVpc(e.target.value)}
          >
            <option value="">Select a VPC</option>
            {vpcs.map((v) => (
              <option key={v.id} value={v.id}>
                {v.name ? `${v.id} (${v.name})` : v.id}
              </option>
            ))}
          </select>
          {err("vpcId")}
        </label>
        {vpc && (
          <div className="mt-3 text-sm">
            <p className="font-bold">Associated VPC CIDRs</p>
            <p className="text-xs text-[#414d5c]">IPv4 CIDRs</p>
            {vpc.cidrs.map((c) => (
              <p key={c}>{c}</p>
            ))}
          </div>
        )}
      </section>

      <section className="mt-4 rounded-2xl border border-line bg-white px-5 py-4 shadow-sm">
        <h2 className="text-lg font-bold">Subnet settings</h2>
        <p className="text-sm text-[#414d5c]">Specify the CIDR blocks and Availability Zone for the subnet.</p>
        {!vpc && <p className="mt-4 text-sm">Select a VPC first to create new subnets.</p>}
        {vpc &&
          drafts.map((d, i) => {
            const k = `subnet${i}`;
            const others = [...vpc.subnetCidrs, ...drafts.filter((_, j) => j !== i).map((x) => x.cidr)];
            return (
              <div key={i} className="mt-4 rounded-xl border border-[#c6c6cd] p-4">
                <p className="text-sm font-bold">
                  Subnet {i + 1} of {drafts.length}
                </p>
                <div className="mt-3 grid gap-4 md:grid-cols-2">
                  <label className="block text-sm font-bold">
                    Subnet name
                    <span className={hint}>Create a tag with a key of Name and a value that you specify.</span>
                    <input
                      className={`${field} mt-1 font-normal ${errors[`${k}.name`] ? fieldError : ""}`}
                      value={d.name}
                      placeholder="my-subnet-01"
                      onChange={(e) => set(i, { name: e.target.value })}
                    />
                    {err(`${k}.name`)}
                  </label>
                  <label className="block text-sm font-bold">
                    Availability Zone
                    <span className={hint}>Choose the zone for your subnet, or let Rivan choose one for you.</span>
                    <select
                      className={`${field} mt-1 font-normal ${errors[`${k}.az`] ? fieldError : ""}`}
                      value={d.az}
                      onChange={(e) => set(i, { az: e.target.value })}
                    >
                      <option value="">No preference</option>
                      {azs.map((a) => (
                        <option key={a.name} value={a.name}>
                          {a.id} ({a.name})
                        </option>
                      ))}
                    </select>
                    {err(`${k}.az`)}
                  </label>
                  <label className="block text-sm font-bold">
                    IPv4 VPC CIDR block
                    <span className={hint}>Choose the VPC IPv4 CIDR block for the subnet.</span>
                    <select
                      className={`${field} mt-1 font-normal`}
                      value={d.block}
                      onChange={(e) => set(i, { block: e.target.value, cidr: suggest(e.target.value, others) })}
                    >
                      {vpc.cidrs.map((c) => (
                        <option key={c} value={c}>
                          {c}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="block text-sm font-bold">
                    IPv4 subnet CIDR block
                    <span className={hint}>Block size must be between /16 and /28.</span>
                    <span className="mt-1 flex items-center gap-3">
                      <input
                        className={`${field} font-normal ${errors[`${k}.cidr`] ? fieldError : ""}`}
                        value={d.cidr}
                        onChange={(e) => set(i, { cidr: e.target.value })}
                      />
                      <span className="whitespace-nowrap text-sm font-normal text-[#414d5c]">{ipCountLabel(d.cidr) ?? ""}</span>
                    </span>
                    {err(`${k}.cidr`)}
                  </label>
                </div>
                <div className="mt-4">
                  <p className="text-sm font-bold">Tags - optional</p>
                  {d.tags.map((t, j) => (
                    <div key={j} className="mt-2 flex flex-wrap gap-2">
                      <input
                        aria-label="Tag key"
                        className={`${field} min-w-0 flex-1`}
                        placeholder="Key"
                        value={t.key}
                        onChange={(e) => set(i, { tags: d.tags.map((x, n) => (n === j ? { ...x, key: e.target.value } : x)) })}
                      />
                      <input
                        aria-label="Tag value"
                        className={`${field} min-w-0 flex-1`}
                        placeholder="Value - optional"
                        value={t.value}
                        onChange={(e) => set(i, { tags: d.tags.map((x, n) => (n === j ? { ...x, value: e.target.value } : x)) })}
                      />
                      <button type="button" className={btn} onClick={() => set(i, { tags: d.tags.filter((_, n) => n !== j) })}>
                        Remove
                      </button>
                    </div>
                  ))}
                  {err(`${k}.tags`)}
                  <button
                    type="button"
                    className={`${btn} mt-2`}
                    disabled={d.tags.length >= 49}
                    onClick={() => set(i, { tags: [...d.tags, { key: "", value: "" }] })}
                  >
                    Add new tag
                  </button>
                  <p className="mt-1 text-xs text-muted">You can add {49 - d.tags.length} more tags.</p>
                </div>
                {drafts.length > 1 && (
                  <button type="button" className={`${btn} mt-4`} onClick={() => setDrafts((ds) => ds.filter((_, j) => j !== i))}>
                    Remove
                  </button>
                )}
              </div>
            );
          })}
        <button
          type="button"
          className={`${btn} mt-4`}
          disabled={!vpc || drafts.length >= 20}
          onClick={() => vpc && setDrafts((ds) => [...ds, blank(vpc, ds)])}
        >
          Add new subnet
        </button>
      </section>

      <div className="mt-4 flex justify-end gap-2">
        <Link href="/console/vpc/subnets" className={`${btn} border-transparent`}>
          Cancel
        </Link>
        <button className={btnPrimary} disabled={busy || !vpc || !drafts.length} onClick={create}>
          {busy ? "Creating…" : "Create subnet"}
        </button>
      </div>
    </div>
  );
}
