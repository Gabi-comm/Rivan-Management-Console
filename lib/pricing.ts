/**
 * On-demand hourly prices used by the cost engine (USD).
 * Modelled on public AWS ap-southeast-1 list prices; other regions apply a multiplier.
 * Phase 2+ services look up a rate here when a resource is created and store it on the row,
 * so later price edits never rewrite past bills.
 */
export type CostService =
  "Relational Database Service" | "Elastic Kubernetes Service" | "EC2 - Compute" | "Virtual Private Cloud" | "EC2 - Other" | "S3" | "Others";

/** Display order + colors for the Cost and usage chart (matches the console legend). */
export const COST_SERVICES: { name: CostService; color: string }[] = [
  { name: "Relational Database Service", color: "#688ae8" },
  { name: "Elastic Kubernetes Service", color: "#d9a441" },
  { name: "EC2 - Compute", color: "#c33d69" },
  { name: "Virtual Private Cloud", color: "#2ea597" },
  { name: "EC2 - Other", color: "#8456ce" },
  { name: "S3", color: "#e07941" },
  { name: "Others", color: "#3c7b70" },
];

export const HOURLY_PRICES: Record<string, { service: CostService; rate: number }> = {
  // EC2 instances (Linux on-demand; Windows adds "ec2:windows-vcpu" per vCPU)
  "ec2:t2.micro": { service: "EC2 - Compute", rate: 0.0146 },
  "ec2:t3.nano": { service: "EC2 - Compute", rate: 0.0066 },
  "ec2:t3.micro": { service: "EC2 - Compute", rate: 0.0132 },
  "ec2:t3.small": { service: "EC2 - Compute", rate: 0.0264 },
  "ec2:t3.medium": { service: "EC2 - Compute", rate: 0.0528 },
  "ec2:t3.large": { service: "EC2 - Compute", rate: 0.1056 },
  "ec2:t3.xlarge": { service: "EC2 - Compute", rate: 0.2112 },
  "ec2:m5.large": { service: "EC2 - Compute", rate: 0.12 },
  "ec2:m5.xlarge": { service: "EC2 - Compute", rate: 0.24 },
  "ec2:c5.large": { service: "EC2 - Compute", rate: 0.098 },
  "ec2:r5.large": { service: "EC2 - Compute", rate: 0.152 },
  "ec2:windows-vcpu": { service: "EC2 - Compute", rate: 0.0092 },
  // EC2 - Other (EBS is charged per GB-month → hourly = GB-month price / 730)
  "ebs:gp3-gb": { service: "EC2 - Other", rate: 0.096 / 730 },
  "ebs:gp2-gb": { service: "EC2 - Other", rate: 0.12 / 730 },
  "ec2:elastic-ip": { service: "EC2 - Other", rate: 0.005 },
  // VPC
  "vpc:nat-gateway": { service: "Virtual Private Cloud", rate: 0.059 },
  "vpc:public-ipv4": { service: "Virtual Private Cloud", rate: 0.005 },
  "vpc:vpn-connection": { service: "Virtual Private Cloud", rate: 0.05 },
  // RDS
  "rds:db.t3.micro": { service: "Relational Database Service", rate: 0.026 },
  "rds:db.t3.small": { service: "Relational Database Service", rate: 0.052 },
  "rds:db.t3.medium": { service: "Relational Database Service", rate: 0.104 },
  "rds:storage-gb": { service: "Relational Database Service", rate: 0.138 / 730 },
  // EKS control plane (nodes are billed as EC2 instances under "EC2 - Compute")
  "eks:cluster": { service: "Elastic Kubernetes Service", rate: 0.1 },
  "eks:cluster-extended": { service: "Elastic Kubernetes Service", rate: 0.6 },
  // S3 (per GB-month → hourly)
  "s3:standard-gb": { service: "S3", rate: 0.025 / 730 },
  "s3:intelligent-tiering-gb": { service: "S3", rate: 0.025 / 730 },
  "s3:onezone-ia-gb": { service: "S3", rate: 0.011 / 730 },
  "s3:glacier-gb": { service: "S3", rate: 0.0045 / 730 },
  "s3:deep-archive-gb": { service: "S3", rate: 0.002 / 730 },
  "s3:standard-ia-gb": { service: "S3", rate: 0.0138 / 730 },
  "s3:glacier-ir-gb": { service: "S3", rate: 0.005 / 730 },
};
const REGION_MULTIPLIER: Record<string, number> = {
  "us-east-1": 0.8,
  "us-east-2": 0.8,
  "us-west-2": 0.8,
  "us-west-1": 0.9,
  "ap-southeast-1": 1,
  "ap-northeast-1": 1.03,
  "sa-east-1": 1.4,
};

export function hourlyRate(priceKey: string, region: string, quantity = 1): number {
  const p = HOURLY_PRICES[priceKey];
  if (!p) throw new Error(`Unknown price key: ${priceKey}`);
  const base = region.split("-").slice(0, 3).join("-");
  const mult = REGION_MULTIPLIER[base] ?? 1;
  return p.rate * mult * quantity;
}

/** Lab billing uses AWS minimum sizes/durations and per-GB retrieval charges. */
export const S3_CLASS_PRICING = {
  STANDARD: { minimumDays: 0, minimumBytes: 0, retrievalPerGb: 0 },
  INTELLIGENT_TIERING: { minimumDays: 0, minimumBytes: 0, retrievalPerGb: 0 },
  STANDARD_IA: { minimumDays: 30, minimumBytes: 128 * 1024, retrievalPerGb: 0.01 },
  ONEZONE_IA: { minimumDays: 30, minimumBytes: 128 * 1024, retrievalPerGb: 0.01 },
  GLACIER_IR: { minimumDays: 90, minimumBytes: 128 * 1024, retrievalPerGb: 0.03 },
  GLACIER: { minimumDays: 90, minimumBytes: 40 * 1024, retrievalPerGb: 0.01 },
  DEEP_ARCHIVE: { minimumDays: 180, minimumBytes: 40 * 1024, retrievalPerGb: 0.02 },
};
