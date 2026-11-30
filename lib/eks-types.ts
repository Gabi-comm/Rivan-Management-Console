/**
 * Shared contract for Rivan EKS (types and plain constants only; safe for client and server).
 * The backend (lib/eks*.ts, app/api/eks/**) and the console UI (app/console/eks/**,
 * components/eks/**) both build against this file. Only ADD to it; never rename or remove.
 *
 * Every API route returns JSON. Errors are { error, errors?, code? } with HTTP 400 (validation),
 * 404 (not found), 409 (wrong state, for example deleting a cluster that still has node groups),
 * 403 (limit exceeded) or 502 (agent problem). `code` uses AWS exception names, for example
 * "ResourceLimitExceededException", "ResourceInUseException", "InvalidParameterException",
 * "ResourceNotFoundException", "ResourceUnavailableException".
 */

export type EksTag = { key: string; value: string };

export type EksClusterStatus = "CREATING" | "ACTIVE" | "UPDATING" | "DELETING" | "FAILED";
export type EksNodegroupStatus =
  | "CREATING" | "ACTIVE" | "UPDATING" | "DELETING" | "DEGRADED" | "CREATE_FAILED" | "DELETE_FAILED";

export type EksEndpointAccess = "private" | "public" | "public-and-private";
export type EksSupportType = "STANDARD" | "EXTENDED";

export type EksAddonName = "vpc-cni" | "coredns" | "kube-proxy" | "metrics-server";
export type EksAddonStatus = "ACTIVE" | "CREATING" | "DELETING" | "DEGRADED";

export type EksAddon = {
  tags?: EksTag[];
  name: EksAddonName;
  version: string;
  status: EksAddonStatus;
  /** vpc-cni is always installed and cannot be removed. */
  fixed: boolean;
  createdAt: number;
};

export type EksAddonCatalogItem = {
  name: EksAddonName;
  description: string;
  fixed: boolean;
  /** Installed by default on a new cluster. */
  default: boolean;
};

export type EksVersionInfo = {
  version: string; // "1.33"
  supportType: EksSupportType;
  /** Cluster price per hour for this version (USD, before the Region multiplier). */
  hourlyRate: number;
  default: boolean;
};

export type EksInstanceTypeInfo = {
  name: string;
  vcpu: number;
  memoryGiB: number;
  /** Docker memory limit actually given to a node, in MiB (lab-scaled). */
  labMemoryMb: number;
  hourlyRate: number;
};

export type EksCatalog = {
  versions: EksVersionInfo[];
  addons: EksAddonCatalogItem[];
  instanceTypes: EksInstanceTypeInfo[];
  endpointAccess: EksEndpointAccess[];
  /** Largest scaling numbers accepted for one node group. */
  maxNodeGroupSize: number;
  limits: EksLimits;
};

export type EksLimits = {
  clustersPerAccount: number;
  nodesPerAccount: number;
  nodesTotal: number;
  /** Current usage. */
  usage: { clusters: number; nodes: number; nodesTotal: number };
};

export type EksAvailabilityReason =
  | "agent-unreachable" // agent configured but not answering
  | "no-sysbox" // agent reachable, but no Sysbox runtime and EKS_ALLOW_PRIVILEGED is unset
  | "disabled"; // EKS_ENABLED=0

export type EksAvailability = {
  enabled: boolean;
  reason?: EksAvailabilityReason;
  /** Human-readable text for the banner. */
  message: string;
  /** Which container runtime the agent uses. "none" when disabled. */
  runtime: "sysbox" | "privileged" | "none";
  /** True when EKS_AGENT_URL is unset: rows and meters are real, no containers run. */
  simulated: boolean;
};

export type EksCluster = {
  name: string;
  /** Internal resource id, e.g. "c3fa91c0b2d1". Used in container names (rivaneks-<id>). */
  id: string;
  arn: string;
  region: string;
  status: EksClusterStatus;
  version: string;
  supportType: EksSupportType;
  platformVersion: string; // "eks.1"
  roleArn: string;
  vpcId: string;
  subnetIds: string[];
  securityGroupIds: string[];
  endpointAccess: EksEndpointAccess;
  /** API server URL; null until the cluster is ACTIVE. */
  endpoint: string | null;
  /** Always the private in-network URL, https://rivaneks-<id>:6443. */
  privateEndpoint: string;
  /** VM port when the endpoint is public, otherwise null. */
  publicPort: number | null;
  /** Base64 PEM, null until ACTIVE. */
  certificateAuthority: string | null;
  addons: EksAddon[];
  tags: EksTag[];
  nodeGroupCount: number;
  nodeCount: number;
  createdAt: number;
  failureMessage: string | null;
  /** Cluster control plane price per hour (USD). */
  hourlyRate: number;
  simulated: boolean;
  accessConfig?: { authenticationMode: "API" | "API_AND_CONFIG_MAP"; bootstrapClusterCreatorAdminPermissions: boolean };
};

