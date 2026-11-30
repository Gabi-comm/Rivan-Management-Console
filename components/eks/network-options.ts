import "server-only";
import { listResources } from "@/lib/vpc-store";

export type EksVpcOption = {
  id: string;
  name: string;
  cidr: string;
};

export type EksSubnetOption = {
  id: string;
  name: string;
  vpcId: string;
  az: string;
  cidr: string;
};

export type EksSecurityGroupOption = {
  id: string;
  name: string;
  vpcId: string;
  description: string;
};

export type EksNetworkOptions = {
  vpcs: EksVpcOption[];
  subnets: EksSubnetOption[];
  securityGroups: EksSecurityGroupOption[];
  hasEligibleVpc: boolean;
};

/** Load the account's VPCs, subnets, and security groups in a region for EKS wizards and detail views. */
export function loadEksNetworkOptions(accountId: string, region: string): EksNetworkOptions {
  const vpcs: EksVpcOption[] = listResources(accountId, region, "vpc").map((r) => ({
    id: r.id,
    name: r.name,
    cidr: String(r.data.cidr ?? ""),
  }));

  const subnets: EksSubnetOption[] = listResources(accountId, region, "subnet").map((r) => ({
    id: r.id,
    name: r.name,
    vpcId: r.vpcId ?? "",
    az: String(r.data.az ?? ""),
    cidr: String(r.data.cidr ?? ""),
  }));

  const securityGroups: EksSecurityGroupOption[] = listResources(accountId, region, "sg").map((r) => ({
    id: r.id,
    name: String(r.data.groupName ?? r.name),
    vpcId: r.vpcId ?? "",
    description: String(r.data.description ?? ""),
  }));

  const hasEligibleVpc = vpcs.some((v) => {
    const azs = new Set(subnets.filter((s) => s.vpcId === v.id && s.az).map((s) => s.az));
    return azs.size >= 2;
  });

  return { vpcs, subnets, securityGroups, hasEligibleVpc };
}
