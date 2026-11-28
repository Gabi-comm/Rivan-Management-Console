/**
 * Shared definitions for the VPC networking resources that have their own list pages
 * (gateways, security, PrivateLink and Lattice…). Imported by both the client forms and
 * the server store, so it must stay free of server-only imports.
 *
 * Other services (EC2, RDS, S3) can read these resources later through the helpers in
 * lib/vpc-network.ts: security groups, subnets, prefix lists, target groups, endpoints.
 */

export type NetworkType =
  | "igw" | "eigw" | "dhcp-options" | "eip" | "nat"
  | "prefix-list" | "pcx" | "route-server" | "nacl" | "sg"
  | "endpoint" | "endpoint-service" | "service-network" | "lattice-service"
  | "resource-config" | "resource-gateway" | "target-group" | "domain-verification";

export type Source =
  | "vpcs" | "subnets" | "securityGroups" | "routeTables" | "prefixLists" | "freeEips"
  | "rivanServices" | "endpointServices" | "serviceNetworks" | "targetGroups"
  | "resourceGateways" | "resourceConfigs";

/** A picker option. `vpcId` lets forms narrow subnets/groups to the chosen VPC. */
export type Option = { id: string; label: string; vpcId?: string | null; hint?: string };
export type Options = Record<Source, Option[]> & { region: string; accountId: string };

export type Values = Record<string, unknown>;

/** One row of a security group or network ACL rule table. */
export type Rule = {
  rule?: number | "*";
  protocol: string;
  port: string;
  peer: string; // CIDR, security group ID or prefix list ID
  action?: "Allow" | "Deny";
  description?: string;
};

export type FieldDef = {
  key: string;
  label: string;
  kind: "text" | "textarea" | "number" | "select" | "multiselect" | "checkbox" | "radio" | "rules";
  hint?: string;
  placeholder?: string;
  required?: boolean;
  options?: { value: string; label: string; hint?: string }[];
  source?: Source;
  /** Narrow `source` options to the VPC chosen in this field. */
  vpcField?: string;
  /** Extra options placed before the `source` ones (e.g. "Allocate a new Elastic IP"). */
  extraOptions?: Option[];
  default?: unknown;
  showIf?: (v: Values) => boolean;
  validate?: "cidr" | "cidr-any" | "ip" | "ip-list" | "domain" | "asn" | "port" | "entries" | "group-name";
  min?: number;
  max?: number;
  ruleKind?: "sg" | "nacl";
  direction?: "inbound" | "outbound";
};

export type RowLike = { id: string; state: string; vpcId: string | null; data: Values };

export type ActionDef = {
  id: string;
  label: string;
  kind: "rename" | "delete" | "form" | "confirm";
  /** For "form": fields edited (prefilled from the resource). For "confirm": the word to type. */
  fields?: FieldDef[];
  confirmWord?: string;
  description?: string;
  when?: (r: RowLike) => boolean;
  dividerBefore?: boolean;
};

export type TypeSpec = {
  type: NetworkType;
  slug: string;
  label: string; // plural, as in the sidebar
  noun: string;
  prefix: string;
  arnType: string;
  createLabel: string;
  deleteLabel: string;
  deleteWord?: string;
  /** Text shown at the top of the create dialog. */
  intro?: string;
  fields: FieldDef[];
  actions: ActionDef[];
  /** VPC-scoped resources follow the sidebar's "Filter by VPC". */
  vpcScoped?: boolean;
};

// ---------------- Building blocks ----------------

const nameField: FieldDef = {
  key: "name", label: "Name tag", kind: "text", hint: "Optional. Creates a tag with the key Name.", placeholder: "my-resource",
};
const requiredName = (label: string, hint: string): FieldDef => ({
  key: "name", label, kind: "text", required: true, hint, validate: "group-name",
});
const vpcField = (hint?: string): FieldDef => ({ key: "vpcId", label: "VPC", kind: "select", source: "vpcs", required: true, hint });
const subnetsField = (required = true): FieldDef => ({
  key: "subnetIds", label: "Subnets", kind: "multiselect", source: "subnets", vpcField: "vpcId", required,
  hint: "Choose subnets in the selected VPC, ideally one per Availability Zone.",
});
const sgField: FieldDef = {
  key: "securityGroupIds", label: "Security groups", kind: "multiselect", source: "securityGroups", vpcField: "vpcId",
  hint: "Controls the traffic allowed to and from the network interfaces.",
};
const authField: FieldDef = {
  key: "authType", label: "Auth type", kind: "radio", default: "NONE",
  options: [
    { value: "NONE", label: "None", hint: "Any client in an associated VPC can reach it." },
    { value: "RIVAN_IAM", label: "Rivan IAM", hint: "Clients must sign requests and pass an auth policy." },
  ],
};
const PROTOCOLS = ["HTTP", "HTTPS", "TCP", "TLS", "UDP", "TCP_UDP", "GRPC"];
const notDefault = (r: RowLike) => !r.data.default;

