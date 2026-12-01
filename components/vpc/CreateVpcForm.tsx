"use client";

import { InfoLink } from "@/components/console/InfoLink";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useMemo, useState, type ReactNode } from "react";
import { ChevronDown, ChevronRight } from "lucide-react";
import { ipCountLabel, validateBlock } from "@/lib/cidr";
import { graphFromPlan } from "@/lib/vpc-graph";
import {
  availabilityZones,
  defaultInput,
  defaultSubnetCidrs,
  planVpc,
  previewCommands,
  type EncryptionMode,
  type NatMode,
  type VpcInput,
} from "@/lib/vpc-plan";
import { ResourceMap } from "./ResourceMap";
import { CopyButton, ErrorAlert, Modal, send } from "./ui";
import { btn, btnPrimary, field, fieldError } from "./styles";

export function CreateVpcForm({ region }: { region: string }) {
  const router = useRouter();
  const azList = availabilityZones(region);
  const [input, setInput] = useState<VpcInput>(() => defaultInput(region));
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [showCode, setShowCode] = useState(false);
  const [showDetails, setShowDetails] = useState(false);
  const more = input.mode === "vpc-and-more";

  const update = (patch: Partial<VpcInput>) => setInput((i) => ({ ...i, ...patch }));
  // Changing the shape of the network resets custom subnet blocks to the defaults.
  const reshape = (patch: Partial<VpcInput>) =>
    setInput((i) => ({ ...i, ...patch, subnetCidrs: { public: [], private: [] } }));

  const plan = useMemo(() => planVpc(input), [input]);
  const graph = useMemo(() => graphFromPlan(plan, input), [plan, input]);
  const defaults = defaultSubnetCidrs(input.cidr, input.publicSubnets, input.privateSubnets);
  const cidrHint = !validateBlock(input.cidr) ? ipCountLabel(input.cidr) : null;

  function setMode(mode: VpcInput["mode"]) {
    setErrors({});
    setInput((i) => ({ ...i, mode, name: mode === "vpc-only" ? "" : i.name || "project" }));
  }

  function setAzCount(n: 1 | 2 | 3) {
    const azs = azList.slice(0, n).map((a) => a.name);
    reshape({
      azCount: n,
      azs,
      publicSubnets: input.publicSubnets ? n : 0,
      privateSubnets: input.privateSubnets ? (input.privateSubnets > input.azCount ? n * 2 : n) : 0,
    });
  }

  async function submit() {
    setBusy(true);
    setFormError(null);
    const res = await send("/api/vpc", "POST", input);
    setBusy(false);
    if (!res.ok) {
      setErrors(res.errors ?? {});
      setFormError(res.error ?? "Couldn't create the VPC.");
      window.scrollTo({ top: 0, behavior: "smooth" });
      return;
    }
    router.push(`/console/vpc/vpcs/create/result?vpcId=${(res as { vpcId?: string }).vpcId}`);
    router.refresh();
  }

  const err = (k: string) => errors[k] && <p className="mt-1 text-sm text-[#db0000]">{errors[k]}</p>;

  return (
    <div className="px-4 pb-10 sm:px-6">
      <h1 className="pt-3 text-2xl font-bold">
        Create VPC <InfoLink topic="create-vpc" />
      </h1>
      <p className="mt-1 max-w-3xl text-sm text-[#414d5c]">
        A VPC is an isolated portion of the Rivan Cloud populated by Rivan objects, such as EC2 instances.
      </p>
      <div className="mt-3">
        <ErrorAlert message={formError} />
      </div>

      <div className={`mt-2 grid gap-6 ${more ? "xl:grid-cols-[minmax(0,1fr)_minmax(0,1.3fr)]" : ""}`}>
        <div className="min-w-0 space-y-5">
          <Section title="VPC settings">
            <Group label="Resources to create" info hint="Create only the VPC resource or the VPC and other networking resources.">
              <div className="grid gap-3 sm:grid-cols-2">
                {(["vpc-only", "vpc-and-more"] as const).map((m) => (
                  <label
                    key={m}
                    className={`flex cursor-pointer items-center gap-2 rounded-xl border-2 px-3 py-2.5 text-sm ${
                      input.mode === m ? "border-link bg-[#f0f7ff]" : "border-[#c6c6cd]"
                    }`}
                  >
                    <input type="radio" name="mode" checked={input.mode === m} onChange={() => setMode(m)} />
                    {m === "vpc-only" ? "VPC only" : "VPC and more"}
                  </label>
                ))}
              </div>
            </Group>

            {more ? (
              <Group
                label="Name tag auto-generation"
                info
                hint="Enter a value for the Name tag. This value will be used to auto-generate Name tags for all resources in the VPC."
              >
                <label className="flex items-center gap-2 text-sm">
                  <input type="checkbox" checked={input.autoName} onChange={(e) => update({ autoName: e.target.checked })} />
                  Auto-generate
                </label>
                <input
                  className={`${field} mt-2 ${errors.name ? fieldError : ""}`}
                  value={input.name}
                  disabled={!input.autoName}
                  onChange={(e) => update({ name: e.target.value })}
                  aria-label="Name prefix"
                />
                {err("name")}
              </Group>
            ) : (
              <Group label="Name tag - optional" info hint="Creates a tag with a key of 'Name' and a value that you specify.">
                <input
                  className={`${field} ${errors.name ? fieldError : ""}`}
                  value={input.name}
                  placeholder="my-vpc-01"
                  onChange={(e) => update({ name: e.target.value })}
                  aria-label="Name tag"
                />
                {err("name")}
              </Group>
            )}

            <Group label="IPv4 CIDR block" info hint="Determine the starting IP and the size of your VPC using CIDR notation.">
              {!more && (
                <div className="mb-2 space-y-1 text-sm">
                  <label className="flex items-center gap-2">
                    <input type="radio" defaultChecked name="ipam" /> IPv4 CIDR manual input
                  </label>
                  <label className="flex items-center gap-2 text-muted">
                    <input type="radio" disabled name="ipam" /> IPAM-allocated IPv4 CIDR block (no IPAM pools)
                  </label>
                </div>
              )}
              <div className="flex flex-wrap items-center gap-3">
                <input
                  className={`${field} max-w-sm ${errors.cidr ? fieldError : ""}`}
                  value={input.cidr}
                  onChange={(e) => reshape({ cidr: e.target.value })}
                  onBlur={() => {
                    const e = validateBlock(input.cidr);
                    setErrors((x) => {
                      const { cidr: _drop, ...rest } = x;
                      void _drop;
                      return e ? { ...rest, cidr: e } : rest;
                    });
                  }}
                  aria-label="IPv4 CIDR"
                />
                {cidrHint && <span className="text-sm text-[#414d5c]">{cidrHint}</span>}
              </div>
              {errors.cidr ? err("cidr") : <p className="mt-1 text-xs text-muted">CIDR block size must be between /16 and /28.</p>}
            </Group>

            <Group label="IPv6 CIDR block" info>
              <RadioList
                value={input.ipv6}
                onChange={(v) => update({ ipv6: v })}
                options={[
                  ["none", "No IPv6 CIDR block"],
                  ["rivan", "Rivan-provided IPv6 CIDR block"],
                ]}
              />
            </Group>

            <Group label="Tenancy" info>
              <select
                className={`${field} max-w-sm`}
                value={input.tenancy}
                onChange={(e) => update({ tenancy: e.target.value as VpcInput["tenancy"] })}
                aria-label="Tenancy"
              >
                <option value="default">Default</option>
                <option value="dedicated">Dedicated</option>
              </select>
            </Group>

            {more ? (
              <Expander title="Encryption settings - optional">
                <EncryptionChoice value={input.encryption} onChange={(v) => update({ encryption: v })} />
              </Expander>
            ) : (
              <Group label="VPC encryption control" info hint="Audit or enforce encryption in transit for traffic in this VPC.">
                <EncryptionChoice value={input.encryption} onChange={(v) => update({ encryption: v })} />
              </Group>
            )}

            {more && (
              <>
                <Group label="Number of Availability Zones (AZs)" info hint="Choose the number of AZs in which to provision subnets. We recommend at least two AZs for high availability.">
                  <Segmented value={input.azCount} options={[1, 2, 3]} onChange={(n) => setAzCount(n as 1 | 2 | 3)} />
                  <Expander title="Customize AZs" small>
                    {input.azs.slice(0, input.azCount).map((az, i) => (
                      <label key={i} className="mt-2 block text-sm font-bold">
                        {["First", "Second", "Third"][i]} availability zone
                        <select
                          className={`${field} mt-1 font-normal`}
                          value={az}
                          onChange={(e) =>
                            reshape({ azs: input.azs.map((x, j) => (j === i ? e.target.value : x)) })
                          }
                        >
                          {azList
                            .filter((a) => a.name === az || !input.azs.slice(0, input.azCount).includes(a.name))
                            .map((a) => (
                              <option key={a.name} value={a.name}>
                                {a.id} ({a.name})
                              </option>
                            ))}
                        </select>
                      </label>
                    ))}
                    {err("azs")}
                  </Expander>
                </Group>

                <Group label="Number of public subnets" info hint="The number of public subnets to add to your VPC. Use public subnets for web applications that need to be publicly accessible over the internet.">
                  <Segmented
                    value={input.publicSubnets}
                    options={[0, input.azCount]}
                    onChange={(n) => reshape({ publicSubnets: n, nat: n === 0 && input.nat === "zonal" ? "none" : input.nat })}
                  />
                </Group>
                <Group label="Number of private subnets" info hint="The number of private subnets to add to your VPC. Use private subnets to secure backend resources that don't need public access.">
                  <Segmented
                    value={input.privateSubnets}
                    options={[0, input.azCount, input.azCount * 2]}
                    onChange={(n) => reshape({ privateSubnets: n })}
                  />
                  {(input.publicSubnets > 0 || input.privateSubnets > 0) && (
                    <Expander title="Customize subnets CIDR blocks" small>
                      {plan.subnets.map((s) => {
                        const kind = s.public ? "public" : "private";
                        const idx = Number(s.key.replace(/\D/g, "")) - 1;
                        const value = input.subnetCidrs[kind][idx] ?? defaults[kind][idx] ?? "";
                        const ips = !validateBlock(value) ? ipCountLabel(value) : null;
                        return (
                          <div key={s.key} className="mt-2">
                            <label className="block text-sm font-bold">
                              {s.public ? "Public" : "Private"} subnet CIDR block in {s.az}
                              <div className="mt-1 flex flex-wrap items-center gap-3">
                                <input
                                  className={`${field} max-w-xs font-normal ${errors[`subnet-${s.key}`] ? fieldError : ""}`}
                                  value={value}
                                  onChange={(e) => {
                                    const list = [...(input.subnetCidrs[kind].length ? input.subnetCidrs[kind] : defaults[kind])];
                                    list[idx] = e.target.value;
                                    update({ subnetCidrs: { ...input.subnetCidrs, [kind]: list } });
                                  }}
                                />
                                {ips && <span className="text-sm font-normal text-[#414d5c]">{ips}</span>}
                              </div>
                            </label>
                            {err(`subnet-${s.key}`)}
                          </div>
                        );
                      })}
                    </Expander>
                  )}
                </Group>

                <Group label="NAT gateways" info hint="Choose how to give private subnets outbound internet access. There is a charge for each NAT gateway.">
                  <RadioList<NatMode>
                    value={input.nat}
                    onChange={(v) => update({ nat: v })}
                    options={[
                      ["none", "None"],
                      ["regional", "Regional - new", "One NAT gateway that serves every AZ."],
                      ["zonal", "Zonal", input.publicSubnets ? "One NAT gateway per AZ, in each public subnet." : "Needs public subnets.", input.publicSubnets === 0],
                    ]}
                  />
                  {input.nat !== "none" && input.privateSubnets > 0 && (
                    <p className="mt-2 rounded-lg bg-[#fffce9] px-3 py-2 text-xs text-[#7a5b00]">
                      NAT gateways and their Elastic IPs are billed hourly and show up in Cost and usage.
                    </p>
                  )}
                  {err("nat")}
                </Group>

                <Group label="VPC endpoints" info hint="Endpoints can help reduce NAT gateway charges and improve security by accessing S3 directly from the VPC.">
                  <RadioList
                    value={input.s3Endpoint ? "s3" : "none"}
                    onChange={(v) => update({ s3Endpoint: v === "s3" })}
                    options={[
                      ["none", "None"],
                      ["s3", "S3 Gateway"],
                    ]}
                  />
                </Group>

                <Group label="DNS options" info>
                  <label className="flex items-center gap-2 text-sm">
                    <input
                      type="checkbox"
                      checked={input.dnsHostnames}
                      disabled={!input.dnsResolution}
                      onChange={(e) => update({ dnsHostnames: e.target.checked })}
                    />
                    Enable DNS hostnames
                  </label>
                  <label className="mt-1 flex items-center gap-2 text-sm">
                    <input
                      type="checkbox"
                      checked={input.dnsResolution}
                      onChange={(e) => update({ dnsResolution: e.target.checked, dnsHostnames: e.target.checked && input.dnsHostnames })}
                    />
                    Enable DNS resolution
                  </label>
                </Group>

                <Expander title="Additional tags">
                  <TagEditor input={input} update={update} errors={errors} />
                </Expander>
              </>
            )}
          </Section>

          {!more && (
            <Section title="Tags">
              <p className="mb-3 text-sm text-[#414d5c]">
                A tag is a label that you assign to a Rivan resource. Each tag consists of a key and an optional value.
              </p>
              {input.name.trim() && (
                <div className="mb-2 grid grid-cols-2 gap-2 text-sm">
                  <input className={field} value="Name" disabled aria-label="Key" />
                  <input className={field} value={input.name} disabled aria-label="Value" />
                </div>
              )}
              <TagEditor input={input} update={update} errors={errors} />
            </Section>
          )}

          <div className="flex flex-wrap justify-end gap-2">
            <Link href="/console/vpc/vpcs" className={`${btn} border-transparent`}>
              Cancel
            </Link>
            <button className={btn} onClick={() => setShowCode(true)}>
              Preview code
            </button>
            <button className={btnPrimary} disabled={busy} onClick={submit}>
              {busy ? "Creating…" : "Create VPC"}
            </button>
          </div>
        </div>

        {more && (
          <div className="min-w-0">
            <div className="sticky top-16 rounded-2xl border border-line bg-white shadow-sm">
              <div className="flex flex-wrap items-center gap-3 px-5 py-4">
                <h2 className="text-lg font-bold">Preview</h2>
                <label className="ml-auto flex items-center gap-2 text-sm">
                  <input type="checkbox" checked={showDetails} onChange={(e) => setShowDetails(e.target.checked)} />
                  Show details
                </label>
              </div>
              <div className="bg-[#eeedea] p-4">
                <ResourceMap graph={graph} showDetails={showDetails} compact />
              </div>
            </div>
          </div>
        )}
      </div>

      {showCode && (
        <Modal
          title="Preview code"
          wide
          onClose={() => setShowCode(false)}
          footer={<button className={btnPrimary} onClick={() => setShowCode(false)}>Close</button>}
        >
          <div className="mb-2 flex items-center justify-between text-sm">
            <span>Rivan CLI commands for this VPC (run them in RivanShell)</span>
            <CopyButton value={previewCommands(input, region)} label="Copy" />
          </div>
          <pre className="overflow-x-auto rounded-lg bg-[#0f141a] p-4 text-xs leading-relaxed text-[#d1d5db]">
            {previewCommands(input, region)}
          </pre>
        </Modal>
      )}
    </div>
  );
}