export type EksScaling = { minSize: number; maxSize: number; desiredSize: number };

export type EksNodeGroup = {
  name: string;
  id: string;
  arn: string;
  clusterName: string;
  status: EksNodegroupStatus;
  version: string;
  instanceType: string;
  subnetIds: string[];
  nodeRole: string;
  scaling: EksScaling;
  /** Nodes that currently exist as containers. */
  nodes: EksNode[];
  tags: EksTag[];
  createdAt: number;
  failureMessage: string | null;
  /** Price per node per hour (USD). */
  nodeHourlyRate: number;
};

export type EksNode = {
  name: string; // container / node name, rivaneks-<id>-<ng>-<n>
  ready: boolean;
  cpuPercent: number | null;
  memMb: number | null;
  memPercent: number | null;
};

export type EksUpdateType = "VersionUpdate" | "ScalingConfigUpdate" | "AddonUpdate" | "EndpointAccessUpdate" | "TagUpdate";
export type EksUpdate = {
  id: string;
  type: EksUpdateType;
  status: "InProgress" | "Successful" | "Failed";
  description: string;
  createdAt: number;
  /** Set for node-group updates. */
  nodegroupName?: string;
  errorMessage?: string;
};

// ---------------- Live cluster resources (read-only, through kubectl) ----------------

export type EksResources = {
  /** False when the cluster isn't running or the agent is simulated. */
  live: boolean;
  message?: string;
  nodes: { name: string; status: string; roles: string; version: string; age: string; cpu?: string; memory?: string }[];
  namespaces: { name: string; status: string; age: string }[];
  pods: { namespace: string; name: string; ready: string; status: string; restarts: number; node: string; age: string }[];
  deployments: { namespace: string; name: string; ready: string; upToDate: number; available: number; age: string }[];
  services: { namespace: string; name: string; type: string; clusterIp: string; ports: string; age: string }[];
};

export type EksMetricPoint = { t: number; cpu: number; memMb: number; memPct: number };
/** Node name -> samples (one a minute). */
export type EksMetrics = Record<string, EksMetricPoint[]>;

// ---------------- Request bodies ----------------

export type EksCreateClusterInput = {
  accessConfig?: { authenticationMode?: "API" | "API_AND_CONFIG_MAP"; bootstrapClusterCreatorAdminPermissions?: boolean };
  name: string;
  /** Kubernetes version, e.g. "1.33". Defaults to the catalog default. */
  version?: string;
  /** Free-text IAM role ARN; optional. */
  roleArn?: string;
  vpcId: string;
  /** At least 2 subnets in different Availability Zones. */
  subnetIds: string[];
  securityGroupIds?: string[];
  endpointAccess?: EksEndpointAccess;
  /** Optional add-ons on top of the defaults (coredns, kube-proxy). Names from the catalog. */
  addons?: EksAddonName[];
  tags?: EksTag[];
};

export type EksCreateNodeGroupInput = {
  name: string;
  instanceType: string;
  scaling: EksScaling;
  /** Subset of the cluster's subnets. Defaults to all of them. */
  subnetIds?: string[];
  nodeRole?: string;
  tags?: EksTag[];
};

export type EksUpdateClusterInput = {
  /** Upgrade the Kubernetes version (one minor at a time, no downgrades). */
  version?: string;
  tags?: EksTag[];
  endpointAccess?: EksEndpointAccess;
};

export type EksUpdateNodeGroupInput = {
  scaling?: EksScaling;
  tags?: EksTag[];
};

// ---------------- Responses ----------------

export type EksListClustersResponse = { clusters: EksCluster[]; availability: EksAvailability; limits: EksLimits };
export type EksCreateClusterResponse = { cluster: EksCluster };
export type EksDescribeClusterResponse = {
  cluster: EksCluster;
  nodeGroups: EksNodeGroup[];
  updates: EksUpdate[];
  availability: EksAvailability;
  limits: EksLimits;
};
export type EksListNodeGroupsResponse = { nodeGroups: EksNodeGroup[]; limits: EksLimits };
export type EksNodeGroupResponse = { nodeGroup: EksNodeGroup; updates?: EksUpdate[] };
export type EksAddonsResponse = { addons: EksAddon[]; catalog: EksAddonCatalogItem[] };
export type EksErrorBody = { error: string; errors?: Record<string, string>; code?: string };

