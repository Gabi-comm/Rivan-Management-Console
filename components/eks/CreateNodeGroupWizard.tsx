"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useRef, useState } from "react";
import { AlertTriangle, Check, Circle } from "lucide-react";
import {
  EKS_ROUTES,
  type EksAvailability,
  type EksCatalog,
  type EksCluster,
  type EksCreateNodeGroupInput,
  type EksDescribeClusterResponse,
  type EksInstanceTypeInfo,
  type EksLimits,
} from "@/lib/eks-types";
import { INSTANCE_TYPES } from "@/lib/ec2-catalog";
import { hourlyRate } from "@/lib/pricing";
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
  dash,
  eksSend,
  formatHourly,
  formatMonthly,
  isLimitError,
  nodeGroupNameRules,
} from "./format";
import type { EksNetworkOptions } from "./network-options";

function buildFallbackInstanceTypes(region: string): EksInstanceTypeInfo[] {
  return INSTANCE_TYPES.map((t) => ({
    name: t.name,
    vcpu: t.vcpu,
    memoryGiB: t.memoryGiB,
    labMemoryMb: Math.min(Math.round(t.memoryGiB * 1024), 1024),
    hourlyRate: hourlyRate(`ec2:${t.name}`, region),
  }));
}

export function CreateNodeGroupWizard({
  clusterName,
  region,
  accountId,
  network,
}: {
  clusterName: string;
  region: string;
  accountId: string;
  network: EksNetworkOptions;
}) {
  const router = useRouter();
  const fallbackTypes = useMemo(() => buildFallbackInstanceTypes(region), [region]);

  const [cluster, setCluster] = useState<EksCluster | null>(null);
  const [availability, setAvailability] = useState<EksAvailability | null>(null);
  const [limits, setLimits] = useState<EksLimits | null>(null);
  const [instanceTypes, setInstanceTypes] = useState<EksInstanceTypeInfo[]>(fallbackTypes);
  const [maxNodeGroupSize, setMaxNodeGroupSize] = useState(10);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [name, setName] = useState("ng-1");
  const [instanceType, setInstanceType] = useState("t3.small");
  const instanceTouchedRef = useRef(false);
  const [nodeRole, setNodeRole] = useState("");
  const [minSize, setMinSize] = useState("1");
  const [desiredSize, setDesiredSize] = useState("2");
  const [maxSize, setMaxSize] = useState("3");
  const [subnetIds, setSubnetIds] = useState<string[]>([]);
  const subnetsInitRef = useRef(false);
  const [tags, setTags] = useState<Tag[]>([]);

  const [errors, setErrors] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [limitError, setLimitError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let active = true;
    (async () => {
      const [clusterRes, catalogRes] = await Promise.all([
        eksSend(EKS_ROUTES.cluster(clusterName), "GET"),
        eksSend(EKS_ROUTES.catalog, "GET"),
      ]);
      if (!active) return;
      setLoading(false);

      if (catalogRes.ok) {
        const cat = catalogRes as unknown as EksCatalog & { availability?: EksAvailability };
        if (cat.availability) setAvailability(cat.availability);
        if (cat.limits) setLimits(cat.limits);
        if (typeof cat.maxNodeGroupSize === "number") setMaxNodeGroupSize(cat.maxNodeGroupSize);
        if (Array.isArray(cat.instanceTypes) && cat.instanceTypes.length > 0) {
          setInstanceTypes(cat.instanceTypes);
          if (!instanceTouchedRef.current) {
            const preferred = cat.instanceTypes.find((t) => t.name === "t3.small") ?? cat.instanceTypes[0];
            setInstanceType(preferred.name);
          }
        }
      }

      if (!clusterRes.ok) {
        setLoadError(clusterRes.error ?? `Couldn't load cluster "${clusterName}".`);
        return;
      }

      const data = clusterRes as unknown as EksDescribeClusterResponse;
      setLoadError(null);
      setCluster(data.cluster);
      if (data.availability) setAvailability(data.availability);
      if (data.limits) setLimits(data.limits);
      if (!subnetsInitRef.current) {
        subnetsInitRef.current = true;
        setSubnetIds([...data.cluster.subnetIds]);
      }
    })();
    return () => {
      active = false;
    };
  }, [clusterName]);

  const rules = nodeGroupNameRules(name.trim());
  const selectedType = instanceTypes.find((t) => t.name === instanceType) ?? instanceTypes[0];
  const unavailable = availability !== null && !availability.enabled;
  const clusterNotActive = cluster !== null && cluster.status !== "ACTIVE";

  const clusterSubnets = useMemo(() => {
    const ids = cluster?.subnetIds ?? [];
    return ids.map((id) => {
      const found = network.subnets.find((s) => s.id === id);
      return found ?? { id, name: id, vpcId: cluster?.vpcId ?? "", az: "", cidr: "" };
    });
  }, [cluster?.subnetIds, cluster?.vpcId, network.subnets]);

  const desiredNum = Number(desiredSize);
  const validDesired = Number.isInteger(desiredNum) && desiredNum >= 0 ? desiredNum : 0;
  const estimatedHourly = (selectedType?.hourlyRate ?? 0) * validDesired;

  const remainingAccountNodes = limits ? Math.max(0, limits.nodesPerAccount - limits.usage.nodes) : null;
  const remainingTotalNodes = limits ? Math.max(0, limits.nodesTotal - limits.usage.nodesTotal) : null;
  const remainingNodes =
    remainingAccountNodes !== null && remainingTotalNodes !== null
      ? Math.min(remainingAccountNodes, remainingTotalNodes)
      : null;

  function toggleSubnet(id: string) {
    setSubnetIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
    setErrors((prev) => {
      const copy = { ...prev };
      delete copy.subnetIds;
      return copy;
    });
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    const nextErrors: Record<string, string> = {};
    const trimmedName = name.trim();
    if (!trimmedName) {
      nextErrors.name = "Enter a node group name.";
    } else if (!nodeGroupNameRules(trimmedName).every((r) => r.ok)) {
      nextErrors.name = "Node group name must be 1–63 characters, start with alphanumeric, and use only [a-zA-Z0-9_-].";
    }

    const min = Number(minSize);
    const desired = Number(desiredSize);
    const max = Number(maxSize);
    if (!Number.isInteger(min) || min < 0) nextErrors.minSize = "Must be an integer >= 0.";
    if (!Number.isInteger(max) || max < 1 || max > maxNodeGroupSize) {
      nextErrors.maxSize = `Must be an integer between 1 and ${maxNodeGroupSize}.`;
    }
    if (!Number.isInteger(desired) || desired < 0) {
      nextErrors.desiredSize = "Must be an integer >= 0.";
    } else if (Number.isInteger(min) && Number.isInteger(max) && (desired < min || desired > max)) {
      nextErrors.desiredSize = "Desired size must satisfy Min <= Desired <= Max.";
    }
    if (subnetIds.length === 0) {
      nextErrors.subnetIds = "Select at least one subnet from the cluster.";
    }
    tags.forEach((t, i) => {
      if (!t.key.trim() && t.value.trim()) {
        nextErrors[`tag${i}`] = "Enter a tag key or remove the row.";
      }
    });

    if (Object.keys(nextErrors).length > 0) {
      setErrors(nextErrors);
      return;
    }

    const cleanTags = tags
      .map((t) => ({ key: t.key.trim(), value: t.value.trim() }))
      .filter((t) => t.key !== "");

    const body: EksCreateNodeGroupInput = {
      name: trimmedName,
      instanceType,
      scaling: { minSize: min, desiredSize: desired, maxSize: max },
      subnetIds,
      ...(nodeRole.trim() ? { nodeRole: nodeRole.trim() } : {}),
      ...(cleanTags.length > 0 ? { tags: cleanTags } : {}),
    };

    setBusy(true);
    setErrors({});
    setFormError(null);
    setLimitError(null);
    const res = await eksSend(EKS_ROUTES.nodeGroups(clusterName), "POST", body);
    setBusy(false);

    if (!res.ok) {
      if (res.errors) setErrors(res.errors);
      if (isLimitError(res)) {
        setLimitError(res.error ?? "Account or host EKS node limit reached.");
      } else {
        setFormError(res.error ?? "Couldn't create node group.");
      }
      window.scrollTo({ top: 0, behavior: "smooth" });
      return;
    }

    router.push(clusterHref(clusterName, { tab: "compute" }));
    router.refresh();
  }

  return (
    <form onSubmit={submit} className="grid gap-5 px-4 pb-12 pt-3 sm:px-6 xl:grid-cols-[1fr_320px]" noValidate>
      <div className="min-w-0 space-y-5">
        <div>
          <h1 className="text-2xl font-bold">Add node group</h1>
          <p className="mt-0.5 text-sm text-[#414d5c]">
            Add a managed worker node group to cluster{" "}
            <Link href={clusterHref(clusterName)} className="font-semibold text-link underline">
              {clusterName}
            </Link>
            .
          </p>
        </div>

        <EksUnavailableBanner availability={availability} />
        <EksLimitBanner message={limitError} onDismiss={() => setLimitError(null)} />
        <ErrorAlert message={loadError} />
        <ErrorAlert message={formError} />
        {clusterNotActive && (
          <div
            role="alert"
            className="flex items-start gap-2.5 rounded-xl border border-[#d4a017] bg-[#fffce9] px-4 py-3 text-sm text-[#664900]"
          >
            <AlertTriangle size={16} className="mt-0.5 shrink-0" aria-hidden />
            <span>
              Cluster <b>{clusterName}</b> is currently <b>{cluster.status}</b>. Wait until it becomes ACTIVE before
              adding a node group.
            </span>
          </div>
        )}
        <EksLimitsBar limits={limits} />

        <EksSection title="Node group configuration">
          <div className="space-y-4">
            <div>
              <label htmlFor="eks-ng-name" className="block text-sm font-bold">
                Name
              </label>
              <input
                id="eks-ng-name"
                type="text"
                autoComplete="off"
                className={`${field} mt-1 max-w-md ${errors.name ? fieldError : ""}`}
                value={name}
                onChange={(e) => setName(e.target.value)}
              />
              {errors.name && <p className="mt-1 text-xs text-[#db0000]">{errors.name}</p>}
              <ul className="mt-2 space-y-1 text-xs" aria-label="Node group naming rules">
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
              <label htmlFor="eks-ng-role" className="block text-sm font-bold">
                Node IAM role ARN <span className="font-normal italic text-muted">- optional</span>
              </label>
              <input
                id="eks-ng-role"
                type="text"
                className={`${field} mt-1 max-w-xl font-mono text-xs ${errors.nodeRole ? fieldError : ""}`}
                placeholder={`arn:aws:iam::${accountId}:role/rivan-eks-node-role`}
                value={nodeRole}
                onChange={(e) => setNodeRole(e.target.value)}
              />
              {errors.nodeRole && <p className="mt-1 text-xs text-[#db0000]">{errors.nodeRole}</p>}
            </div>
          </div>
        </EksSection>

        <EksSection
          title="Set compute and scaling configuration"
          hint="Worker nodes are billed at EC2 instance rates; container memory is capped to the lab limit."
        >
          <div className="space-y-4">
            <div>
              <label htmlFor="eks-ng-instance-type" className="block text-sm font-bold">
                Instance type
              </label>
              <select
                id="eks-ng-instance-type"
                className={`${field} mt-1 max-w-xl ${errors.instanceType ? fieldError : ""}`}
                value={instanceType}
                onChange={(e) => {
                  instanceTouchedRef.current = true;
                  setInstanceType(e.target.value);
                }}
              >
                {instanceTypes.map((t) => (
                  <option key={t.name} value={t.name}>
                    {t.name} — {t.vcpu} vCPU, {t.memoryGiB} GiB (lab cap {t.labMemoryMb} MiB) ·{" "}
                    {formatHourly(t.hourlyRate)}/node
                  </option>
                ))}
              </select>
              {errors.instanceType && <p className="mt-1 text-xs text-[#db0000]">{errors.instanceType}</p>}
            </div>

            <div>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-sm font-bold">Node group scaling configuration</span>
                {remainingNodes !== null && (
                  <span className="text-xs text-muted">
                    Remaining quota: <b>{remainingNodes}</b> node{remainingNodes === 1 ? "" : "s"}
                  </span>
                )}
              </div>
              <div className="mt-2 grid gap-3 sm:grid-cols-3">
                <label className="block text-sm">
                  <span className="font-bold">Desired size</span>
                  <input
                    type="number"
                    min={0}
                    max={maxNodeGroupSize}
                    className={`${field} mt-1 ${errors.desiredSize ? fieldError : ""}`}
                    value={desiredSize}
                    onChange={(e) => setDesiredSize(e.target.value)}
                  />
                  {errors.desiredSize && <p className="mt-1 text-xs text-[#db0000]">{errors.desiredSize}</p>}
                </label>
                <label className="block text-sm">
                  <span className="font-bold">Minimum size</span>
                  <input
                    type="number"
                    min={0}
                    max={maxNodeGroupSize}
                    className={`${field} mt-1 ${errors.minSize ? fieldError : ""}`}
                    value={minSize}
                    onChange={(e) => setMinSize(e.target.value)}
                  />
                  {errors.minSize && <p className="mt-1 text-xs text-[#db0000]">{errors.minSize}</p>}
                </label>
                <label className="block text-sm">
                  <span className="font-bold">Maximum size</span>
                  <input
                    type="number"
                    min={1}
                    max={maxNodeGroupSize}
                    className={`${field} mt-1 ${errors.maxSize ? fieldError : ""}`}
                    value={maxSize}
                    onChange={(e) => setMaxSize(e.target.value)}
                  />
                  {errors.maxSize && <p className="mt-1 text-xs text-[#db0000]">{errors.maxSize}</p>}
                </label>
              </div>
              {errors.scaling && <p className="mt-1.5 text-xs text-[#db0000]">{errors.scaling}</p>}
            </div>
          </div>
        </EksSection>

        <EksSection
          title="Specify networking"
          hint="Select subnets from the cluster VPC where worker nodes can run."
        >
          {loading && !cluster ? (
            <p className="text-sm text-muted">Loading cluster subnets…</p>
          ) : clusterSubnets.length === 0 ? (
            <p className="text-sm text-muted">No subnets found on cluster {clusterName}.</p>
          ) : (
            <div className="grid gap-2 sm:grid-cols-2">
              {clusterSubnets.map((s) => {
                const checked = subnetIds.includes(s.id);
                return (
                  <label
                    key={s.id}
                    className={`flex cursor-pointer items-start gap-2.5 rounded-xl border p-3 text-sm ${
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
                      <span className="block break-all font-semibold">{s.name || s.id}</span>
                      <span className="block break-all font-mono text-xs text-muted">{s.id}</span>
                      <span className="block text-xs text-[#414d5c]">
                        {s.az || dash} {s.cidr ? `· ${s.cidr}` : ""}
                      </span>
                    </span>
                  </label>
                );
              })}
            </div>
          )}
          {errors.subnetIds && <p className="mt-1.5 text-xs text-[#db0000]">{errors.subnetIds}</p>}
        </EksSection>

        <EksSection title="Tags">
          <EksTagEditor tags={tags} onChange={setTags} errors={errors} />
        </EksSection>
      </div>

      {/* Summary rail */}
      <aside className="xl:sticky xl:top-20 xl:self-start">
        <div className="space-y-4 rounded-2xl border border-line bg-white p-5 shadow-sm">
          <h2 className="text-lg font-bold">Summary</h2>
          <dl className="space-y-2.5 text-sm">
            <div>
              <dt className="text-xs font-bold uppercase text-muted">Cluster</dt>
              <dd className="mt-0.5 break-all font-semibold">{clusterName}</dd>
            </div>
            <div>
              <dt className="text-xs font-bold uppercase text-muted">Instance type</dt>
              <dd className="mt-0.5 font-mono text-xs">
                {selectedType ? `${selectedType.name} (${selectedType.vcpu} vCPU, ${selectedType.labMemoryMb} MiB cap)` : instanceType}
              </dd>
            </div>
            <div>
              <dt className="text-xs font-bold uppercase text-muted">Scaling</dt>
              <dd className="mt-0.5">
                Desired {desiredSize || 0} (Min {minSize || 0} / Max {maxSize || 0})
              </dd>
            </div>
            <div className="border-t border-line pt-2.5">
              <dt className="text-xs font-bold uppercase text-muted">Estimated node cost</dt>
              <dd className="mt-0.5 text-xl font-bold text-[#0f141a]">{formatHourly(estimatedHourly)}</dd>
              <dd className="text-xs text-muted">{formatMonthly(estimatedHourly)} for {validDesired} nodes</dd>
            </div>
          </dl>

          <div className="flex flex-wrap gap-2 border-t border-line pt-4">
            <button
              type="submit"
              className={`${btnPrimary} flex-1`}
              disabled={busy || unavailable || clusterNotActive || !cluster}
            >
              {busy ? "Creating…" : "Create"}
            </button>
            <Link href={clusterHref(clusterName, { tab: "compute" })} className={btn}>
              Cancel
            </Link>
          </div>
        </div>
      </aside>
    </form>
  );
}