/* ---------- small form pieces ---------- */

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="rounded-2xl border border-line bg-white shadow-sm">
      <h2 className="border-b border-line px-5 py-3.5 text-lg font-bold">{title}</h2>
      <div className="space-y-5 px-5 py-4">{children}</div>
    </section>
  );
}

function Group({ label, hint, info, children }: { label: string; hint?: string; info?: boolean; children: ReactNode }) {
  return (
    <div>
      <p className="text-sm font-bold">
        {label}
        {info && <InfoLink title={label} variant="dotted" />}
      </p>
      {hint && <p className="mb-2 text-xs text-[#414d5c]">{hint}</p>}
      {!hint && <div className="mb-1.5" />}
      {children}
    </div>
  );
}

function Expander({ title, children, small }: { title: string; children: ReactNode; small?: boolean }) {
  const [open, setOpen] = useState(false);
  return (
    <div className={small ? "mt-2" : ""}>
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        className={`flex items-center gap-1 font-bold hover:text-link ${small ? "text-sm" : "text-base"}`}
      >
        {open ? <ChevronDown size={16} /> : <ChevronRight size={16} />} {title}
      </button>
      {open && <div className="mt-2 pl-5">{children}</div>}
    </div>
  );
}

function Segmented({ value, options, onChange }: { value: number; options: number[]; onChange: (n: number) => void }) {
  const unique = [...new Set(options)];
  return (
    <div className="inline-flex overflow-hidden rounded-lg border border-[#8c8c94]">
      {unique.map((o, i) => (
        <button
          key={o}
          type="button"
          aria-pressed={value === o}
          onClick={() => onChange(o)}
          className={`min-w-14 px-4 py-1 text-sm font-bold ${i > 0 ? "border-l border-[#8c8c94]" : ""} ${
            value === o ? "bg-[#0f141a] text-white" : "bg-white hover:bg-[#f3f3f7]"
          }`}
        >
          {o}
        </button>
      ))}
    </div>
  );
}

