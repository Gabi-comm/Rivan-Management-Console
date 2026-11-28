/**
 * EC2 catalog: machine images, instance types, volume types and console navigation.
 * Plain data (client + server safe). Prices come from lib/pricing.ts.
 */

import { hourlyRate } from "./pricing";

export type InstanceState = "pending" | "running" | "stopping" | "stopped" | "shutting-down" | "terminated";

/** States that settle on their own after a few seconds (see lib/ec2-settle.ts). */
export const TRANSITIONAL_STATES: InstanceState[] = ["pending", "stopping", "shutting-down"];

/** How long a transitional state lasts before it settles. */
export const TRANSITION_MS = 5_000;

/** Terminated instances stay visible for an hour, like the real console. */
export const TERMINATED_VISIBLE_MS = 60 * 60 * 1000;

export type Ami = {
  id: string;
  name: string;
  description: string;
  os: "rivan-linux" | "ubuntu" | "debian" | "rhel" | "windows";
  platform: "Linux/UNIX" | "Windows";
  architecture: "x86_64";
  /** User name for SSH (or RDP on Windows). */
  defaultUser: string;
  rootDevice: string;
  minVolumeGiB: number;
  freeTier: boolean;
};

export const AMIS: Ami[] = [
  {
    id: "ami-0b5e7c1f2a3d40001",
    name: "Rivan Linux 2026",
    description: "Rivan Linux 2026 kernel-6.12 AMI, tuned for the Rivan Console lab",
    os: "rivan-linux",
    platform: "Linux/UNIX",
    architecture: "x86_64",
    defaultUser: "ec2-user",
    rootDevice: "/dev/xvda",
    minVolumeGiB: 8,
    freeTier: true,
  },
  {
    id: "ami-0c2f9e8d7b6a50002",
    name: "Ubuntu Server 24.04 LTS",
    description: "Canonical, Ubuntu, 24.04 LTS, amd64 noble image",
    os: "ubuntu",
    platform: "Linux/UNIX",
    architecture: "x86_64",
    defaultUser: "ubuntu",
    rootDevice: "/dev/sda1",
    minVolumeGiB: 8,
    freeTier: true,
  },
  {
    id: "ami-0d4a1b2c3e5f60003",
    name: "Ubuntu Server 22.04 LTS",
    description: "Canonical, Ubuntu, 22.04 LTS, amd64 jammy image",
    os: "ubuntu",
    platform: "Linux/UNIX",
    architecture: "x86_64",
    defaultUser: "ubuntu",
    rootDevice: "/dev/sda1",
    minVolumeGiB: 8,
    freeTier: true,
  },
  {
    id: "ami-0e6b3c4d5f7a80004",
    name: "Debian 12",
    description: "Debian 12 (bookworm) amd64",
    os: "debian",
    platform: "Linux/UNIX",
    architecture: "x86_64",
    defaultUser: "admin",
    rootDevice: "/dev/xvda",
    minVolumeGiB: 8,
    freeTier: true,
  },
  {
    id: "ami-0f8d5e6a7b9c00005",
    name: "Red Hat Enterprise Linux 9",
    description: "Red Hat Enterprise Linux version 9 (HVM), EBS General Purpose (SSD) volume type",
    os: "rhel",
    platform: "Linux/UNIX",
    architecture: "x86_64",
    defaultUser: "ec2-user",
    rootDevice: "/dev/sda1",
    minVolumeGiB: 10,
    freeTier: false,
  },
  {
    id: "ami-0a9f7e8b1c2d30006",
    name: "Microsoft Windows Server 2025 Base",
    description: "Microsoft Windows Server 2025 Full Locale English AMI",
    os: "windows",
    platform: "Windows",
    architecture: "x86_64",
    defaultUser: "Administrator",
    rootDevice: "/dev/sda1",
    minVolumeGiB: 30,
    freeTier: false,
  },
];

export type InstanceTypeInfo = {
  name: string;
  family: "General purpose" | "Compute optimized" | "Memory optimized";
  vcpu: number;
  memoryGiB: number;
  network: string;
  freeTier: boolean;
};

