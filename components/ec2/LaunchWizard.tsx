"use client";

import { InfoLink } from "@/components/console/InfoLink";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, type ReactNode } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Info,
  Plus,
} from "lucide-react";
import {
  AMIS,
  INSTANCE_TYPES,
  MAX_INSTANCES_PER_LAUNCH,
  MAX_VOLUME_GIB,
  VOLUME_TYPES,
  computeRate,
  findAmi,
  findInstanceType,
  publicIpRate,
  volumeRate,
  type VolumeType,
} from "@/lib/ec2-catalog";
import {
  defaultLaunchInput,
  validateLaunchInput,
  type LaunchErrors,
  type LaunchInput,
} from "@/lib/ec2-plan";
import type { CreatedKeyPair, Ec2LaunchOptions } from "@/lib/ec2-types";
import { ErrorAlert, send } from "@/components/vpc/ui";
import { btn, btnPrimary, field, fieldError } from "@/components/vpc/styles";
import { CreateKeyPairModal } from "./KeyPairModals";
import { formatHourly, formatMonthly } from "./format";

function buildInitialInput(options: Ec2LaunchOptions, initialAmiId?: string): LaunchInput {
  const base = defaultLaunchInput();
  const chosenAmi = (initialAmiId ? findAmi(initialAmiId) : undefined) ?? AMIS[0];
  const isWindows = chosenAmi.platform === "Windows";
  const firstVpc = options.vpcs[0]?.id ?? "";
  const vpcSubnets = options.subnets.filter((s) => s.vpcId === firstVpc);
  const firstSubnet = vpcSubnets.find((s) => s.public) ?? vpcSubnets[0];

  return {
    ...base,
    amiId: chosenAmi.id,
    volumeSize: chosenAmi.minVolumeGiB,
    vpcId: firstVpc,
    subnetId: firstSubnet?.id ?? "",
    autoAssignPublicIp: firstSubnet ? firstSubnet.public : true,
    newSecurityGroup: {
      ...base.newSecurityGroup,
      name: options.suggestedGroupName,
      description: `${options.suggestedGroupName} created by Rivan Console`,
      allowSsh: !isWindows,
      allowRdp: isWindows,
    },
  };
}