const rename: ActionDef = { id: "rename", label: "Edit Name tag", kind: "rename" };
const del = (spec: { deleteLabel: string }, when?: (r: RowLike) => boolean): ActionDef => ({
  id: "delete", label: spec.deleteLabel, kind: "delete", when, dividerBefore: true,
});

export const RULE_PROTOCOLS = ["All", "TCP", "UDP", "ICMP"];
/** Common presets for the rule editor's "Type" picker. */
export const RULE_PRESETS: { label: string; protocol: string; port: string }[] = [
  { label: "All traffic", protocol: "All", port: "All" },
  { label: "SSH", protocol: "TCP", port: "22" },
  { label: "HTTP", protocol: "TCP", port: "80" },
  { label: "HTTPS", protocol: "TCP", port: "443" },
  { label: "RDP", protocol: "TCP", port: "3389" },
  { label: "MySQL/Aurora", protocol: "TCP", port: "3306" },
  { label: "PostgreSQL", protocol: "TCP", port: "5432" },
  { label: "DNS (UDP)", protocol: "UDP", port: "53" },
  { label: "All ICMP", protocol: "ICMP", port: "All" },
  { label: "Custom TCP", protocol: "TCP", port: "" },
  { label: "Custom UDP", protocol: "UDP", port: "" },
];

const rulesField = (ruleKind: "sg" | "nacl", direction: "inbound" | "outbound"): FieldDef => ({
  key: direction, label: direction === "inbound" ? "Inbound rules" : "Outbound rules", kind: "rules", ruleKind, direction,
});

// ---------------- Specs ----------------

