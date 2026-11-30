"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useState } from "react";
import { AlertTriangle, Check, CheckCircle2, Circle } from "lucide-react";
import {
  EKS_ROUTES,
  type EksAddonCatalogItem,
  type EksAddonName,
  type EksAvailability,
  type EksCatalog,
  type EksCreateClusterInput,
  type EksCreateClusterResponse,
  type EksEndpointAccess,
  type EksLimits,
  type EksVersionInfo,
} from "@/lib/eks-types";
import type { Tag } from "@/lib/vpc-plan";
import { ErrorAlert } from "@/components/vpc/ui";
import { btn, btnPrimary, field, fieldError } from "@/components/vpc/styles";
import {
  EksLimitBanner,
  EksLimitsBar,
  EksSection,
  EksTagEditor,
  EksUnavailableBanner,
} from "./EksUi";
import {
  clusterHref,
  clusterNameRules,
  dash,
  eksSend,
  endpointAccessLabel,
  formatHourly,
  formatMonthly,
  isLimitError,
} from "./format";
import type { EksNetworkOptions } from "./network-options";

const STEPS = [
  { id: 1, title: "Configure cluster", short: "Configure" },
  { id: 2, title: "Specify networking", short: "Networking" },
  { id: 3, title: "Select add-ons", short: "Add-ons" },
  { id: 4, title: "Review and create", short: "Review" },
] as const;

const FALLBACK_VERSIONS: EksVersionInfo[] = [
  { version: "1.33", supportType: "STANDARD", hourlyRate: 0.1, default: true },
  { version: "1.32", supportType: "STANDARD", hourlyRate: 0.1, default: false },
  { version: "1.31", supportType: "EXTENDED", hourlyRate: 0.6, default: false },
];

const FALLBACK_ADDONS: EksAddonCatalogItem[] = [
  {
    name: "vpc-cni",
    description: "Amazon VPC CNI networking plugin for pod networking (installed and fixed).",
    fixed: true,
    default: true,
  },
  {
    name: "coredns",
    description: "Cluster DNS service for Kubernetes service discovery.",
    fixed: false,
    default: true,
  },
  {
    name: "kube-proxy",
    description: "Maintains network rules on nodes for Kubernetes Services.",
    fixed: false,
    default: true,
  },
  {
    name: "metrics-server",
    description: "Cluster-wide aggregator of resource usage data for pods and nodes.",
    fixed: false,
    default: false,
  },
];

const ENDPOINT_OPTIONS: { value: EksEndpointAccess; title: string; hint: string }[] = [
  {
    value: "private",
    title: "Private",
    hint: "API server is reachable only inside rivanshell-net (https://rivaneks-<id>:6443).",
  },
  {
    value: "public-and-private",
    title: "Public and private",
    hint: "API server is reachable inside rivanshell-net and published on a host VM port.",
  },
  {
    value: "public",
    title: "Public",
    hint: "Publishes the API server on a host VM port while keeping the internal endpoint.",
  },
];

function defaultSubnetsForVpc(network: EksNetworkOptions, vpcId: string): string[] {
  const inVpc = network.subnets.filter((s) => s.vpcId === vpcId);
  const picked: string[] = [];
  const seenAzs = new Set<string>();
  for (const s of inVpc) {
    if (s.az && !seenAzs.has(s.az)) {
      seenAzs.add(s.az);
      picked.push(s.id);
    }
    if (picked.length >= 2) break;
  }
  return picked;
}

function pickInitialVpcId(network: EksNetworkOptions): string {
  for (const v of network.vpcs) {
    const azs = new Set(network.subnets.filter((s) => s.vpcId === v.id && s.az).map((s) => s.az));
    if (azs.size >= 2) return v.id;
  }
  return network.vpcs[0]?.id ?? "";
}