function RadioList<T extends string>({
  value,
  onChange,
  options,
}: {
  value: T;
  onChange: (v: T) => void;
  options: [T, string, string?, boolean?][];
}) {
  return (
    <div className="space-y-1.5">
      {options.map(([v, label, desc, disabled]) => (
        <label key={v} className={`flex items-start gap-2 text-sm ${disabled ? "text-[#8c8c94]" : "cursor-pointer"}`}>
          <input type="radio" className="mt-1" checked={value === v} disabled={disabled} onChange={() => onChange(v)} />
          <span>
            {label}
            {desc && <span className="block text-xs text-muted">{desc}</span>}
          </span>
        </label>
      ))}
    </div>
  );
}

function EncryptionChoice({ value, onChange }: { value: EncryptionMode; onChange: (v: EncryptionMode) => void }) {
  return (
    <RadioList<EncryptionMode>
      value={value}
      onChange={onChange}
      options={[
        ["none", "None"],
        ["monitor", "Monitor mode", "See the encryption status of traffic in this VPC."],
        ["enforce", "Enforce mode", "Allow only resources that encrypt traffic in transit."],
      ]}
    />
  );
}

function TagEditor({
  input,
  update,
  errors,
}: {
  input: VpcInput;
  update: (p: Partial<VpcInput>) => void;
  errors: Record<string, string>;
}) {
  const setTag = (i: number, k: "key" | "value", v: string) =>
    update({ tags: input.tags.map((t, j) => (j === i ? { ...t, [k]: v } : t)) });
  return (
    <div>
      {input.tags.map((t, i) => (
        <div key={i} className="mb-2">
          <div className="flex flex-wrap gap-2">
            <input
              className={`${field} min-w-0 flex-1 ${errors[`tag${i}`] ? fieldError : ""}`}
              placeholder="Key"
              value={t.key}
              onChange={(e) => setTag(i, "key", e.target.value)}
              aria-label="Tag key"
            />
            <input
              className={`${field} min-w-0 flex-1`}
              placeholder="Value - optional"
              value={t.value}
              onChange={(e) => setTag(i, "value", e.target.value)}
              aria-label="Tag value"
            />
            <button type="button" className={btn} onClick={() => update({ tags: input.tags.filter((_, j) => j !== i) })}>
              Remove
            </button>
          </div>
          {errors[`tag${i}`] && <p className="mt-1 text-sm text-[#db0000]">{errors[`tag${i}`]}</p>}
        </div>
      ))}
      <button
        type="button"
        className={btn}
        disabled={input.tags.length >= 50}
        onClick={() => update({ tags: [...input.tags, { key: "", value: "" }] })}
      >
        Add tag
      </button>
      <p className="mt-1 text-xs text-muted">You can add {50 - input.tags.length} more tags.</p>
    </div>
  );
}