export function LaunchWizard({
  options,
  initialAmiId,
  regionName,
}: {
  options: Ec2LaunchOptions;
  initialAmiId?: string;
  regionName: string;
}) {
  const router = useRouter();
  const [input, setInput] = useState<LaunchInput>(() => buildInitialInput(options, initialAmiId));
  const [keyPairs, setKeyPairs] = useState(() => options.keyPairs);
  const [createdKeyNotice, setCreatedKeyNotice] = useState<string | null>(null);
  const [createKeyOpen, setCreateKeyOpen] = useState(false);
  const [adminSourceMode, setAdminSourceMode] = useState<"anywhere" | "custom">("anywhere");
  const [tagsOpen, setTagsOpen] = useState(false);
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [launched, setLaunched] = useState<{ instanceIds: string[]; securityGroupId?: string } | null>(null);

  const missingNetwork = options.vpcs.length === 0 || options.subnets.length === 0;
  const selectedAmi = findAmi(input.amiId) ?? AMIS[0];
  const selectedType = findInstanceType(input.instanceType) ?? INSTANCE_TYPES[0];
  const vpcSubnets = options.subnets.filter((s) => s.vpcId === input.vpcId);
  const selectedSubnet = vpcSubnets.find((s) => s.id === input.subnetId);
  const vpcSecurityGroups = options.securityGroups.filter((g) => g.vpcId === input.vpcId);

  const count = Number.isInteger(input.count) && input.count >= 1 ? input.count : 1;
  const volSize = Number.isFinite(input.volumeSize) && input.volumeSize > 0 ? input.volumeSize : selectedAmi.minVolumeGiB;
  const computeHourly = computeRate(input.instanceType, selectedAmi, options.region);
  const storageHourly = volumeRate(input.volumeType, volSize, options.region);
  const ipHourly = input.autoAssignPublicIp ? publicIpRate(options.region) : 0;
  const unitHourly = computeHourly + storageHourly + ipHourly;
  const totalHourly = unitHourly * count;

  const update = (patch: Partial<LaunchInput>) => setInput((prev) => ({ ...prev, ...patch }));
  const updateNewSg = (patch: Partial<LaunchInput["newSecurityGroup"]>) =>
    setInput((prev) => ({ ...prev, newSecurityGroup: { ...prev.newSecurityGroup, ...patch } }));

  function selectAmi(amiId: string) {
    const ami = findAmi(amiId);
    if (!ami) return;
    const isWindows = ami.platform === "Windows";
    setInput((prev) => ({
      ...prev,
      amiId: ami.id,
      volumeSize: Math.max(prev.volumeSize, ami.minVolumeGiB),
      newSecurityGroup: {
        ...prev.newSecurityGroup,
        allowSsh: !isWindows,
        allowRdp: isWindows,
      },
    }));
  }

  function selectVpc(vpcId: string) {
    const subs = options.subnets.filter((s) => s.vpcId === vpcId);
    const defaultSub = subs.find((s) => s.public) ?? subs[0];
    setInput((prev) => ({
      ...prev,
      vpcId,
      subnetId: defaultSub?.id ?? "",
      autoAssignPublicIp: defaultSub ? defaultSub.public : prev.autoAssignPublicIp,
      securityGroupIds: prev.securityGroupIds.filter((id) =>
        options.securityGroups.some((g) => g.id === id && g.vpcId === vpcId),
      ),
    }));
  }

  function toggleExistingSg(id: string) {
    setInput((prev) => {
      const has = prev.securityGroupIds.includes(id);
      if (has) return { ...prev, securityGroupIds: prev.securityGroupIds.filter((x) => x !== id) };
      if (prev.securityGroupIds.length >= 5) return prev;
      return { ...prev, securityGroupIds: [...prev.securityGroupIds, id] };
    });
  }

  function handleKeyCreated(created: CreatedKeyPair, keyType: "rsa" | "ed25519") {
    setKeyPairs((prev) => {
      if (prev.some((k) => k.name === created.name)) return prev;
      return [{ name: created.name, keyType }, ...prev];
    });
    update({ keyName: created.name });
    setCreatedKeyNotice(
      `Downloaded ${created.fileName}. Store the private key safely; Rivan Console doesn't keep a copy.`,
    );
  }

  function revealErrorSections(nextErrors: Record<string, string>) {
    if (nextErrors.tags || Object.keys(nextErrors).some((k) => k.startsWith("tag"))) {
      setTagsOpen(true);
    }
    if (nextErrors.userData || nextErrors.terminationProtection) {
      setAdvancedOpen(true);
    }
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (missingNetwork) return;

    const clientErrors: LaunchErrors = validateLaunchInput(input);
    if (Object.keys(clientErrors).length > 0) {
      const nextErrors = clientErrors as Record<string, string>;
      setErrors(nextErrors);
      revealErrorSections(nextErrors);
      setFormError("Please fix the highlighted fields before launching.");
      window.scrollTo({ top: 0, behavior: "smooth" });
      return;
    }

    setBusy(true);
    setErrors({});
    setFormError(null);
    const res = await send("/api/ec2/instances", "POST", input);
    setBusy(false);

    if (!res.ok) {
      const nextErrors = res.errors ?? {};
      setErrors(nextErrors);
      revealErrorSections(nextErrors);
      setFormError(res.error ?? "Couldn't launch the instance.");
      window.scrollTo({ top: 0, behavior: "smooth" });
      return;
    }

    const data = res as { instanceIds?: unknown; securityGroupId?: unknown };
    const instanceIds = Array.isArray(data.instanceIds) ? data.instanceIds.map(String) : [];
    const securityGroupId =
      typeof data.securityGroupId === "string" ? data.securityGroupId : undefined;
    setLaunched({ instanceIds, securityGroupId });
    router.refresh();
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  function resetForAnotherLaunch() {
    setLaunched(null);
    setErrors({});
    setFormError(null);
    setInput(buildInitialInput(options, initialAmiId));
    setAdminSourceMode("anywhere");
  }

  const fieldErr = (k: string) =>
    errors[k] ? <p className="mt-1 text-xs text-[#db0000]">{errors[k]}</p> : null;

  if (launched) {
    const n = launched.instanceIds.length;
    return (
      <div className="px-4 pb-10 pt-3 sm:px-6">
        <section className="max-w-3xl rounded-2xl border border-[#00802f]/40 bg-white p-6 shadow-sm">
          <div className="flex items-start gap-3">
            <CheckCircle2 size={24} className="mt-0.5 shrink-0 text-[#00802f]" aria-hidden />
            <div className="min-w-0 flex-1">
              <h1 className="text-xl font-bold text-[#0f141a]">
                Successfully initiated launch of {n} instance{n === 1 ? "" : "s"}
              </h1>
              <p className="mt-1 text-sm text-[#414d5c]">
                Your instance{n === 1 ? " is" : "s are"} now initializing in {regionName} ({options.region}) and will transition to <b>Running</b> shortly.
              </p>

              <div className="mt-4 rounded-xl border border-line bg-[#f9f9fa] p-4">
                <p className="text-xs font-bold uppercase tracking-wide text-muted">Instance IDs</p>
                <ul className="mt-2 space-y-1.5 text-sm">
                  {launched.instanceIds.map((id) => (
                    <li key={id}>
                      <Link
                        href={`/console/ec2/instances/${id}`}
                        className="font-mono font-bold text-link underline decoration-1 underline-offset-2"
                      >
                        {id}
                      </Link>
                    </li>
                  ))}
                </ul>
                {launched.securityGroupId && (
                  <p className="mt-3 border-t border-line pt-2 text-xs text-[#414d5c]">
                    Created security group:{" "}
                    <Link
                      href={`/console/ec2/security-groups?vpc=${input.vpcId}`}
                      className="font-mono text-link hover:underline"
                    >
                      {launched.securityGroupId}
                    </Link>
                  </p>
                )}
              </div>

              <div className="mt-5 flex flex-wrap gap-2">
                <Link href="/console/ec2/instances" className={btnPrimary}>
                  View all instances
                </Link>
                <button type="button" className={btn} onClick={resetForAnotherLaunch}>
                  Launch more
                </button>
              </div>
            </div>
          </div>
        </section>
      </div>
    );
  }

  const adminOpenToWorld =
    input.firewall === "new" &&
    (input.newSecurityGroup.allowSsh || input.newSecurityGroup.allowRdp) &&
    input.newSecurityGroup.adminSource.trim() === "0.0.0.0/0";

  return (
    <>
      <form onSubmit={submit} className="px-4 pb-12 pt-3 sm:px-6" noValidate>
      <h1 className="text-2xl font-bold">
        Launch an instance <InfoLink topic="launch-an-instance" />
      </h1>
      <p className="mt-1 max-w-3xl text-sm text-[#414d5c]">
        Rivan EC2 allows you to create virtual machines, or instances, that run on your lab VPC in {regionName} ({options.region}).
      </p>

      <div className="mt-3">
        <ErrorAlert message={formError} />
      </div>

      {missingNetwork && (
        <div
          role="alert"
          className="mb-4 flex flex-wrap items-start gap-3 rounded-xl border border-[#d4a017] bg-[#fffce9] px-4 py-3 text-sm text-[#7a5b00]"
        >
          <AlertTriangle size={18} className="mt-0.5 shrink-0" aria-hidden />
          <div className="min-w-0 flex-1">
            <p className="font-bold">A VPC with at least one subnet is required</p>
            <p className="mt-0.5">
              {options.vpcs.length === 0
                ? `You don't have any VPCs in ${regionName} yet. Create a VPC with subnets before launching an EC2 instance.`
                : `Your VPCs in ${regionName} have no subnets yet. Create a VPC with subnets (or add a subnet) before launching an EC2 instance.`}
            </p>
          </div>
          <Link href="/console/vpc/vpcs/create" className={btn}>
            Create VPC
          </Link>
        </div>
      )}

      <div className="mt-4 grid gap-6 xl:grid-cols-[minmax(0,1fr)_340px]">
        {/* Main wizard column */}
        <div className="min-w-0 space-y-5">
          {/* 1. Name and tags */}
          <WizardSection title="Name and tags">
            <label className="block text-sm">
              <span className="font-bold">Name</span>
              <span className="block text-xs text-muted">
                Creates a tag with a key of &apos;Name&apos; and the value you specify.
              </span>
              <input
                className={`${field} mt-1 max-w-xl ${errors.name ? fieldError : ""}`}
                value={input.name}
                onChange={(e) => update({ name: e.target.value })}
                placeholder="e.g. Web Server"
              />
              {fieldErr("name")}
            </label>

            <div>
              <button
                type="button"
                onClick={() => setTagsOpen((o) => !o)}
                aria-expanded={tagsOpen}
                className="flex items-center gap-1 text-sm font-bold text-link hover:underline"
              >
                {tagsOpen ? <ChevronDown size={15} /> : <ChevronRight size={15} />}
                Add additional tags ({input.tags.length})
              </button>
              {tagsOpen && (
                <div className="mt-3 space-y-2">
                  {input.tags.map((t, i) => (
                    <div key={i} className="flex flex-wrap gap-2">
                      <input
                        aria-label={`Additional tag ${i + 1} key`}
                        className={`${field} min-w-0 flex-1`}
                        placeholder="Key"
                        value={t.key}
                        onChange={(e) =>
                          update({
                            tags: input.tags.map((x, j) => (j === i ? { ...x, key: e.target.value } : x)),
                          })
                        }
                      />
                      <input
                        aria-label={`Additional tag ${i + 1} value`}
                        className={`${field} min-w-0 flex-1`}
                        placeholder="Value - optional"
                        value={t.value}
                        onChange={(e) =>
                          update({
                            tags: input.tags.map((x, j) => (j === i ? { ...x, value: e.target.value } : x)),
                          })
                        }
                      />
                      <button
                        type="button"
                        className={btn}
                        onClick={() => update({ tags: input.tags.filter((_, j) => j !== i) })}
                      >
                        Remove
                      </button>
                    </div>
                  ))}
                  <button
                    type="button"
                    className={btn}
                    disabled={input.tags.length >= 50}
                    onClick={() => update({ tags: [...input.tags, { key: "", value: "" }] })}
                  >
                    <Plus size={14} aria-hidden /> Add tag
                  </button>
                </div>
              )}
              {fieldErr("tags")}
            </div>
          </WizardSection>

          {/* 2. Application and OS Images */}
          <WizardSection title="Application and OS Images (Amazon Machine Image)">
            <p className="text-xs text-[#414d5c]">
              An AMI is a template that contains the software configuration (operating system, application server, and applications) required to launch your instance.
            </p>
            <fieldset>
              <legend className="mb-2 text-sm font-bold">Quick Start</legend>
              <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                {AMIS.map((ami) => {
                  const selected = input.amiId === ami.id;
                  return (
                    <label
                      key={ami.id}
                      className={`flex cursor-pointer flex-col justify-between rounded-xl border-2 p-3.5 text-left transition ${
                        selected
                          ? "border-link bg-[#f0f7ff]"
                          : "border-[#c6c6cd] bg-white hover:border-[#8c8c94]"
                      }`}
                    >
                      <div>
                        <div className="flex items-start justify-between gap-2">
                          <span className="flex items-center gap-2 text-sm font-bold">
                            <input
                              type="radio"
                              name="amiId"
                              checked={selected}
                              onChange={() => selectAmi(ami.id)}
                            />
                            {ami.name}
                          </span>
                        </div>
                        {ami.freeTier && (
                          <span className="mt-1.5 inline-block rounded bg-[#e6f4ea] px-1.5 py-0.5 text-[11px] font-bold text-[#00802f]">
                            Free tier eligible
                          </span>
                        )}
                        <p className="mt-1.5 text-xs text-[#414d5c]">{ami.description}</p>
                      </div>
                      <div className="mt-3 space-y-0.5 border-t border-line pt-2 text-[11px] text-muted">
                        <div className="font-mono">{ami.id}</div>
                        <div>
                          {ami.architecture} · User: <span className="font-mono">{ami.defaultUser}</span> · Min {ami.minVolumeGiB} GiB
                        </div>
                      </div>
                    </label>
                  );
                })}
              </div>
              {fieldErr("amiId")}
            </fieldset>
          </WizardSection>

          {/* 3. Instance type */}
          <WizardSection title="Instance type">
            <label className="block text-sm">
              <span className="font-bold">Instance type</span>
              <select
                className={`${field} mt-1 max-w-xl ${errors.instanceType ? fieldError : ""}`}
                value={input.instanceType}
                onChange={(e) => update({ instanceType: e.target.value })}
              >
                {INSTANCE_TYPES.map((t) => {
                  const rate = computeRate(t.name, selectedAmi, options.region);
                  return (
                    <option key={t.name} value={t.name}>
                      {t.name} — {t.vcpu} vCPU, {t.memoryGiB} GiB Memory — {formatHourly(rate)}
                      {t.freeTier ? " (Free tier eligible)" : ""}
                    </option>
                  );
                })}
              </select>
              {fieldErr("instanceType")}
            </label>
            <div className="rounded-lg bg-[#f9f9fa] px-3 py-2 text-xs text-[#414d5c]">
              <b>{selectedType.name}</b> ({selectedType.family}) · {selectedType.vcpu} vCPU ·{" "}
              {selectedType.memoryGiB} GiB memory · Network: {selectedType.network} ·{" "}
              On-demand ({selectedAmi.platform}): <b>{formatHourly(computeHourly)}</b>
            </div>
          </WizardSection>

          {/* 4. Key pair (login) */}
          <WizardSection title="Key pair (login)">
            <p className="text-xs text-[#414d5c]">
              You can use a key pair to securely connect to your instance. Ensure that you have access to the selected key pair before you launch the instance.
            </p>
            <div className="flex flex-wrap items-end gap-3">
              <label className="min-w-[220px] flex-1 text-sm">
                <span className="font-bold">Key pair name</span>
                <select
                  className={`${field} mt-1 ${errors.keyName ? fieldError : ""}`}
                  value={input.keyName}
                  onChange={(e) => update({ keyName: e.target.value })}
                >
                  <option value="">Proceed without a key pair (not recommended)</option>
                  {keyPairs.map((k) => (
                    <option key={k.name} value={k.name}>
                      {k.name} ({k.keyType.toUpperCase()})
                    </option>
                  ))}
                </select>
                {fieldErr("keyName")}
              </label>
              <button
                type="button"
                className={btn}
                onClick={() => setCreateKeyOpen(true)}
              >
                Create new key pair
              </button>
            </div>
            {createdKeyNotice && (
              <div
                role="status"
                className="flex items-start gap-2 rounded-lg border border-link/40 bg-[#f0f7ff] px-3 py-2.5 text-xs text-[#0f141a]"
              >
                <Info size={15} className="mt-0.5 shrink-0 text-link" aria-hidden />
                <span>{createdKeyNotice}</span>
              </div>
            )}
          </WizardSection>

          {/* 5. Network settings */}
          <WizardSection title="Network settings">
            <div className="grid gap-4 sm:grid-cols-2">
              <label className="block text-sm">
                <span className="font-bold">VPC</span>
                <select
                  className={`${field} mt-1 ${errors.vpcId ? fieldError : ""}`}
                  value={input.vpcId}
                  onChange={(e) => selectVpc(e.target.value)}
                  disabled={options.vpcs.length === 0}
                >
                  {options.vpcs.length === 0 && <option value="">No VPCs available</option>}
                  {options.vpcs.map((v) => (
                    <option key={v.id} value={v.id}>
                      {v.name ? `${v.name} (${v.id})` : v.id} — {v.cidr}
                    </option>
                  ))}
                </select>
                {fieldErr("vpcId")}
              </label>

              <label className="block text-sm">
                <span className="font-bold">Subnet</span>
                <select
                  className={`${field} mt-1 ${errors.subnetId ? fieldError : ""}`}
                  value={input.subnetId}
                  onChange={(e) => {
                    const sub = vpcSubnets.find((s) => s.id === e.target.value);
                    update({
                      subnetId: e.target.value,
                      autoAssignPublicIp: sub ? sub.public : input.autoAssignPublicIp,
                    });
                  }}
                  disabled={vpcSubnets.length === 0}
                >
                  {vpcSubnets.length === 0 && <option value="">No subnets in this VPC</option>}
                  {vpcSubnets.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name ? `${s.name} (${s.id})` : s.id} · {s.az} · {s.cidr} ·{" "}
                      {s.public ? "Public" : "Private"} · {s.freeIps} free IPs
                    </option>
                  ))}
                </select>
                {fieldErr("subnetId")}
              </label>
            </div>

            <label className="block max-w-xs text-sm">
              <span className="font-bold">Auto-assign public IP</span>
              <select
                className={`${field} mt-1`}
                value={input.autoAssignPublicIp ? "enable" : "disable"}
                onChange={(e) => update({ autoAssignPublicIp: e.target.value === "enable" })}
              >
                <option value="enable">Enable</option>
                <option value="disable">Disable</option>
              </select>
            </label>

            {input.autoAssignPublicIp && selectedSubnet && !selectedSubnet.public && (
              <div className="flex items-start gap-2 rounded-lg border border-[#d4a017] bg-[#fffce9] px-3 py-2.5 text-xs text-[#7a5b00]">
                <AlertTriangle size={15} className="mt-0.5 shrink-0" aria-hidden />
                <span>
                  The selected subnet ({selectedSubnet.name || selectedSubnet.id}) has no route to an internet gateway. Even with a public IP assigned, inbound internet traffic will not reach this instance.
                </span>
              </div>
            )}

            {/* Firewall (security groups) */}
            <fieldset className="border-t border-line pt-4">
              <legend className="text-sm font-bold">Firewall (security groups)</legend>
              <p className="mt-0.5 text-xs text-[#414d5c]">
                A security group is a set of firewall rules that control the traffic for your instance.
              </p>
              <div className="mt-2.5 flex flex-wrap gap-4 text-sm">
                <label className="flex cursor-pointer items-center gap-2">
                  <input
                    type="radio"
                    name="firewall"
                    checked={input.firewall === "new"}
                    onChange={() => update({ firewall: "new" })}
                  />
                  Create security group
                </label>
                <label className="flex cursor-pointer items-center gap-2">
                  <input
                    type="radio"
                    name="firewall"
                    checked={input.firewall === "existing"}
                    onChange={() => update({ firewall: "existing" })}
                  />
                  Select existing security group
                </label>
              </div>
              {fieldErr("firewall")}

              {input.firewall === "new" ? (
                <div className="mt-4 space-y-3 rounded-xl border border-line bg-[#f9f9fa] p-4">
                  <div className="grid gap-3 sm:grid-cols-2">
                    <label className="block text-sm">
                      <span className="font-bold">Security group name</span>
                      <input
                        className={`${field} mt-1 ${errors["newSecurityGroup.name"] ? fieldError : ""}`}
                        value={input.newSecurityGroup.name}
                        onChange={(e) => updateNewSg({ name: e.target.value })}
                      />
                      {fieldErr("newSecurityGroup.name")}
                    </label>
                    <label className="block text-sm">
                      <span className="font-bold">Description</span>
                      <input
                        className={`${field} mt-1 ${errors["newSecurityGroup.description"] ? fieldError : ""}`}
                        value={input.newSecurityGroup.description}
                        onChange={(e) => updateNewSg({ description: e.target.value })}
                      />
                      {fieldErr("newSecurityGroup.description")}
                    </label>
                  </div>

                  <div className="space-y-2 pt-1 text-sm">
                    <label className="flex cursor-pointer items-center gap-2">
                      <input
                        type="checkbox"
                        checked={input.newSecurityGroup.allowSsh}
                        onChange={(e) => updateNewSg({ allowSsh: e.target.checked })}
                      />
                      <span>Allow SSH traffic from (TCP port 22)</span>
                    </label>
                    <label className="flex cursor-pointer items-center gap-2">
                      <input
                        type="checkbox"
                        checked={input.newSecurityGroup.allowRdp}
                        onChange={(e) => updateNewSg({ allowRdp: e.target.checked })}
                      />
                      <span>Allow RDP traffic from (TCP port 3389)</span>
                    </label>

                    {(input.newSecurityGroup.allowSsh || input.newSecurityGroup.allowRdp) && (
                      <div className="ml-6 flex flex-wrap items-center gap-2 pt-1">
                        <label className="text-xs font-bold text-[#414d5c]">
                          Source
                          <select
                            aria-label="Admin access source type"
                            className={`${field} mt-1 w-48`}
                            value={adminSourceMode}
                            onChange={(e) => {
                              const mode = e.target.value as "anywhere" | "custom";
                              setAdminSourceMode(mode);
                              if (mode === "anywhere") updateNewSg({ adminSource: "0.0.0.0/0" });
                              else if (input.newSecurityGroup.adminSource === "0.0.0.0/0") {
                                updateNewSg({ adminSource: "" });
                              }
                            }}
                          >
                            <option value="anywhere">Anywhere (0.0.0.0/0)</option>
                            <option value="custom">Custom CIDR</option>
                          </select>
                        </label>
                        {adminSourceMode === "custom" && (
                          <label className="text-xs font-bold text-[#414d5c]">
                            CIDR block
                            <input
                              className={`${field} mt-1 w-48 font-mono font-normal ${
                                errors["newSecurityGroup.adminSource"] ? fieldError : ""
                              }`}
                              value={input.newSecurityGroup.adminSource}
                              placeholder="203.0.113.7/32"
                              onChange={(e) => updateNewSg({ adminSource: e.target.value })}
                            />
                          </label>
                        )}
                      </div>
                    )}
                    {fieldErr("newSecurityGroup.adminSource")}

                    {adminOpenToWorld && (
                      <div className="flex items-start gap-2 rounded-lg border border-[#d4a017] bg-[#fffce9] px-3 py-2 text-xs text-[#7a5b00]">
                        <AlertTriangle size={15} className="mt-0.5 shrink-0" aria-hidden />
                        <span>
                          Rules with source of <b>0.0.0.0/0</b> allow all IP addresses to access your instance. We recommend restricting SSH/RDP to known IP addresses only.
                        </span>
                      </div>
                    )}

                    <label className="flex cursor-pointer items-center gap-2 pt-1">
                      <input
                        type="checkbox"
                        checked={input.newSecurityGroup.allowHttps}
                        onChange={(e) => updateNewSg({ allowHttps: e.target.checked })}
                      />
                      <span>Allow HTTPS traffic from the internet (TCP port 443)</span>
                    </label>
                    <label className="flex cursor-pointer items-center gap-2">
                      <input
                        type="checkbox"
                        checked={input.newSecurityGroup.allowHttp}
                        onChange={(e) => updateNewSg({ allowHttp: e.target.checked })}
                      />
                      <span>Allow HTTP traffic from the internet (TCP port 80)</span>
                    </label>
                  </div>
                  {fieldErr("newSecurityGroup.rules")}
                </div>
              ) : (
                <div className="mt-3">
                  <div
                    className={`max-h-48 space-y-1.5 overflow-y-auto rounded-lg border p-3 text-sm ${
                      errors.securityGroupIds ? "border-[#db0000]" : "border-[#8c8c94]"
                    }`}
                  >
                    {vpcSecurityGroups.length === 0 ? (
                      <p className="text-muted">No security groups found in the selected VPC.</p>
                    ) : (
                      vpcSecurityGroups.map((g) => {
                        const checked = input.securityGroupIds.includes(g.id);
                        const atLimit = !checked && input.securityGroupIds.length >= 5;
                        return (
                          <label
                            key={g.id}
                            className={`flex items-start gap-2 ${atLimit ? "text-muted" : "cursor-pointer"}`}
                          >
                            <input
                              type="checkbox"
                              className="mt-1"
                              checked={checked}
                              disabled={atLimit}
                              onChange={() => toggleExistingSg(g.id)}
                            />
                            <span>
                              <span className="font-semibold">{g.name}</span>{" "}
                              <span className="font-mono text-xs text-muted">({g.id})</span>
                              {g.description && (
                                <span className="block text-xs text-muted">{g.description}</span>
                              )}
                            </span>
                          </label>
                        );
                      })
                    )}
                  </div>
                  <p className="mt-1 text-xs text-muted">
                    Choose 1 to 5 security groups ({input.securityGroupIds.length}/5 selected).
                  </p>
                  {fieldErr("securityGroupIds")}
                </div>
              )}
            </fieldset>
          </WizardSection>

          {/* 6. Configure storage */}
          <WizardSection title="Configure storage">
            <div className="grid gap-4 sm:grid-cols-2">
              <label className="block text-sm">
                <span className="font-bold">Root volume size (GiB)</span>
                <span className="block text-xs text-muted">
                  Minimum {selectedAmi.minVolumeGiB} GiB for {selectedAmi.name} (max {MAX_VOLUME_GIB.toLocaleString("en-US")} GiB). Device: <code className="font-mono">{selectedAmi.rootDevice}</code>.
                </span>
                <input
                  type="number"
                  min={selectedAmi.minVolumeGiB}
                  max={MAX_VOLUME_GIB}
                  className={`${field} mt-1 ${errors.volumeSize ? fieldError : ""}`}
                  value={input.volumeSize}
                  onChange={(e) => update({ volumeSize: Number(e.target.value) })}
                />
                {fieldErr("volumeSize")}
              </label>

              <label className="block text-sm">
                <span className="font-bold">Volume type</span>
                <span className="block text-xs text-muted">EBS General Purpose SSD</span>
                <select
                  className={`${field} mt-1 ${errors.volumeType ? fieldError : ""}`}
                  value={input.volumeType}
                  onChange={(e) => update({ volumeType: e.target.value as VolumeType })}
                >
                  {VOLUME_TYPES.map((v) => (
                    <option key={v.value} value={v.value}>
                      {v.label} — {v.iops} IOPS, {v.throughput}
                    </option>
                  ))}
                </select>
                {fieldErr("volumeType")}
              </label>
            </div>

            <label className="flex cursor-pointer items-center gap-2 text-sm">
              <input
                type="checkbox"
                checked={input.deleteOnTermination}
                onChange={(e) => update({ deleteOnTermination: e.target.checked })}
              />
              <span>Delete on termination (delete this root EBS volume when the instance is terminated)</span>
            </label>
          </WizardSection>

          {/* 7. Advanced details */}
          <section className="rounded-2xl border border-line bg-white shadow-sm">
            <button
              type="button"
              onClick={() => setAdvancedOpen((o) => !o)}
              aria-expanded={advancedOpen}
              className="flex w-full items-center gap-2 px-5 py-3.5 text-left text-lg font-bold hover:text-link"
            >
              {advancedOpen ? <ChevronDown size={18} /> : <ChevronRight size={18} />}
              Advanced details
            </button>
            {advancedOpen && (
              <div className="space-y-4 border-t border-line px-5 py-4">
                <div>
                  <label className="flex cursor-pointer items-start gap-2 text-sm">
                    <input
                      type="checkbox"
                      className="mt-1"
                      checked={input.terminationProtection}
                      onChange={(e) => update({ terminationProtection: e.target.checked })}
                    />
                    <span>
                      <span className="font-bold">Enable termination protection</span>
                      <span className="block text-xs text-muted">
                        Protect this instance from accidental termination via the console or API.
                      </span>
                    </span>
                  </label>
                  {fieldErr("terminationProtection")}
                </div>

                <label className="block text-sm">
                  <span className="font-bold">IAM instance profile</span>
                  <span className="block text-xs text-muted">
                    The instance gets the role&apos;s temporary credentials from the instance metadata service, so the AWS CLI on it works without access keys.
                  </span>
                  <select
                    className={`${field} mt-1 ${errors.iamInstanceProfile ? fieldError : ""}`}
                    value={input.iamInstanceProfile ?? ""}
                    onChange={(e) => update({ iamInstanceProfile: e.target.value })}
                  >
                    <option value="">Select</option>
                    {options.instanceProfiles.map((p) => (
                      <option key={p.name} value={p.name}>
                        {p.name}
                        {p.role && p.role !== p.name ? ` (role ${p.role})` : ""}
                      </option>
                    ))}
                  </select>
                  <span className="mt-1 block text-xs">
                    <Link className="text-link hover:underline" href="/console/iam/roles/create" target="_blank">
                      Create new IAM role
                    </Link>
                  </span>
                  {fieldErr("iamInstanceProfile")}
                </label>

                <label className="block text-sm">
                  <span className="font-bold">User data - optional</span>
                  <span className="block text-xs text-muted">
                    Shell script or cloud-init directives run at first boot (up to 16 KB).
                  </span>
                  <textarea
                    rows={5}
                    className={`${field} mt-1 font-mono text-xs ${errors.userData ? fieldError : ""}`}
                    value={input.userData}
                    onChange={(e) => update({ userData: e.target.value })}
                    placeholder={"#!/bin/bash\napt-get update && apt-get install -y nginx"}
                  />
                  {fieldErr("userData")}
                </label>
              </div>
            )}
          </section>
        </div>

        {/* Sticky Summary column */}
        <aside className="min-w-0">
          <div className="rounded-2xl border border-line bg-white p-5 shadow-sm xl:sticky xl:top-16">
            <h2 className="text-lg font-bold">Summary</h2>

            <label className="mt-3 block text-sm">
              <span className="font-bold">Number of instances</span>
              <input
                type="number"
                min={1}
                max={MAX_INSTANCES_PER_LAUNCH}
                className={`${field} mt-1 ${errors.count ? fieldError : ""}`}
                value={input.count}
                onChange={(e) => update({ count: Number(e.target.value) })}
              />
              {fieldErr("count")}
            </label>

            <dl className="mt-4 space-y-2.5 border-t border-line pt-3 text-sm">
              <div>
                <dt className="text-xs font-bold text-[#414d5c]">Software Image (AMI)</dt>
                <dd className="mt-0.5 text-[#0f141a]">
                  {selectedAmi.name}
                  <span className="block font-mono text-xs text-muted">{selectedAmi.id}</span>
                </dd>
              </div>
              <div>
                <dt className="text-xs font-bold text-[#414d5c]">Virtual server type</dt>
                <dd className="mt-0.5 text-[#0f141a]">
                  {selectedType.name} ({selectedType.vcpu} vCPU, {selectedType.memoryGiB} GiB)
                </dd>
              </div>
              <div>
                <dt className="text-xs font-bold text-[#414d5c]">Firewall (security group)</dt>
                <dd className="mt-0.5 text-[#0f141a]">
                  {input.firewall === "new"
                    ? `New: ${input.newSecurityGroup.name || "—"}`
                    : input.securityGroupIds.length
                      ? `${input.securityGroupIds.length} existing group${input.securityGroupIds.length === 1 ? "" : "s"}`
                      : "None selected"}
                </dd>
              </div>
              <div>
                <dt className="text-xs font-bold text-[#414d5c]">Storage (volumes)</dt>
                <dd className="mt-0.5 text-[#0f141a]">
                  1 volume(s) — {volSize} GiB ({input.volumeType})
                </dd>
              </div>
            </dl>

            <div className="mt-4 rounded-xl border border-line bg-[#f9f9fa] p-3 text-xs">
              <p className="font-bold text-[#0f141a]">Estimated cost ({count} × instance)</p>
              <div className="mt-1.5 space-y-1 text-[#414d5c]">
                <div className="flex justify-between gap-2">
                  <span>Compute ({input.instanceType})</span>
                  <span>{formatHourly(computeHourly * count)}</span>
                </div>
                <div className="flex justify-between gap-2">
                  <span>Storage ({volSize} GiB {input.volumeType})</span>
                  <span>{formatHourly(storageHourly * count)}</span>
                </div>
                {input.autoAssignPublicIp && (
                  <div className="flex justify-between gap-2">
                    <span>Public IPv4 address</span>
                    <span>{formatHourly(ipHourly * count)}</span>
                  </div>
                )}
              </div>
              <div className="mt-2 flex items-baseline justify-between border-t border-line pt-2 text-sm font-bold text-[#0f141a]">
                <span>Total</span>
                <span>{formatHourly(totalHourly)}</span>
              </div>
              <p className="mt-0.5 text-right text-[11px] text-muted">
                ≈ {formatMonthly(totalHourly)} (730 h/month)
              </p>
            </div>

            <div className="mt-5 flex flex-wrap justify-end gap-2">
              <Link href="/console/ec2/instances" className={btn}>
                Cancel
              </Link>
              <button
                type="submit"
                className={btnPrimary}
                disabled={busy || missingNetwork}
              >
                {busy
                  ? "Launching…"
                  : count > 1
                    ? `Launch ${count} instances`
                    : "Launch instance"}
              </button>
            </div>
          </div>
        </aside>
      </div>
      </form>

      {createKeyOpen && (
        <CreateKeyPairModal
          onClose={() => setCreateKeyOpen(false)}
          onCreated={handleKeyCreated}
        />
      )}
    </>
  );
}

function WizardSection({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="rounded-2xl border border-line bg-white shadow-sm">
      <h2 className="border-b border-line px-5 py-3.5 text-lg font-bold">{title}</h2>
      <div className="space-y-4 px-5 py-4">{children}</div>
    </section>
  );
}