export function CreateClusterWizard({
  network,
  region,
  accountId,
}: {
  network: EksNetworkOptions;
  region: string;
  accountId: string;
}) {
  const router = useRouter();
  const initialVpcId = useMemo(() => pickInitialVpcId(network), [network]);

  const [step, setStep] = useState<number>(1);
  const [availability, setAvailability] = useState<EksAvailability | null>(null);
  const [limits, setLimits] = useState<EksLimits | null>(null);
  const [versions, setVersions] = useState<EksVersionInfo[]>(FALLBACK_VERSIONS);
  const [addonCatalog, setAddonCatalog] = useState<EksAddonCatalogItem[]>(FALLBACK_ADDONS);
  const [catalogError, setCatalogError] = useState<string | null>(null);

  const [name, setName] = useState("");
  const [version, setVersion] = useState("1.33");
  const [versionTouched, setVersionTouched] = useState(false);
  const [roleArn, setRoleArn] = useState("");
  const [tags, setTags] = useState<Tag[]>([]);

  const [vpcId, setVpcId] = useState(initialVpcId);
  const [subnetIds, setSubnetIds] = useState<string[]>(() =>
    initialVpcId ? defaultSubnetsForVpc(network, initialVpcId) : [],
  );
  const [securityGroupIds, setSecurityGroupIds] = useState<string[]>([]);
  const [endpointAccess, setEndpointAccess] = useState<EksEndpointAccess>("private");

  const [selectedAddons, setSelectedAddons] = useState<EksAddonName[]>(["coredns", "kube-proxy"]);
  const [addonsTouched, setAddonsTouched] = useState(false);

  const [errors, setErrors] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [limitError, setLimitError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let active = true;
    (async () => {
      const res = await eksSend(EKS_ROUTES.catalog, "GET");
      if (!active) return;
      if (!res.ok) {
        setCatalogError(res.error ?? "Couldn't load EKS catalog; showing default options.");
        return;
      }
      const data = res as unknown as EksCatalog & { availability?: EksAvailability };
      setCatalogError(null);
      if (data.availability) setAvailability(data.availability);
      if (data.limits) setLimits(data.limits);
      if (Array.isArray(data.versions) && data.versions.length > 0) {
        setVersions(data.versions);
        if (!versionTouched) {
          const def = data.versions.find((v) => v.default) ?? data.versions[0];
          setVersion(def.version);
        }
      }
      if (Array.isArray(data.addons) && data.addons.length > 0) {
        setAddonCatalog(data.addons);
        if (!addonsTouched) {
          setSelectedAddons(data.addons.filter((a) => !a.fixed && a.default).map((a) => a.name));
        }
      }
    })();
    return () => {
      active = false;
    };
  }, [addonsTouched, versionTouched]);

  const rules = clusterNameRules(name.trim());
  const vpcSubnets = useMemo(
    () => network.subnets.filter((s) => s.vpcId === vpcId),
    [network.subnets, vpcId],
  );
  const vpcSgs = useMemo(
    () => network.securityGroups.filter((g) => g.vpcId === vpcId),
    [network.securityGroups, vpcId],
  );
  const selectedSubnetAzs = useMemo(() => {
    const azs = new Set<string>();
    for (const id of subnetIds) {
      const found = vpcSubnets.find((s) => s.id === id);
      if (found?.az) azs.add(found.az);
    }
    return azs;
  }, [subnetIds, vpcSubnets]);

  const selectedVersionInfo = versions.find((v) => v.version === version) ?? versions[0];
  const unavailable = availability !== null && !availability.enabled;
  const clusterLimitReached = Boolean(limits && limits.usage.clusters >= limits.clustersPerAccount);

  function changeVpc(nextVpcId: string) {
    setVpcId(nextVpcId);
    setSubnetIds(defaultSubnetsForVpc(network, nextVpcId));
    setSecurityGroupIds([]);
    setErrors((prev) => {
      const copy = { ...prev };
      delete copy.vpcId;
      delete copy.subnetIds;
      return copy;
    });
  }

  function toggleSubnet(id: string) {
    setSubnetIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
    setErrors((prev) => {
      const copy = { ...prev };
      delete copy.subnetIds;
      return copy;
    });
  }

  function toggleSecurityGroup(id: string) {
    setSecurityGroupIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  }

  function toggleAddon(addonName: EksAddonName) {
    setAddonsTouched(true);
    setSelectedAddons((prev) =>
      prev.includes(addonName) ? prev.filter((x) => x !== addonName) : [...prev, addonName],
    );
  }

  function validateStep(targetStep: number): boolean {
    const nextErrors: Record<string, string> = {};
    if (targetStep === 1) {
      const trimmed = name.trim();
      if (!trimmed) {
        nextErrors.name = "Enter a cluster name.";
      } else if (!clusterNameRules(trimmed).every((r) => r.ok)) {
        nextErrors.name =
          "Cluster name must be 1–100 characters, start with a letter or number, and use only letters, numbers, hyphens, or underscores.";
      }
      tags.forEach((t, i) => {
        if (!t.key.trim() && t.value.trim()) {
          nextErrors[`tag${i}`] = "Enter a tag key or remove the row.";
        }
      });
    } else if (targetStep === 2) {
      if (!vpcId) {
        nextErrors.vpcId = "Select a VPC.";
      }
      if (subnetIds.length < 2 || selectedSubnetAzs.size < 2) {
        nextErrors.subnetIds = "Select at least 2 subnets in 2 different Availability Zones.";
      }
    }
    setErrors(nextErrors);
    return Object.keys(nextErrors).length === 0;
  }

  function goNext() {
    if (!validateStep(step)) return;
    setStep((s) => Math.min(4, s + 1));
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  function goToStep(target: number) {
    if (target < step) {
      setStep(target);
      return;
    }
    if (target === step) return;
    for (let s = step; s < target; s++) {
      if (!validateStep(s)) {
        setStep(s);
        return;
      }
    }
    setStep(target);
  }

  async function submit() {
    if (!validateStep(1)) {
      setStep(1);
      return;
    }
    if (!validateStep(2)) {
      setStep(2);
      return;
    }

    const cleanTags = tags
      .map((t) => ({ key: t.key.trim(), value: t.value.trim() }))
      .filter((t) => t.key !== "");

    const body: EksCreateClusterInput = {
      name: name.trim(),
      version,
      ...(roleArn.trim() ? { roleArn: roleArn.trim() } : {}),
      vpcId,
      subnetIds,
      ...(securityGroupIds.length > 0 ? { securityGroupIds } : {}),
      endpointAccess,
      addons: selectedAddons,
      ...(cleanTags.length > 0 ? { tags: cleanTags } : {}),
    };

    setBusy(true);
    setFormError(null);
    setLimitError(null);
    setErrors({});
    const res = await eksSend(EKS_ROUTES.clusters, "POST", body);
    setBusy(false);

    if (!res.ok) {
      if (res.errors) setErrors(res.errors);
      if (isLimitError(res)) {
        setLimitError(res.error ?? "Account or host EKS cluster limit reached.");
      } else {
        setFormError(res.error ?? "Couldn't create the EKS cluster.");
      }
      window.scrollTo({ top: 0, behavior: "smooth" });
      return;
    }

    const created = (res as unknown as EksCreateClusterResponse).cluster;
    const targetName = created?.name ?? body.name;
    router.push(clusterHref(targetName));
    router.refresh();
  }

  const selectedVpc = network.vpcs.find((v) => v.id === vpcId);
  const fixedAddons = addonCatalog.filter((a) => a.fixed);
  const reviewAddonNames = [
    ...fixedAddons.map((a) => a.name),
    ...selectedAddons.filter((n) => !fixedAddons.some((f) => f.name === n)),
  ];

  return (
    <div className="px-4 pb-12 pt-3 sm:px-6">
      <div className="mb-4 flex flex-wrap items-center gap-3">
        <div>
          <h1 className="text-2xl font-bold">Create cluster</h1>
          <p className="mt-0.5 text-sm text-[#414d5c]">
            Configure an Amazon EKS cluster in <span className="font-semibold">{region}</span>.
          </p>
        </div>
      </div>

      <div className="mb-4 space-y-3">
        <EksUnavailableBanner availability={availability} />
        <EksLimitBanner message={limitError} onDismiss={() => setLimitError(null)} />
        {clusterLimitReached && !limitError && limits && (
          <EksLimitBanner
            message={`You already have ${limits.usage.clusters} of ${limits.clustersPerAccount} allowed cluster(s) in this account. Delete an existing cluster before creating another.`}
          />
        )}
        <ErrorAlert message={formError} />
        {catalogError && (
          <div role="status" className="rounded-lg border-l-4 border-[#ed7100] bg-[#fffaf5] px-4 py-2.5 text-xs text-[#664900]">
            {catalogError}
          </div>
        )}
        <EksLimitsBar limits={limits} />
      </div>

      {/* Mobile step bar */}
      <nav aria-label="Wizard steps" className="mb-4 flex gap-2 overflow-x-auto pb-1 lg:hidden">
        {STEPS.map((s) => {
          const active = step === s.id;
          const done = step > s.id;
          return (
            <button
              key={s.id}
              type="button"
              onClick={() => goToStep(s.id)}
              className={`shrink-0 rounded-full border px-3 py-1.5 text-xs font-bold transition ${
                active
                  ? "border-link bg-[#f0f7ff] text-link"
                  : done
                    ? "border-[#00802f]/40 bg-[#f2fbf5] text-[#006424]"
                    : "border-line bg-white text-[#414d5c]"
              }`}
            >
              {s.id}. {s.short}
            </button>
          );
        })}
      </nav>

      <div className="grid gap-6 lg:grid-cols-[240px_1fr]">
        {/* Desktop step rail */}
        <aside className="hidden lg:block">
          <nav
            aria-label="Create cluster steps"
            className="sticky top-20 rounded-2xl border border-line bg-white p-4 shadow-sm"
          >
            <ol className="space-y-3">
              {STEPS.map((s) => {
                const active = step === s.id;
                const done = step > s.id;
                return (
                  <li key={s.id}>
                    <button
                      type="button"
                      onClick={() => goToStep(s.id)}
                      className={`flex w-full items-start gap-2.5 rounded-xl px-2.5 py-2 text-left text-sm transition ${
                        active ? "bg-[#f0f7ff] font-bold text-link" : "text-[#414d5c] hover:bg-[#f9f9fa]"
                      }`}
                    >
                      <span
                        className={`mt-0.5 grid h-5 w-5 shrink-0 place-items-center rounded-full text-xs font-bold ${
                          active
                            ? "bg-link text-white"
                            : done
                              ? "bg-[#00802f] text-white"
                              : "border border-[#8c8c94] text-[#414d5c]"
                        }`}
                      >
                        {done ? <Check size={12} aria-hidden /> : s.id}
                      </span>
                      <span>
                        <span className="block text-[11px] font-normal text-muted">Step {s.id}</span>
                        <span>{s.title}</span>
                      </span>
                    </button>
                  </li>
                );
              })}
            </ol>
          </nav>
        </aside>

        {/* Step body */}
        <div className="min-w-0 max-w-4xl space-y-5">
          {step === 1 && (
            <>
              <EksSection title="Cluster configuration">
                <div className="space-y-4">
                  <div>
                    <label htmlFor="eks-cluster-name" className="block text-sm font-bold">
                      Cluster name
                    </label>
                    <p className="mt-0.5 text-xs text-[#414d5c]">
                      Unique name for your cluster within this account and Region.
                    </p>
                    <input
                      id="eks-cluster-name"
                      type="text"
                      autoComplete="off"
                      placeholder="my-eks-cluster"
                      className={`${field} mt-1.5 max-w-md ${errors.name ? fieldError : ""}`}
                      value={name}
                      onChange={(e) => setName(e.target.value)}
                    />
                    {errors.name && <p className="mt-1 text-xs text-[#db0000]">{errors.name}</p>}
                    <ul className="mt-2.5 space-y-1 text-xs" aria-label="Cluster naming rules">
                      {rules.map((r) => (
                        <li
                          key={r.id}
                          className={`flex items-center gap-1.5 ${
                            name.trim().length === 0 ? "text-muted" : r.ok ? "text-[#00802f]" : "text-[#b80000]"
                          }`}
                        >
                          {name.trim().length > 0 && r.ok ? (
                            <Check size={13} aria-hidden />
                          ) : (
                            <Circle size={10} className="mx-0.5" aria-hidden />
                          )}
                          <span>{r.label}</span>
                        </li>
                      ))}
                    </ul>
                  </div>

                  <div>
                    <label htmlFor="eks-k8s-version" className="block text-sm font-bold">
                      Kubernetes version
                    </label>
                    <p className="mt-0.5 text-xs text-[#414d5c]">
                      Standard support versions cost $0.10/hr. Extended support versions cost $0.60/hr.
                    </p>
                    <select
                      id="eks-k8s-version"
                      className={`${field} mt-1.5 max-w-md ${errors.version ? fieldError : ""}`}
                      value={version}
                      onChange={(e) => {
                        setVersionTouched(true);
                        setVersion(e.target.value);
                      }}
                    >
                      {versions.map((v) => (
                        <option key={v.version} value={v.version}>
                          {v.version} — {v.supportType === "EXTENDED" ? "Extended support" : "Standard support"} (
                          {formatHourly(v.hourlyRate)}){v.default ? " [Default]" : ""}
                        </option>
                      ))}
                    </select>
                    {errors.version && <p className="mt-1 text-xs text-[#db0000]">{errors.version}</p>}
                  </div>

                  <div>
                    <label htmlFor="eks-role-arn" className="block text-sm font-bold">
                      Cluster service role <span className="font-normal italic text-muted">- optional</span>
                    </label>
                    <p className="mt-0.5 text-xs text-[#414d5c]">
                      Optional IAM role ARN for the EKS control plane. Leave blank to auto-generate a default lab role ARN.
                    </p>
                    <input
                      id="eks-role-arn"
                      type="text"
                      className={`${field} mt-1.5 max-w-xl font-mono text-xs ${errors.roleArn ? fieldError : ""}`}
                      placeholder={`arn:aws:iam::${accountId}:role/rivan-eks-cluster-role`}
                      value={roleArn}
                      onChange={(e) => setRoleArn(e.target.value)}
                    />
                    {errors.roleArn && <p className="mt-1 text-xs text-[#db0000]">{errors.roleArn}</p>}
                  </div>
                </div>
              </EksSection>

              <EksSection title="Tags" hint="Optional key-value metadata pairs applied to this cluster.">
                <EksTagEditor tags={tags} onChange={setTags} errors={errors} />
              </EksSection>
            </>
          )}

          {step === 2 && (
            <>
              {!network.hasEligibleVpc && (
                <div
                  role="alert"
                  className="flex items-start gap-2.5 rounded-xl border border-[#d4a017] bg-[#fffce9] px-4 py-3 text-sm text-[#664900]"
                >
                  <AlertTriangle size={17} className="mt-0.5 shrink-0" aria-hidden />
                  <div>
                    <p className="font-bold">Eligible VPC required</p>
                    <p className="mt-0.5 text-xs">
                      EKS requires a VPC with at least 2 subnets in different Availability Zones.{" "}
                      <Link href="/console/vpc/vpcs/create" className="font-bold text-link underline">
                        Create a VPC in the VPC console
                      </Link>{" "}
                      and return here.
                    </p>
                  </div>
                </div>
              )}

              <EksSection
                title="VPC and subnets"
                hint="Select a VPC and at least 2 subnets in different Availability Zones for the cluster control plane."
              >
                <div className="space-y-4">
                  <div>
                    <label htmlFor="eks-vpc-select" className="block text-sm font-bold">
                      VPC
                    </label>
                    <select
                      id="eks-vpc-select"
                      className={`${field} mt-1.5 max-w-xl ${errors.vpcId ? fieldError : ""}`}
                      value={vpcId}
                      onChange={(e) => changeVpc(e.target.value)}
                      disabled={network.vpcs.length === 0}
                    >
                      {network.vpcs.length === 0 && <option value="">No VPCs in {region}</option>}
                      {network.vpcs.map((v) => {
                        const azCount = new Set(
                          network.subnets.filter((s) => s.vpcId === v.id && s.az).map((s) => s.az),
                        ).size;
                        return (
                          <option key={v.id} value={v.id}>
                            {v.id} | {v.name || "Unnamed"} ({v.cidr}) — {azCount} AZ{azCount === 1 ? "" : "s"}
                          </option>
                        );
                      })}
                    </select>
                    {errors.vpcId && <p className="mt-1 text-xs text-[#db0000]">{errors.vpcId}</p>}
                  </div>

                  <div>
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-sm font-bold">Subnets</span>
                      <span
                        className={`rounded-full px-2.5 py-0.5 text-xs font-semibold ${
                          selectedSubnetAzs.size >= 2
                            ? "bg-[#e9f8ee] text-[#006424]"
                            : "bg-[#fffce9] text-[#7a5b00]"
                        }`}
                      >
                        {selectedSubnetAzs.size} Availability Zone{selectedSubnetAzs.size === 1 ? "" : "s"} selected (min
                        2)
                      </span>
                    </div>
                    {vpcSubnets.length === 0 ? (
                      <p className="mt-2 text-xs text-muted">
                        No subnets found in the selected VPC.{" "}
                        <Link href="/console/vpc/subnets/create" className="text-link underline">
                          Create subnets
                        </Link>
                        .
                      </p>
                    ) : (
                      <div className="mt-2 grid gap-2 sm:grid-cols-2">
                        {vpcSubnets.map((s) => {
                          const checked = subnetIds.includes(s.id);
                          return (
                            <label
                              key={s.id}
                              className={`flex cursor-pointer items-start gap-2.5 rounded-xl border p-3 text-sm transition ${
                                checked ? "border-link bg-[#f0f7ff]" : "border-line hover:bg-[#f9f9fa]"
                              }`}
                            >
                              <input
                                type="checkbox"
                                className="mt-0.5"
                                checked={checked}
                                onChange={() => toggleSubnet(s.id)}
                              />
                              <span className="min-w-0">
                                <span className="block break-all font-semibold text-[#0f141a]">
                                  {s.name || s.id}
                                </span>
                                <span className="block break-all font-mono text-xs text-muted">{s.id}</span>
                                <span className="mt-0.5 block text-xs text-[#414d5c]">
                                  {s.az || dash} · {s.cidr}
                                </span>
                              </span>
                            </label>
                          );
                        })}
                      </div>
                    )}
                    {errors.subnetIds && <p className="mt-1.5 text-xs text-[#db0000]">{errors.subnetIds}</p>}
                  </div>

                  <div>
                    <span className="block text-sm font-bold">
                      Security groups <span className="font-normal italic text-muted">- optional</span>
                    </span>
                    <p className="mt-0.5 text-xs text-[#414d5c]">
                      Additional VPC security groups applied to the cluster control plane ENIs.
                    </p>
                    {vpcSgs.length === 0 ? (
                      <p className="mt-2 text-xs text-muted">No security groups in this VPC.</p>
                    ) : (
                      <div className="mt-2 space-y-2">
                        {vpcSgs.map((g) => {
                          const checked = securityGroupIds.includes(g.id);
                          return (
                            <label
                              key={g.id}
                              className={`flex cursor-pointer items-start gap-2.5 rounded-xl border p-3 text-sm ${
                                checked ? "border-link bg-[#f0f7ff]" : "border-line hover:bg-[#f9f9fa]"
                              }`}
                            >
                              <input
                                type="checkbox"
                                className="mt-0.5"
                                checked={checked}
                                onChange={() => toggleSecurityGroup(g.id)}
                              />
                              <span className="min-w-0">
                                <span className="block break-all font-semibold">
                                  {g.id} | {g.name}
                                </span>
                                {g.description && (
                                  <span className="block text-xs text-[#414d5c]">{g.description}</span>
                                )}
                              </span>
                            </label>
                          );
                        })}
                      </div>
                    )}
                  </div>
                </div>
              </EksSection>

              <EksSection
                title="Cluster endpoint access"
                hint="Control how Kubernetes API clients reach your cluster control plane."
              >
                <div className="grid gap-3 sm:grid-cols-3">
                  {ENDPOINT_OPTIONS.map((opt) => {
                    const active = endpointAccess === opt.value;
                    return (
                      <button
                        key={opt.value}
                        type="button"
                        aria-pressed={active}
                        onClick={() => setEndpointAccess(opt.value)}
                        className={`rounded-xl border-2 p-3.5 text-left text-sm transition ${
                          active ? "border-link bg-[#f0f7ff]" : "border-line hover:border-[#8c8c94]"
                        }`}
                      >
                        <span className="flex items-center gap-2 font-bold">
                          <span
                            className={`h-3.5 w-3.5 rounded-full border-2 ${
                              active ? "border-link bg-link ring-2 ring-inset ring-white" : "border-[#8c8c94]"
                            }`}
                          />
                          {opt.title}
                        </span>
                        <span className="mt-1.5 block text-xs text-[#414d5c]">{opt.hint}</span>
                      </button>
                    );
                  })}
                </div>
              </EksSection>
            </>
          )}

          {step === 3 && (
            <EksSection
              title="Select add-ons"
              hint="Choose operational Kubernetes add-ons to install with your cluster."
            >
              <div className="space-y-3">
                {addonCatalog.map((addon) => {
                  const checked = addon.fixed || selectedAddons.includes(addon.name);
                  return (
                    <label
                      key={addon.name}
                      className={`flex items-start gap-3 rounded-xl border p-3.5 text-sm ${
                        addon.fixed
                          ? "border-line bg-[#f9f9fa]"
                          : checked
                            ? "cursor-pointer border-link bg-[#f0f7ff]"
                            : "cursor-pointer border-line hover:bg-[#f9f9fa]"
                      }`}
                    >
                      <input
                        type="checkbox"
                        className="mt-0.5"
                        disabled={addon.fixed}
                        checked={checked}
                        onChange={() => !addon.fixed && toggleAddon(addon.name)}
                      />
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-mono font-bold text-[#0f141a]">{addon.name}</span>
                          {addon.fixed && (
                            <span className="inline-flex items-center gap-1 rounded-full bg-[#e9f8ee] px-2 py-0.5 text-[11px] font-semibold text-[#006424]">
                              <CheckCircle2 size={11} aria-hidden /> Installed (Fixed)
                            </span>
                          )}
                          {!addon.fixed && addon.default && (
                            <span className="rounded-full bg-[#e6f2ff] px-2 py-0.5 text-[11px] font-semibold text-link">
                              Default
                            </span>
                          )}
                        </div>
                        <p className="mt-1 text-xs text-[#414d5c]">{addon.description}</p>
                      </div>
                    </label>
                  );
                })}
              </div>
            </EksSection>
          )}

          {step === 4 && (
            <>
              <EksSection
                title="Step 1: Cluster configuration"
                actions={
                  <button type="button" className={btn} onClick={() => setStep(1)}>
                    Edit
                  </button>
                }
              >
                <dl className="grid gap-3 text-sm sm:grid-cols-2">
                  <div>
                    <dt className="font-bold text-[#414d5c]">Cluster name</dt>
                    <dd className="mt-0.5 break-all">{name.trim() || dash}</dd>
                  </div>
                  <div>
                    <dt className="font-bold text-[#414d5c]">Kubernetes version</dt>
                    <dd className="mt-0.5">
                      {version} ({selectedVersionInfo?.supportType === "EXTENDED" ? "Extended" : "Standard"} support)
                    </dd>
                  </div>
                  <div className="sm:col-span-2">
                    <dt className="font-bold text-[#414d5c]">Cluster service role ARN</dt>
                    <dd className="mt-0.5 break-all font-mono text-xs">
                      {roleArn.trim() || `Auto-generated (${accountId})`}
                    </dd>
                  </div>
                </dl>
              </EksSection>

              <EksSection
                title="Step 2: Networking"
                actions={
                  <button type="button" className={btn} onClick={() => setStep(2)}>
                    Edit
                  </button>
                }
              >
                <dl className="grid gap-3 text-sm sm:grid-cols-2">
                  <div>
                    <dt className="font-bold text-[#414d5c]">VPC</dt>
                    <dd className="mt-0.5 break-all">
                      {selectedVpc ? `${selectedVpc.id} (${selectedVpc.name || selectedVpc.cidr})` : vpcId || dash}
                    </dd>
                  </div>
                  <div>
                    <dt className="font-bold text-[#414d5c]">Endpoint access</dt>
                    <dd className="mt-0.5">{endpointAccessLabel(endpointAccess)}</dd>
                  </div>
                  <div>
                    <dt className="font-bold text-[#414d5c]">Subnets ({subnetIds.length})</dt>
                    <dd className="mt-0.5 break-all font-mono text-xs">
                      {subnetIds.length ? subnetIds.join(", ") : dash}
                    </dd>
                  </div>
                  <div>
                    <dt className="font-bold text-[#414d5c]">Security groups ({securityGroupIds.length})</dt>
                    <dd className="mt-0.5 break-all font-mono text-xs">
                      {securityGroupIds.length ? securityGroupIds.join(", ") : "Default"}
                    </dd>
                  </div>
                </dl>
              </EksSection>

              <EksSection
                title="Step 3: Add-ons & cost"
                actions={
                  <button type="button" className={btn} onClick={() => setStep(3)}>
                    Edit
                  </button>
                }
              >
                <div className="grid gap-3 text-sm sm:grid-cols-2">
                  <div>
                    <div className="font-bold text-[#414d5c]">Selected add-ons</div>
                    <div className="mt-1 flex flex-wrap gap-1.5">
                      {reviewAddonNames.map((a) => (
                        <span
                          key={a}
                          className="rounded-md border border-line bg-[#f9f9fa] px-2 py-0.5 font-mono text-xs"
                        >
                          {a}
                        </span>
                      ))}
                    </div>
                  </div>
                  <div>
                    <div className="font-bold text-[#414d5c]">Estimated control plane cost</div>
                    <div className="mt-0.5 font-bold">
                      {formatHourly(selectedVersionInfo?.hourlyRate ?? 0.1)}{" "}
                      <span className="font-normal text-muted">
                        ({formatMonthly(selectedVersionInfo?.hourlyRate ?? 0.1)})
                      </span>
                    </div>
                    <div className="mt-0.5 text-xs text-muted">
                      Worker node compute is billed separately per EC2 instance type.
                    </div>
                  </div>
                </div>
              </EksSection>

              <EksSection
                title={`Tags (${tags.filter((t) => t.key.trim()).length})`}
                actions={
                  <button type="button" className={btn} onClick={() => setStep(1)}>
                    Edit
                  </button>
                }
              >
                {tags.some((t) => t.key.trim()) ? (
                  <ul className="space-y-1 text-xs">
                    {tags
                      .filter((t) => t.key.trim())
                      .map((t, i) => (
                        <li key={i} className="break-all font-mono">
                          {t.key.trim()} = {t.value.trim()}
                        </li>
                      ))}
                  </ul>
                ) : (
                  <p className="text-sm text-muted">No tags configured.</p>
                )}
              </EksSection>
            </>
          )}

          {/* Footer navigation */}
          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-line pt-4">
            <Link href="/console/eks" className={btn}>
              Cancel
            </Link>
            <div className="flex flex-wrap items-center gap-2">
              {step > 1 && (
                <button
                  type="button"
                  className={btn}
                  onClick={() => setStep((s) => Math.max(1, s - 1))}
                >
                  Previous
                </button>
              )}
              {step < 4 ? (
                <button type="button" className={btnPrimary} onClick={goNext}>
                  Next
                </button>
              ) : (
                <button
                  type="button"
                  className={btnPrimary}
                  disabled={busy || unavailable}
                  onClick={submit}
                >
                  {busy ? "Creating…" : "Create"}
                </button>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