export const INSTANCE_TYPES: InstanceTypeInfo[] = [
  { name: "t2.micro", family: "General purpose", vcpu: 1, memoryGiB: 1, network: "Low to Moderate", freeTier: true },
  { name: "t3.nano", family: "General purpose", vcpu: 2, memoryGiB: 0.5, network: "Up to 5 Gigabit", freeTier: false },
  { name: "t3.micro", family: "General purpose", vcpu: 2, memoryGiB: 1, network: "Up to 5 Gigabit", freeTier: true },
  { name: "t3.small", family: "General purpose", vcpu: 2, memoryGiB: 2, network: "Up to 5 Gigabit", freeTier: false },
  { name: "t3.medium", family: "General purpose", vcpu: 2, memoryGiB: 4, network: "Up to 5 Gigabit", freeTier: false },
  { name: "t3.large", family: "General purpose", vcpu: 2, memoryGiB: 8, network: "Up to 5 Gigabit", freeTier: false },
  { name: "t3.xlarge", family: "General purpose", vcpu: 4, memoryGiB: 16, network: "Up to 5 Gigabit", freeTier: false },
  { name: "m5.large", family: "General purpose", vcpu: 2, memoryGiB: 8, network: "Up to 10 Gigabit", freeTier: false },
  { name: "m5.xlarge", family: "General purpose", vcpu: 4, memoryGiB: 16, network: "Up to 10 Gigabit", freeTier: false },
  { name: "c5.large", family: "Compute optimized", vcpu: 2, memoryGiB: 4, network: "Up to 10 Gigabit", freeTier: false },
  { name: "r5.large", family: "Memory optimized", vcpu: 2, memoryGiB: 16, network: "Up to 10 Gigabit", freeTier: false },
];

export type VolumeType = "gp3" | "gp2";

export const VOLUME_TYPES: { value: VolumeType; label: string; iops: string; throughput: string }[] = [
  { value: "gp3", label: "General Purpose SSD (gp3)", iops: "3000", throughput: "125 MiB/s" },
  { value: "gp2", label: "General Purpose SSD (gp2)", iops: "100 to 16,000 (3 per GiB)", throughput: "Up to 250 MiB/s" },
];

export const MAX_VOLUME_GIB = 16384;
export const MAX_INSTANCES_PER_LAUNCH = 10;

export function findAmi(id: string): Ami | undefined {
  return AMIS.find((a) => a.id === id);
}

export function findInstanceType(name: string): InstanceTypeInfo | undefined {
  return INSTANCE_TYPES.find((t) => t.name === name);
}

/** On-demand compute price per hour for one instance (Windows adds a per-vCPU license fee). */
export function computeRate(instanceType: string, ami: Ami | undefined, region: string): number {
  const t = findInstanceType(instanceType);
  if (!t) return 0;
  const base = hourlyRate(`ec2:${t.name}`, region);
  return ami?.platform === "Windows" ? base + hourlyRate("ec2:windows-vcpu", region, t.vcpu) : base;
}

/** EBS price per hour for a volume of `sizeGiB`. */
export function volumeRate(volumeType: VolumeType, sizeGiB: number, region: string): number {
  return hourlyRate(`ebs:${volumeType}-gb`, region, sizeGiB);
}

/** Public IPv4 addresses are billed by the hour while in use. */
export function publicIpRate(region: string): number {
  return hourlyRate("vpc:public-ipv4", region);
}

// ---------------- Console navigation ----------------

export type Ec2NavItem = { label: string; href: string; badge?: string };
export type Ec2NavSection = { title: string; items: Ec2NavItem[] };

export const EC2_NAV: Ec2NavSection[] = [
  {
    title: "Instances",
    items: [
      { label: "Instances", href: "/console/ec2/instances" },
      { label: "Instance Types", href: "/console/ec2/instance-types" },
    ],
  },
  {
    title: "Images",
    items: [{ label: "AMI Catalog", href: "/console/ec2/ami-catalog" }],
  },
  {
    title: "Elastic Block Store",
    items: [{ label: "Volumes", href: "/console/ec2/volumes" }],
  },
  {
    title: "Network & Security",
    items: [
      { label: "Security Groups", href: "/console/ec2/security-groups" },
      { label: "Elastic IPs", href: "/console/ec2/elastic-ips" },
      { label: "Key Pairs", href: "/console/ec2/key-pairs" },
    ],
  },
];