/**
 * Routes (all under /api/eks, session cookie auth, Region from the account):
 *   GET    /catalog                                        -> EksCatalog & { availability }
 *   GET    /clusters                                       -> EksListClustersResponse
 *   POST   /clusters            body EksCreateClusterInput -> EksCreateClusterResponse
 *   GET    /clusters/[name]                                -> EksDescribeClusterResponse
 *   PATCH  /clusters/[name]     body EksUpdateClusterInput -> { cluster, update }
 *   DELETE /clusters/[name]                                -> { ok: true }   (409 while node groups exist)
 *   GET    /clusters/[name]/node-groups                    -> EksListNodeGroupsResponse
 *   POST   /clusters/[name]/node-groups  body EksCreateNodeGroupInput -> EksNodeGroupResponse
 *   GET    /clusters/[name]/node-groups/[ng]               -> EksNodeGroupResponse
 *   PATCH  /clusters/[name]/node-groups/[ng] body EksUpdateNodeGroupInput -> EksNodeGroupResponse
 *   DELETE /clusters/[name]/node-groups/[ng]               -> { ok: true }
 *   GET    /clusters/[name]/kubeconfig                     -> text/yaml download (attachment)
 *   GET    /clusters/[name]/resources                      -> EksResources
 *   GET    /clusters/[name]/metrics?minutes=180            -> EksMetrics
 *   GET    /clusters/[name]/addons                         -> EksAddonsResponse
 *   POST   /clusters/[name]/addons   body { name }         -> EksAddonsResponse
 *   DELETE /clusters/[name]/addons/[addon]                 -> EksAddonsResponse
 */
export const EKS_ROUTES = {
  catalog: "/api/eks/catalog",
  clusters: "/api/eks/clusters",
  cluster: (name: string) => `/api/eks/clusters/${encodeURIComponent(name)}`,
  nodeGroups: (name: string) => `/api/eks/clusters/${encodeURIComponent(name)}/node-groups`,
  nodeGroup: (name: string, ng: string) => `/api/eks/clusters/${encodeURIComponent(name)}/node-groups/${encodeURIComponent(ng)}`,
  kubeconfig: (name: string) => `/api/eks/clusters/${encodeURIComponent(name)}/kubeconfig`,
  resources: (name: string) => `/api/eks/clusters/${encodeURIComponent(name)}/resources`,
  metrics: (name: string, minutes = 180) => `/api/eks/clusters/${encodeURIComponent(name)}/metrics?minutes=${minutes}`,
  addons: (name: string) => `/api/eks/clusters/${encodeURIComponent(name)}/addons`,
  addon: (name: string, addon: string) => `/api/eks/clusters/${encodeURIComponent(name)}/addons/${encodeURIComponent(addon)}`,
} as const;

// EKS access API. Times use milliseconds in the console and Unix seconds on AWS REST.
export type EksAccessScope = { type: "cluster" | "namespace"; namespaces?: string[] };
export type EksAssociatedAccessPolicy = { policyArn: string; accessScope: EksAccessScope; associatedAt: number; modifiedAt: number };
export type EksAccessEntry = {
  principalArn: string; accessEntryArn: string; clusterName: string; username: string;
  kubernetesGroups: string[]; type: "STANDARD"; tags: Record<string, string>;
  createdAt: number; modifiedAt: number; associatedAccessPolicies: EksAssociatedAccessPolicy[];
};
export type EksCreateAccessEntryInput = { principalArn: string; username?: string; kubernetesGroups?: string[]; type?: "STANDARD"; tags?: Record<string, string> };
export type EksAccessEntriesResponse = { accessEntries: EksAccessEntry[] };
export const EKS_ACCESS_POLICIES = ["AmazonEKSClusterAdminPolicy", "AmazonEKSAdminPolicy", "AmazonEKSEditPolicy", "AmazonEKSViewPolicy"].map((name) => ({ name, arn: `arn:aws:eks::aws:cluster-access-policy/${name}` }));
export const EKS_ACCESS_ROUTES = {
  entries: (name: string) => `/api/eks/clusters/${encodeURIComponent(name)}/access-entries`,
  entry: (name: string, principal: string) => `/api/eks/clusters/${encodeURIComponent(name)}/access-entries/${encodeURIComponent(principal)}`,
  policies: (name: string, principal: string) => `/api/eks/clusters/${encodeURIComponent(name)}/access-entries/${encodeURIComponent(principal)}/policies`,
} as const;
