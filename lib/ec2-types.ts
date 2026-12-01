/**
 * Shapes shared by the EC2 store (server), the API routes and the EC2 pages (client).
 * Types only: safe to import anywhere.
 */

import type { InstanceState, VolumeType } from "./ec2-catalog";
import type { Tag } from "./vpc-plan";

export type InstanceView = {
  id: string; // i-0123456789abcdef0
  name: string; // Name tag ("" when unset)
  arn: string;
  ownerId: string; // 12-digit account ID
  region: string;
  state: InstanceState;
  /** Why the instance is in its state, e.g. "User initiated (2026-11-28 10:41 UTC)". */
  stateReason: string;
  instanceType: string;
  vcpu: number;
  memoryGiB: number;
  amiId: string;
  amiName: string;
  platform: "Linux/UNIX" | "Windows";
  defaultUser: string;
  az: string;
  vpcId: string;
  vpcName: string;
  subnetId: string;
  subnetName: string;
  privateIp: string;
  privateDns: string;
  publicIp: string | null; // null while stopped or without auto-assign (an Elastic IP stays)
  elasticIpId: string | null;
  publicDns: string | null;
  autoAssignPublicIp: boolean;
  keyName: string | null;
  securityGroups: { id: string; name: string }[];
  rootVolume: { id: string; sizeGiB: number; type: VolumeType; device: string; deleteOnTermination: boolean } | null;
  terminationProtection: boolean;
  tenancy: "default" | "dedicated";
  monitoring: "disabled";
  userData: string;
  tags: Tag[]; // includes Name when set
  launchTime: number; // ms since epoch (last start)
  createdAt: number;
  /** Current on-demand price per hour (compute + public IPv4 while running; EBS is per volume). */
  hourlyRate: number;
  /** IAM instance profile (and its role) whose credentials the instance metadata service hands out. */
  iamInstanceProfile: string | null;
  iamRole: string | null;
};

export type KeyPairView = {
  id: string; // key-0123456789abcdef0
  name: string;
  keyType: "rsa" | "ed25519";
  fingerprint: string; // SHA256:… (same as ssh-keygen -lf)
  publicKey: string; // OpenSSH format
  imported: boolean;
  usedBy: string[]; // instance IDs (not terminated)
  createdAt: number;
  tags: Tag[];
};

export type VolumeView = {
  id: string; // vol-0123456789abcdef0
  name: string;
  type: VolumeType;
  sizeGiB: number;
  iops: string;
  throughput: string;
  state: "in-use" | "available";
  az: string;
  attachedTo: string | null; // instance ID
  device: string | null;
  deleteOnTermination: boolean;
  encrypted: boolean;
  createdAt: number;
  hourlyRate: number;
};

/** Pickers for the launch wizard, scoped to the account's current region. */
export type Ec2LaunchOptions = {
  region: string;
  vpcs: { id: string; name: string; cidr: string }[];
  subnets: {
    id: string;
    name: string;
    vpcId: string;
    az: string;
    cidr: string;
    /** Has a route to an internet gateway (public subnet). */
    public: boolean;
    freeIps: number;
  }[];
  securityGroups: { id: string; name: string; vpcId: string; description: string }[];
  keyPairs: { name: string; keyType: "rsa" | "ed25519" }[];
  /** Next free "launch-wizard-N" name for a new security group. */
  suggestedGroupName: string;
  /** IAM instance profiles (and their roles) the instance can use. */
  instanceProfiles: { name: string; role: string | null }[];
};

export type Ec2Counts = {
  instancesRunning: number;
  instances: number; // not terminated
  keyPairs: number;
  volumes: number;
  securityGroups: number;
  elasticIps: number;
};

// ---------------- API bodies ----------------

/** PATCH /api/ec2/instances */
export type InstanceStateAction = "start" | "stop" | "reboot" | "terminate";

/** PATCH /api/ec2/instances/[id] */
export type InstanceOp =
  | { op: "tags"; tags: Tag[] } // full list, Name included
  | { op: "instance-type"; instanceType: string } // instance must be stopped
  | { op: "security-groups"; securityGroupIds: string[] } // 1-5 groups in the instance's VPC
  | { op: "termination-protection"; enabled: boolean }
  | { op: "iam-role"; instanceProfile: string | null }; // "Modify IAM role"

/** POST /api/ec2/key-pairs */
export type KeyPairRequest =
  | { mode: "create"; name: string; keyType: "rsa" | "ed25519" }
  | { mode: "import"; name: string; publicKey: string };

/** POST /api/ec2/key-pairs response for mode "create": the private key is returned once, never stored. */
export type CreatedKeyPair = { id: string; name: string; fileName: string; privateKey: string };
