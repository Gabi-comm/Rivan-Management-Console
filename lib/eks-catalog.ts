import { INSTANCE_TYPES } from "./ec2-catalog";
import { hourlyRate } from "./pricing";
import type { EksAddonCatalogItem, EksAddonName, EksInstanceTypeInfo, EksSupportType, EksVersionInfo } from "./eks-types";

/** Kubernetes versions offered. The agent pins one k3s image per entry (eks-agent/index.js). */
export const EKS_VERSIONS: { version: string; supportType: EksSupportType }[] = [
  { version: "1.31", supportType: "EXTENDED" },
  { version: "1.32", supportType: "STANDARD" },
  { version: "1.33", supportType: "STANDARD" },
];
export const EKS_DEFAULT_VERSION = "1.33";

/** Control plane price per hour. Extended-support versions cost 6x the standard rate. */
export const clusterRate = (support: EksSupportType, region: string) =>
  hourlyRate(support === "EXTENDED" ? "eks:cluster-extended" : "eks:cluster", region);

export function versionInfo(region: string): EksVersionInfo[] {
  return EKS_VERSIONS.map((v) => ({
    version: v.version,
    supportType: v.supportType,
    hourlyRate: clusterRate(v.supportType, region),
    default: v.version === EKS_DEFAULT_VERSION,
  }));
}

export const findVersion = (v: string) => EKS_VERSIONS.find((x) => x.version === v);

/** The next minor after `v` that is on offer, or null. */
export function nextVersion(v: string): string | null {
  const i = EKS_VERSIONS.findIndex((x) => x.version === v);
  return i >= 0 && i + 1 < EKS_VERSIONS.length ? EKS_VERSIONS[i + 1].version : null;
}

const ADDON_VERSIONS: Record<EksAddonName, (k8s: string) => string> = {
  "vpc-cni": () => "v1.19.2-eksbuild.1",
  coredns: () => "v1.11.4-eksbuild.2",
  "kube-proxy": (k) => `v${k}.0-eksbuild.1`,
  "metrics-server": () => "v0.7.2-eksbuild.1",
};
export const addonVersion = (name: EksAddonName, k8s: string) => ADDON_VERSIONS[name](k8s);

export const EKS_ADDONS: EksAddonCatalogItem[] = [
  { name: "vpc-cni", description: "Pod networking. Always installed; Rivan EKS uses the k3s network plugin underneath.", fixed: true, default: true },
  { name: "coredns", description: "Cluster DNS for service discovery.", fixed: false, default: true },
  { name: "kube-proxy", description: "Maintains service network rules on every node.", fixed: false, default: true },
  { name: "metrics-server", description: "Resource metrics for kubectl top and autoscaling.", fixed: false, default: false },
];
export const addonNames = EKS_ADDONS.map((a) => a.name);

/** Max Docker memory per node (MiB). Lab-scale: a "t3.large" doesn't get 8 GiB. */
export const nodeMaxMb = () => Math.max(256, Number(process.env.EKS_NODE_MAX_MB) || 1024);

export const MAX_NODE_GROUP_SIZE = 10;

const NODE_TYPES = INSTANCE_TYPES.filter((t) => t.name !== "t2.micro");

export const labMemoryMb = (memoryGiB: number) => Math.max(256, Math.min(Math.round(memoryGiB * 1024), nodeMaxMb()));

export function nodeTypeInfo(region: string): EksInstanceTypeInfo[] {
  return NODE_TYPES.map((t) => ({
    name: t.name,
    vcpu: t.vcpu,
    memoryGiB: t.memoryGiB,
    labMemoryMb: labMemoryMb(t.memoryGiB),
    hourlyRate: hourlyRate(`ec2:${t.name}`, region),
  }));
}
export const findNodeType = (name: string) => NODE_TYPES.find((t) => t.name === name);

function envInt(name: string, fallback: number) {
  const n = Number.parseInt(process.env[name] ?? "", 10);
  return Number.isInteger(n) && n >= 0 ? n : fallback;
}
export const eksLimitConfig = () => ({
  clustersPerAccount: envInt("EKS_MAX_CLUSTERS_PER_ACCOUNT", 1),
  nodesPerAccount: envInt("EKS_MAX_NODES_PER_ACCOUNT", 3),
  nodesTotal: envInt("EKS_MAX_NODES_TOTAL", 8),
});