const S: TypeSpec[] = [
  {
    type: "igw", slug: "internet-gateways", label: "Internet gateways", noun: "internet gateway", prefix: "igw",
    arnType: "internet-gateway", createLabel: "Create internet gateway", deleteLabel: "Delete internet gateway",
    intro: "An internet gateway connects a VPC to the internet. Create it, then attach it to a VPC.",
    fields: [nameField],
    actions: [
      { id: "attach", label: "Attach to VPC", kind: "form", fields: [{ ...vpcField(), source: "vpcs" }], when: (r) => r.state !== "attached" },
      { id: "detach", label: "Detach from VPC", kind: "confirm", confirmWord: "detach", when: (r) => r.state === "attached",
        description: "Resources in the VPC lose internet access through this gateway." },
      rename,
      { id: "delete", label: "Delete internet gateway", kind: "delete", dividerBefore: true, when: (r) => r.state !== "attached" },
    ],
    vpcScoped: true,
  },
  {
    type: "eigw", slug: "egress-only-internet-gateways", label: "Egress-only internet gateways", noun: "egress-only internet gateway",
    prefix: "eigw", arnType: "egress-only-internet-gateway", createLabel: "Create egress only internet gateway",
    deleteLabel: "Delete egress only internet gateway",
    intro: "Lets IPv6 traffic leave the VPC for the internet while blocking connections started from the internet.",
    fields: [nameField, vpcField()],
    actions: [rename, del({ deleteLabel: "Delete egress only internet gateway" })],
    vpcScoped: true,
  },
  {
    type: "dhcp-options", slug: "dhcp-option-sets", label: "DHCP option sets", noun: "DHCP option set", prefix: "dopt",
    arnType: "dhcp-options", createLabel: "Create DHCP option set", deleteLabel: "Delete DHCP option set",
    intro: "Settings handed to instances by DHCP: domain name, DNS, NTP and NetBIOS servers.",
    fields: [
      nameField,
      { key: "domainName", label: "Domain name", kind: "text", placeholder: "example.internal", validate: "domain" },
      { key: "domainNameServers", label: "Domain name servers", kind: "text", default: "RivanProvidedDNS",
        hint: "Up to 4 IPv4 addresses or RivanProvidedDNS, separated by commas." },
      { key: "ntpServers", label: "NTP servers", kind: "text", placeholder: "169.254.169.123", hint: "Optional. Up to 4 IPv4 addresses.", validate: "ip-list" },
      { key: "netbiosNameServers", label: "NetBIOS name servers", kind: "text", hint: "Optional. Up to 4 IPv4 addresses.", validate: "ip-list" },
      { key: "netbiosNodeType", label: "NetBIOS node type", kind: "select",
        options: [{ value: "", label: "None" }, { value: "1", label: "1" }, { value: "2", label: "2 (recommended)" }, { value: "4", label: "4" }, { value: "8", label: "8" }] },
    ],
    actions: [
      { id: "associate-vpc", label: "Associate with VPC", kind: "form", fields: [vpcField("The VPC starts using this option set.")] },
      rename,
      del({ deleteLabel: "Delete DHCP option set" }, notDefault),
    ],
  },
  {
    type: "eip", slug: "elastic-ips", label: "Elastic IPs", noun: "Elastic IP address", prefix: "eipalloc",
    arnType: "elastic-ip", createLabel: "Allocate Elastic IP address", deleteLabel: "Release Elastic IP address", deleteWord: "release",
    intro: "A static public IPv4 address from the Rivan pool. Public IPv4 addresses are billed per hour.",
    fields: [nameField],
    actions: [rename, del({ deleteLabel: "Release Elastic IP address" }, (r) => !r.data.associatedWith)],
  },
  {
    type: "nat", slug: "nat-gateways", label: "NAT gateways", noun: "NAT gateway", prefix: "nat",
    arnType: "natgateway", createLabel: "Create NAT gateway", deleteLabel: "Delete NAT gateway",
    intro: "Lets resources in private subnets reach outside the VPC. NAT gateways are billed per hour.",
    fields: [
      nameField,
      { key: "subnetId", label: "Subnet", kind: "select", source: "subnets", required: true },
      { key: "connectivity", label: "Connectivity type", kind: "radio", default: "public", options: [
        { value: "public", label: "Public", hint: "Reach the internet through an Elastic IP." },
        { value: "private", label: "Private", hint: "Reach other VPCs or on-premises networks only." },
      ] },
      { key: "eipId", label: "Elastic IP allocation ID", kind: "select", source: "freeEips", default: "new",
        extraOptions: [{ id: "new", label: "Allocate a new Elastic IP" }], showIf: (v) => v.connectivity !== "private" },
    ],
    actions: [rename, del({ deleteLabel: "Delete NAT gateway" })],
    vpcScoped: true,
  },
  {
    type: "prefix-list", slug: "managed-prefix-lists", label: "Managed prefix lists", noun: "prefix list", prefix: "pl",
    arnType: "prefix-list", createLabel: "Create prefix list", deleteLabel: "Delete prefix list",
    intro: "A named set of CIDR blocks you can use in security group rules and route tables.",
    fields: [
      requiredName("Prefix list name", "Up to 255 characters."),
      { key: "maxEntries", label: "Max entries", kind: "number", required: true, default: 10, min: 1, max: 1000 },
      { key: "addressFamily", label: "Address family", kind: "radio", default: "IPv4",
        options: [{ value: "IPv4", label: "IPv4" }, { value: "IPv6", label: "IPv6" }] },
      { key: "entries", label: "Prefix list entries", kind: "textarea", validate: "entries", placeholder: "10.0.0.0/16, Office network\n192.168.1.0/24",
        hint: "One CIDR per line. Add a description after a comma." },
    ],
    actions: [
      { id: "modify", label: "Modify prefix list", kind: "form", fields: [
        { key: "maxEntries", label: "Max entries", kind: "number", required: true, min: 1, max: 1000 },
        { key: "entries", label: "Prefix list entries", kind: "textarea", validate: "entries", hint: "One CIDR per line. Add a description after a comma." },
      ] },
      rename,
      del({ deleteLabel: "Delete prefix list" }),
    ],
  },
  {
    type: "pcx", slug: "peering-connections", label: "Peering connections", noun: "peering connection", prefix: "pcx",
    arnType: "vpc-peering-connection", createLabel: "Create peering connection", deleteLabel: "Delete peering connection",
    intro: "Connects two VPCs so they can talk using private IP addresses. Their CIDR blocks can't overlap.",
    fields: [
      nameField,
      { key: "vpcId", label: "VPC ID (Requester)", kind: "select", source: "vpcs", required: true },
      { key: "peerVpcId", label: "VPC ID (Accepter)", kind: "select", source: "vpcs", required: true,
        hint: "Another VPC in this account and Region. The accepter has to accept the request." },
    ],
    actions: [
      { id: "accept", label: "Accept request", kind: "confirm", confirmWord: "accept", when: (r) => r.state === "pending-acceptance",
        description: "Traffic can flow once you add routes to the peer VPC's CIDR in both VPCs' route tables." },
      { id: "reject", label: "Reject request", kind: "confirm", confirmWord: "reject", when: (r) => r.state === "pending-acceptance" },
      rename,
      del({ deleteLabel: "Delete peering connection" }),
    ],
    vpcScoped: true,
  },
  {
    type: "route-server", slug: "route-servers", label: "Route servers", noun: "route server", prefix: "rs",
    arnType: "route-server", createLabel: "Create route server", deleteLabel: "Delete route server",
    intro: "Exchanges routes with network appliances over BGP and updates your VPC route tables.",
    fields: [
      nameField,
      { key: "asn", label: "Rivan-side ASN", kind: "number", required: true, default: 65000, validate: "asn",
        hint: "64512–65534 or 4200000000–4294967294." },
      { key: "persistRoutes", label: "Persist routes", kind: "radio", default: "disable", options: [
        { value: "disable", label: "Disable", hint: "Routes are withdrawn as soon as all BGP sessions go down." },
        { value: "enable", label: "Enable", hint: "Keep routes for a while after BGP sessions go down." },
      ] },
      { key: "vpcId", label: "Associate with VPC", kind: "select", source: "vpcs", hint: "Optional. You can associate it later." },
    ],
    actions: [
      { id: "associate", label: "Associate VPC", kind: "form", fields: [vpcField()], when: (r) => !r.vpcId },
      { id: "disassociate", label: "Disassociate VPC", kind: "confirm", confirmWord: "disassociate", when: (r) => !!r.vpcId },
      rename,
      del({ deleteLabel: "Delete route server" }, (r) => !r.vpcId),
    ],
    vpcScoped: true,
  },
  {
    type: "nacl", slug: "network-acls", label: "Network ACLs", noun: "network ACL", prefix: "acl",
    arnType: "network-acl", createLabel: "Create network ACL", deleteLabel: "Delete network ACL",
    intro: "A stateless firewall for subnets. A new network ACL denies all traffic until you add rules.",
    fields: [nameField, vpcField()],
    actions: [
      { id: "inbound", label: "Edit inbound rules", kind: "form", fields: [rulesField("nacl", "inbound")] },
      { id: "outbound", label: "Edit outbound rules", kind: "form", fields: [rulesField("nacl", "outbound")] },
      { id: "subnets", label: "Edit subnet associations", kind: "form", fields: [
        { key: "subnetIds", label: "Associated subnets", kind: "multiselect", source: "subnets", vpcField: "vpcId",
          hint: "Subnets you remove go back to the VPC's default network ACL." },
      ] },
      rename,
      del({ deleteLabel: "Delete network ACL" }, notDefault),
    ],
    vpcScoped: true,
  },
  {
    type: "sg", slug: "security-groups", label: "Security groups", noun: "security group", prefix: "sg",
    arnType: "security-group", createLabel: "Create security group", deleteLabel: "Delete security groups",
    intro: "A stateful virtual firewall for instances, databases and endpoints. EC2 and RDS use these.",
    fields: [
      requiredName("Security group name", "Up to 255 characters. Can't be changed after creation."),
      { key: "description", label: "Description", kind: "text", required: true, default: "Managed by Rivan Console" },
      vpcField(),
      rulesField("sg", "inbound"),
      { ...rulesField("sg", "outbound"), default: [{ protocol: "All", port: "All", peer: "0.0.0.0/0" }] },
    ],
    actions: [
      { id: "inbound", label: "Edit inbound rules", kind: "form", fields: [rulesField("sg", "inbound")] },
      { id: "outbound", label: "Edit outbound rules", kind: "form", fields: [rulesField("sg", "outbound")] },
      rename,
      del({ deleteLabel: "Delete security groups" }, notDefault),
    ],
    vpcScoped: true,
  },
  {
    type: "endpoint", slug: "endpoints", label: "Endpoints", noun: "endpoint", prefix: "vpce",
    arnType: "vpc-endpoint", createLabel: "Create endpoint", deleteLabel: "Delete endpoints",
    intro: "Reach Rivan services, your endpoint services, resources or service networks privately from a VPC.",
    fields: [
      nameField,
      { key: "category", label: "Type", kind: "radio", default: "rivan", options: [
        { value: "rivan", label: "Rivan services", hint: "S3, EC2, RDS and other Rivan services." },
        { value: "endpoint-service", label: "Endpoint services that use NLBs and GWLBs", hint: "Services shared through PrivateLink." },
        { value: "resource", label: "Resources", hint: "A resource configuration, like a database." },
        { value: "service-network", label: "Service networks", hint: "A Lattice service network." },
      ] },
      { key: "serviceName", label: "Service", kind: "select", source: "rivanServices", required: true, showIf: (v) => v.category === "rivan" },
      { key: "endpointServiceId", label: "Endpoint service", kind: "select", source: "endpointServices", required: true,
        showIf: (v) => v.category === "endpoint-service" },
      { key: "resourceConfigId", label: "Resource configuration", kind: "select", source: "resourceConfigs", required: true,
        showIf: (v) => v.category === "resource" },
      { key: "serviceNetworkId", label: "Service network", kind: "select", source: "serviceNetworks", required: true,
        showIf: (v) => v.category === "service-network" },
      vpcField(),
      { key: "endpointType", label: "Endpoint type", kind: "radio", default: "Interface", showIf: (v) => v.category === "rivan" && isGatewayCapable(v.serviceName),
        options: [{ value: "Interface", label: "Interface" }, { value: "Gateway", label: "Gateway", hint: "Adds a route to the chosen route tables. No hourly charge." }] },
      { key: "routeTableIds", label: "Route tables", kind: "multiselect", source: "routeTables", vpcField: "vpcId", required: true,
        showIf: (v) => isGatewayEndpoint(v) },
      { ...subnetsField(), showIf: (v) => !isGatewayEndpoint(v) },
      { ...sgField, showIf: (v) => !isGatewayEndpoint(v) },
      { key: "privateDns", label: "Enable private DNS name", kind: "checkbox", default: true, showIf: (v) => !isGatewayEndpoint(v) },
    ],
    actions: [rename, del({ deleteLabel: "Delete endpoints" })],
    vpcScoped: true,
  },
  {
    type: "endpoint-service", slug: "endpoint-services", label: "Endpoint services", noun: "endpoint service", prefix: "vpce-svc",
    arnType: "vpc-endpoint-service", createLabel: "Create endpoint service", deleteLabel: "Delete endpoint services",
    intro: "Share an application behind a load balancer with other VPCs through PrivateLink.",
    fields: [
      nameField,
      { key: "loadBalancerType", label: "Load balancer type", kind: "radio", default: "Network", options: [
        { value: "Network", label: "Network" }, { value: "Gateway", label: "Gateway" },
      ] },
      { key: "loadBalancer", label: "Load balancer name", kind: "text", required: true, placeholder: "my-nlb", validate: "group-name",
        hint: "The load balancer that receives the traffic." },
      { key: "acceptanceRequired", label: "Require acceptance for endpoint", kind: "checkbox", default: true,
        hint: "New endpoint connections wait until you accept them." },
      { key: "privateDnsName", label: "Private DNS name", kind: "text", placeholder: "service.example.com", validate: "domain" },
    ],
    actions: [
      { id: "accept-connections", label: "Accept endpoint connection requests", kind: "confirm", confirmWord: "accept",
        when: (r) => Number(r.data.pendingConnections ?? 0) > 0 },
      rename,
      del({ deleteLabel: "Delete endpoint services" }),
    ],
  },
  {
    type: "service-network", slug: "service-networks", label: "Service networks", noun: "service network", prefix: "sn",
    arnType: "servicenetwork", createLabel: "Create service network", deleteLabel: "Delete service network",
    intro: "Groups Lattice services and resources so clients in associated VPCs can reach them.",
    fields: [
      requiredName("Name", "3–63 lowercase letters, numbers and hyphens."),
      authField,
      { key: "vpcIds", label: "VPC associations", kind: "multiselect", source: "vpcs", hint: "Clients in these VPCs can reach the network." },
    ],
    actions: [
      { id: "vpcs", label: "Edit VPC associations", kind: "form", fields: [{ key: "vpcIds", label: "VPC associations", kind: "multiselect", source: "vpcs" }] },
      rename,
      del({ deleteLabel: "Delete service network" }),
    ],
  },
  {
    type: "lattice-service", slug: "lattice-services", label: "Lattice services", noun: "Lattice service", prefix: "svc",
    arnType: "service", createLabel: "Create service", deleteLabel: "Delete service",
    intro: "An application exposed through Lattice. A listener sends requests to a target group.",
    fields: [
      requiredName("Service name", "3–40 lowercase letters, numbers and hyphens."),
      authField,
      { key: "customDomain", label: "Custom domain name", kind: "text", placeholder: "api.example.com", validate: "domain" },
      { key: "serviceNetworkIds", label: "Service network associations", kind: "multiselect", source: "serviceNetworks" },
      { key: "protocol", label: "Listener protocol", kind: "select", default: "HTTPS", options: ["HTTP", "HTTPS", "TLS_PASSTHROUGH"].map((p) => ({ value: p, label: p })) },
      { key: "port", label: "Listener port", kind: "number", default: 443, validate: "port", required: true },
      { key: "targetGroupId", label: "Default action: forward to target group", kind: "select", source: "targetGroups",
        hint: "Optional. Without one, the listener returns a fixed 404." },
    ],
    actions: [
      { id: "networks", label: "Edit service network associations", kind: "form", fields: [
        { key: "serviceNetworkIds", label: "Service network associations", kind: "multiselect", source: "serviceNetworks" },
      ] },
      { id: "routing", label: "Edit listener", kind: "form", fields: [
        { key: "protocol", label: "Listener protocol", kind: "select", options: ["HTTP", "HTTPS", "TLS_PASSTHROUGH"].map((p) => ({ value: p, label: p })) },
        { key: "port", label: "Listener port", kind: "number", validate: "port", required: true },
        { key: "targetGroupId", label: "Default action: forward to target group", kind: "select", source: "targetGroups" },
      ] },
      rename,
      del({ deleteLabel: "Delete service" }),
    ],
  },
  {
    type: "resource-config", slug: "resource-configurations", label: "Resource configurations", noun: "resource configuration",
    prefix: "rcfg", arnType: "resourceconfiguration", createLabel: "Create resource configuration", deleteLabel: "Delete resource configuration",
    intro: "Describes a resource, like a database or an IP address, that you share through a resource gateway.",
    fields: [
      requiredName("Name", "3–40 lowercase letters, numbers and hyphens."),
      { key: "configType", label: "Configuration type", kind: "radio", default: "SINGLE", options: [
        { value: "SINGLE", label: "Resource", hint: "One IP address, domain name or Rivan resource." },
        { value: "GROUP", label: "Resource group", hint: "A group of related resources." },
      ] },
      { key: "resourceGatewayId", label: "Resource gateway", kind: "select", source: "resourceGateways", required: true },
      { key: "identifier", label: "Resource definition", kind: "text", required: true, placeholder: "db.example.internal or 10.0.1.25",
        hint: "A domain name or IP address inside the resource gateway's VPC." },
      { key: "portRanges", label: "Port ranges", kind: "text", default: "443", hint: "For example 443, 5432 or 8000-8100." },
      { key: "serviceNetworkIds", label: "Service network associations", kind: "multiselect", source: "serviceNetworks" },
    ],
    actions: [
      { id: "networks", label: "Edit service network associations", kind: "form", fields: [
        { key: "serviceNetworkIds", label: "Service network associations", kind: "multiselect", source: "serviceNetworks" },
      ] },
      rename,
      del({ deleteLabel: "Delete resource configuration" }),
    ],
  },
  {
    type: "resource-gateway", slug: "resource-gateways", label: "Resource gateways", noun: "resource gateway", prefix: "rgw",
    arnType: "resourcegateway", createLabel: "Create resource gateway", deleteLabel: "Delete resource gateway",
    intro: "The way into a VPC for traffic going to the resources you share.",
    fields: [
      requiredName("Name", "3–40 lowercase letters, numbers and hyphens."),
      vpcField(),
      { key: "ipAddressType", label: "IP address type", kind: "radio", default: "IPV4", options: [
        { value: "IPV4", label: "IPv4" }, { value: "IPV6", label: "IPv6" }, { value: "DUALSTACK", label: "Dual-stack" },
      ] },
      subnetsField(),
      sgField,
    ],
    actions: [rename, del({ deleteLabel: "Delete resource gateway" })],
    vpcScoped: true,
  },
  {
    type: "target-group", slug: "target-groups", label: "Target groups", noun: "target group", prefix: "tg",
    arnType: "targetgroup", createLabel: "Create target group", deleteLabel: "Delete target group",
    intro: "Where a Lattice service sends requests: instances, IP addresses, functions or a load balancer.",
    fields: [
      { key: "targetType", label: "Target type", kind: "radio", default: "INSTANCE", options: [
        { value: "INSTANCE", label: "Instances", hint: "EC2 instances in one VPC." },
        { value: "IP", label: "IP addresses", hint: "Private IP addresses in one VPC." },
        { value: "LAMBDA", label: "Lambda function" },
        { value: "ALB", label: "Application Load Balancer" },
      ] },
      requiredName("Target group name", "3–40 lowercase letters, numbers and hyphens."),
      { key: "protocol", label: "Protocol", kind: "select", default: "HTTPS", options: PROTOCOLS.map((p) => ({ value: p, label: p })),
        showIf: (v) => v.targetType !== "LAMBDA" },
      { key: "port", label: "Port", kind: "number", default: 443, validate: "port", required: true, showIf: (v) => v.targetType !== "LAMBDA" },
      { ...vpcField(), showIf: (v) => v.targetType !== "LAMBDA" },
      { key: "healthCheckPath", label: "Health check path", kind: "text", default: "/", showIf: (v) => v.targetType === "INSTANCE" || v.targetType === "IP" },
    ],
    actions: [
      { id: "targets", label: "Register targets", kind: "form", fields: [
        { key: "targets", label: "Targets", kind: "textarea", hint: "One per line: an instance ID, private IP address, function name or load balancer name. Add :port to override the port." },
      ] },
      rename,
      del({ deleteLabel: "Delete target group" }),
    ],
    vpcScoped: true,
  },
  {
    type: "domain-verification", slug: "domain-verifications", label: "Domain verifications", noun: "domain verification",
    prefix: "dv", arnType: "domainverification", createLabel: "Start domain verification", deleteLabel: "Delete",
    intro: "Prove you own a domain before you use it as a custom domain for a Lattice service or resource.",
    fields: [{ key: "domainName", label: "Domain name", kind: "text", required: true, placeholder: "example.com", validate: "domain" }],
    actions: [
      { id: "check", label: "Check verification status", kind: "confirm", confirmWord: "check", when: (r) => r.state !== "verified",
        description: "Rivan looks up the TXT record in public DNS. This can take a few minutes after you add it." },
      del({ deleteLabel: "Delete" }),
    ],
  },
];

export const RIVAN_SERVICES = ["s3", "dynamodb", "ec2", "rds", "ssm", "logs", "sts", "ecr.api", "secretsmanager", "lambda"];
export function isGatewayCapable(serviceName: unknown) {
  return typeof serviceName === "string" && /\.(s3|dynamodb)$/.test(serviceName);
}
export function isGatewayEndpoint(v: Values) {
  return v.category === "rivan" && isGatewayCapable(v.serviceName) && v.endpointType === "Gateway";
}

export const NETWORK_SPECS = Object.fromEntries(S.map((s) => [s.type, s])) as Record<NetworkType, TypeSpec>;
export const NETWORK_TYPES = S.map((s) => s.type);
export const specBySlug = (slug: string) => S.find((s) => s.slug === slug);

/** Starting values for a create form. */
export function defaultValues(spec: TypeSpec): Values {
  const v: Values = {};
  for (const f of spec.fields) {
    v[f.key] = f.default ?? (f.kind === "multiselect" || f.kind === "rules" ? [] : f.kind === "checkbox" ? false : "");
  }
  return v;
}
