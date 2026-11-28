/**
 * Shared definitions for the VPC networking resources that have their own list pages
 * (gateways, security, PrivateLink and Lattice…). Imported by both the client forms and
 * the server store, so it must stay free of server-only imports.
 *
 * Other services (EC2, RDS, S3) can read these resources later through the helpers in
 * lib/vpc-network.ts: security groups, subnets, prefix lists, target groups, endpoints.
 */

import { RDS_CLASSES, RDS_FAMILIES } from "./rds-catalog";

export type NetworkType =
  | "igw" | "eigw" | "dhcp-options" | "eip" | "nat"
  | "prefix-list" | "pcx" | "route-server" | "nacl" | "sg"
  | "endpoint" | "endpoint-service" | "service-network" | "lattice-service"
  | "resource-config" | "resource-gateway" | "target-group" | "domain-verification"
  | "dns-rule-group" | "dns-domain-list" | "firewall" | "firewall-policy" | "container-association"
  | "cgw" | "vgw" | "vpn-concentrator" | "vpn" | "client-vpn" | "nfw-rule-group" | "tls-inspection"
  | "nfw-resource-group" | "vpc-endpoint-association"
  | "va-instance" | "va-trust-provider" | "va-group" | "va-endpoint"
  | "tgw" | "tgw-attachment" | "tgw-policy-table" | "tgw-route-table" | "tgw-multicast" | "tgw-metering"
  | "mirror-filter" | "mirror-target" | "mirror-session"
  | "rds-snapshot" | "rds-subnet-group" | "rds-param-group" | "rds-option-group" | "rds-proxy" | "rds-capacity" | "rds-event-sub";

export type Source =
  | "vpcs" | "subnets" | "securityGroups" | "routeTables" | "prefixLists" | "freeEips"
  | "rivanServices" | "endpointServices" | "serviceNetworks" | "targetGroups"
  | "resourceGateways" | "resourceConfigs"
  | "domainLists" | "firewallPolicies" | "firewalls" | "customerGateways" | "vpnGateways" | "vpnConcentrators"
  | "nfwStatelessGroups" | "nfwStatefulGroups" | "tlsConfigs"
  | "trustProviders" | "vaInstances" | "vaGroups" | "transitGateways" | "tgwAttachments" | "interfaceEndpoints"
  | "mirrorTargets" | "mirrorFilters"
  | "rdsInstances" | "rdsSubnetGroups" | "rdsEventCategories"
  | "ec2Instances";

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
  kind: "text" | "textarea" | "number" | "select" | "multiselect" | "checkbox" | "radio" | "rules" | "dns-rules";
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
  validate?: "cidr" | "cidr-any" | "ip" | "ip-list" | "domain" | "asn" | "port" | "entries" | "group-name" | "email";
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
  /** Keep the dialog open and show the server's message (e.g. a query test result). */
  keepOpen?: boolean;
};

export type TypeSpec = {
  type: NetworkType;
  /** Which console the list page lives in (default: VPC). */
  service?: "vpc" | "rds";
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
  /** One line under the page title. */
  description?: string;
  /** Which toolbar buttons the list shows (defaults: Copy ARNs + Actions). */
  toolbar?: {
    copyArns?: boolean;
    actions?: boolean;
    deleteButton?: boolean;
    viewDetails?: boolean;
    download?: "vpn-config" | "client-vpn";
  };
  banner?: string;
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
    actions: [
      rename,
      { id: "associate", label: "Associate Elastic IP address", kind: "form", when: (r) => !r.data.associatedWith,
        description: "The instance uses this address as its public IPv4 address and keeps it through stop and start.",
        fields: [{ key: "instanceId", label: "Instance", kind: "select", source: "ec2Instances", required: true }] },
      { id: "disassociate", label: "Disassociate Elastic IP address", kind: "confirm", confirmWord: "disassociate",
        when: (r) => r.data.associatedType === "instance" && !!r.data.associatedWith,
        description: "A running instance with auto-assign public IP turned on gets a new public IPv4 address." },
      del({ deleteLabel: "Release Elastic IP address" }, (r) => !r.data.associatedWith),
    ],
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
  // ---------------- DNS firewall ----------------
  {
    type: "dns-rule-group", slug: "dns-firewall-rule-groups", label: "Rule groups", noun: "rule group", prefix: "rslvr-frg",
    arnType: "firewall-rule-group", createLabel: "Create rule group", deleteLabel: "Delete rule group",
    description: "DNS Firewall rule groups filter the DNS queries that leave your VPCs.",
    intro: "A rule group holds DNS filtering rules. Associate it with VPCs to start filtering their queries.",
    fields: [
      requiredName("Rule group name", "Up to 64 letters, numbers, hyphens and underscores."),
      { key: "description", label: "Description", kind: "text" },
      { key: "rules", label: "Rules", kind: "dns-rules", hint: "Rules are checked in priority order. The first match decides." },
      { key: "vpcIds", label: "Associate with VPCs", kind: "multiselect", source: "vpcs", hint: "Optional. You can associate VPCs later." },
    ],
    actions: [
      { id: "rules", label: "Edit rules", kind: "form", fields: [{ key: "rules", label: "Rules", kind: "dns-rules" }] },
      { id: "vpcs", label: "Edit VPC associations", kind: "form", fields: [{ key: "vpcIds", label: "Associated VPCs", kind: "multiselect", source: "vpcs" }] },
      { id: "test", label: "Test a DNS query", kind: "form", keepOpen: true,
        description: "See which rule a query would match and what DNS Firewall would do with it.",
        fields: [{ key: "query", label: "Domain name", kind: "text", required: true, placeholder: "login.example.com", validate: "domain" }] },
      rename,
      del({ deleteLabel: "Delete rule group" }, (r) => !((r.data.vpcIds as string[]) ?? []).length),
    ],
  },
  {
    type: "dns-domain-list", slug: "dns-firewall-domain-lists", label: "Domain lists", noun: "domain list", prefix: "rslvr-fdl",
    arnType: "firewall-domain-list", createLabel: "Add domain list", deleteLabel: "Delete",
    description: "Domain lists hold the domain names that DNS Firewall rules match.",
    fields: [
      requiredName("Domain list name", "Up to 64 letters, numbers, hyphens and underscores."),
      { key: "domains", label: "Domains", kind: "textarea", required: true, placeholder: "example.com\n*.ads.example.net",
        hint: "One domain per line. Start with *. to match every subdomain." },
    ],
    actions: [
      { id: "domains", label: "Edit domains", kind: "form", fields: [
        { key: "domains", label: "Domains", kind: "textarea", required: true, hint: "One domain per line. Start with *. to match every subdomain." },
      ] },
      del({ deleteLabel: "Delete" }),
    ],
    toolbar: { copyArns: false, actions: false, deleteButton: true, viewDetails: true },
  },
  // ---------------- Network Firewall ----------------
  {
    type: "firewall", slug: "firewalls", label: "Firewalls", noun: "firewall", prefix: "fw",
    arnType: "firewall", createLabel: "Create firewall", deleteLabel: "Delete firewall",
    description: "This page lists your firewalls in Rivan Network Firewall.",
    intro: "A stateful, managed firewall for a VPC. It gets an endpoint in each firewall subnet you choose.",
    fields: [
      requiredName("Name", "Up to 128 letters, numbers and hyphens."),
      { key: "description", label: "Description", kind: "text" },
      vpcField(),
      { key: "subnetIds", label: "Firewall subnets", kind: "multiselect", source: "subnets", vpcField: "vpcId", required: true,
        hint: "Use dedicated subnets, one per Availability Zone. Route traffic through the firewall endpoints." },
      { key: "policyId", label: "Firewall policy", kind: "select", source: "firewallPolicies", required: true },
      { key: "deleteProtection", label: "Delete protection", kind: "checkbox", default: true, hint: "Stops the firewall from being deleted by mistake." },
    ],
    actions: [
      { id: "policy", label: "Change firewall policy", kind: "form", fields: [
        { key: "policyId", label: "Firewall policy", kind: "select", source: "firewallPolicies", required: true },
      ] },
      { id: "subnets", label: "Edit firewall subnets", kind: "form", fields: [
        { key: "subnetIds", label: "Firewall subnets", kind: "multiselect", source: "subnets", vpcField: "vpcId", required: true },
      ] },
      { id: "protection", label: "Change delete protection", kind: "form", fields: [
        { key: "deleteProtection", label: "Delete protection", kind: "checkbox" },
      ] },
      rename,
      del({ deleteLabel: "Delete firewall" }, (r) => !r.data.deleteProtection),
    ],
    vpcScoped: true,
  },
  {
    type: "firewall-policy", slug: "firewall-policies", label: "Firewall policies", noun: "firewall policy", prefix: "fwp",
    arnType: "firewall-policy", createLabel: "Create firewall policy", deleteLabel: "Delete",
    description: "This page lists your Network Firewall policies. A policy decides what a firewall does with traffic.",
    fields: [
      requiredName("Name", "Up to 128 letters, numbers and hyphens."),
      { key: "description", label: "Description", kind: "text" },
      { key: "statelessDefault", label: "Stateless default action", kind: "radio", default: "forward", options: [
        { value: "forward", label: "Forward to stateful rule groups" },
        { value: "pass", label: "Pass" },
        { value: "drop", label: "Drop" },
      ] },
      { key: "ruleOrder", label: "Stateful rule evaluation order", kind: "radio", default: "strict", options: [
        { value: "strict", label: "Strict order", hint: "Rules run in the order you set, then the default action applies." },
        { value: "action", label: "Action order", hint: "Pass rules run first, then drop, reject and alert rules." },
      ] },
      { key: "statefulDefault", label: "Stateful default action", kind: "select", default: "drop-established",
        showIf: (v) => v.ruleOrder === "strict",
        options: [
          { value: "none", label: "None" },
          { value: "drop-established", label: "Drop established" },
          { value: "drop-strict", label: "Drop all" },
          { value: "alert-established", label: "Alert established" },
        ] },
      { key: "statelessRuleGroupIds", label: "Stateless rule groups", kind: "multiselect", source: "nfwStatelessGroups",
        hint: "Run first, on every packet." },
      { key: "statefulRuleGroupIds", label: "Stateful rule groups", kind: "multiselect", source: "nfwStatefulGroups",
        hint: "Run on traffic the stateless default action forwards." },
      { key: "tlsInspectionId", label: "TLS inspection configuration", kind: "select", source: "tlsConfigs",
        hint: "Optional. Decrypts TLS so stateful rules can inspect it." },
    ],
    actions: [
      { id: "groups", label: "Edit rule groups", kind: "form", fields: [
        { key: "statelessRuleGroupIds", label: "Stateless rule groups", kind: "multiselect", source: "nfwStatelessGroups" },
        { key: "statefulRuleGroupIds", label: "Stateful rule groups", kind: "multiselect", source: "nfwStatefulGroups" },
        { key: "tlsInspectionId", label: "TLS inspection configuration", kind: "select", source: "tlsConfigs" },
      ] },
      del({ deleteLabel: "Delete" }),
    ],
    toolbar: { copyArns: false, deleteButton: true },
  },
  {
    type: "container-association", slug: "container-associations", label: "Container associations", noun: "container association",
    prefix: "fwca", arnType: "container-association", createLabel: "Create container association", deleteLabel: "Delete",
    description: "Monitor and manage container associations for your container clusters.",
    fields: [
      requiredName("Name", "Up to 128 letters, numbers and hyphens."),
      { key: "clusterType", label: "Type", kind: "radio", default: "ECS", options: [
        { value: "ECS", label: "Container service cluster (ECS)" }, { value: "EKS", label: "Kubernetes cluster (EKS)" },
      ] },
      { key: "clusterName", label: "Cluster name", kind: "text", required: true, validate: "group-name" },
      { key: "cidrs", label: "CIDRs", kind: "text", required: true, placeholder: "10.0.32.0/20, 10.0.48.0/20",
        hint: "The cluster's pod or task CIDR blocks, separated by commas." },
      { key: "firewallId", label: "Firewall", kind: "select", source: "firewalls", hint: "Optional. The firewall that inspects this cluster's traffic." },
      { key: "description", label: "Description", kind: "text" },
    ],
    actions: [del({ deleteLabel: "Delete" })],
    toolbar: { copyArns: false, actions: false, deleteButton: true },
  },
  // ---------------- VPN ----------------
  {
    type: "cgw", slug: "customer-gateways", label: "Customer gateways", noun: "customer gateway", prefix: "cgw",
    arnType: "customer-gateway", createLabel: "Create customer gateway", deleteLabel: "Delete customer gateway",
    intro: "Represents your router or firewall on the other end of a Site-to-Site VPN.",
    fields: [
      nameField,
      { key: "bgpAsn", label: "BGP ASN", kind: "number", required: true, default: 65000, min: 1, max: 4294967294,
        hint: "Your device's ASN. Use 65000 if you don't run BGP." },
      { key: "ipAddress", label: "IP address", kind: "text", required: true, validate: "ip", placeholder: "203.0.113.12",
        hint: "The public IPv4 address of your device." },
      { key: "certificateArn", label: "Certificate ARN", kind: "text", hint: "Optional. For certificate-based authentication." },
      { key: "deviceName", label: "Device", kind: "text", placeholder: "pfSense, MikroTik, strongSwan…" },
    ],
    actions: [rename, del({ deleteLabel: "Delete customer gateway" })],
  },
  {
    type: "vgw", slug: "virtual-private-gateways", label: "Virtual private gateways", noun: "virtual private gateway", prefix: "vgw",
    arnType: "vpn-gateway", createLabel: "Create virtual private gateway", deleteLabel: "Delete virtual private gateway",
    intro: "The Rivan side of a Site-to-Site VPN. Attach it to the VPC you want to reach.",
    fields: [
      nameField,
      { key: "asnType", label: "Autonomous System Number (ASN)", kind: "radio", default: "default", options: [
        { value: "default", label: "Rivan default ASN (64512)" }, { value: "custom", label: "Custom ASN" },
      ] },
      { key: "asn", label: "Custom ASN", kind: "number", validate: "asn", required: true, showIf: (v) => v.asnType === "custom" },
    ],
    actions: [
      { id: "attach", label: "Attach to VPC", kind: "form", fields: [vpcField()], when: (r) => r.data.attachment !== "attached" },
      { id: "detach", label: "Detach from VPC", kind: "confirm", confirmWord: "detach", when: (r) => r.data.attachment === "attached",
        description: "VPN connections on this gateway stop reaching the VPC." },
      rename,
      del({ deleteLabel: "Delete virtual private gateway" }, (r) => r.data.attachment !== "attached"),
    ],
    vpcScoped: true,
  },
  {
    type: "vpn-concentrator", slug: "vpn-concentrators", label: "Site-to-Site VPN Concentrators", noun: "VPN Concentrator",
    prefix: "vpn-conc", arnType: "vpn-concentrator", createLabel: "Create VPN Concentrator", deleteLabel: "Delete VPN Concentrator",
    description: "A Site-to-Site VPN Concentrator aggregates and manages multiple VPN connections from remote users or sites.",
    fields: [
      nameField,
      { key: "transitGatewayId", label: "Transit gateway ID", kind: "text", placeholder: "tgw-0123456789abcdef0",
        hint: "Optional. The transit gateway the concentrator attaches to." },
      { key: "concentratorType", label: "Type", kind: "radio", default: "ipsec.1", options: [{ value: "ipsec.1", label: "ipsec.1" }] },
    ],
    actions: [rename, del({ deleteLabel: "Delete VPN Concentrator" })],
  },
  {
    type: "vpn", slug: "vpn-connections", label: "VPN connections", noun: "VPN connection", prefix: "vpn",
    arnType: "vpn-connection", createLabel: "Create VPN connection", deleteLabel: "Delete VPN connection",
    intro: "Two encrypted IPsec tunnels between a customer gateway and a virtual private gateway or concentrator. Billed per hour.",
    fields: [
      nameField,
      { key: "targetType", label: "Target gateway type", kind: "radio", default: "vgw", options: [
        { value: "vgw", label: "Virtual private gateway" }, { value: "concentrator", label: "VPN Concentrator" },
      ] },
      { key: "vgwId", label: "Virtual private gateway", kind: "select", source: "vpnGateways", required: true, showIf: (v) => v.targetType === "vgw" },
      { key: "concentratorId", label: "VPN Concentrator", kind: "select", source: "vpnConcentrators", required: true,
        showIf: (v) => v.targetType === "concentrator" },
      { key: "cgwId", label: "Customer gateway", kind: "select", source: "customerGateways", required: true },
      { key: "routing", label: "Routing options", kind: "radio", default: "static", options: [
        { value: "dynamic", label: "Dynamic (requires BGP)" }, { value: "static", label: "Static" },
      ] },
      { key: "staticRoutes", label: "Static IP prefixes", kind: "text", placeholder: "192.168.0.0/24, 192.168.10.0/24",
        hint: "Your on-premises networks, separated by commas.", showIf: (v) => v.routing === "static" },
    ],
    actions: [rename, del({ deleteLabel: "Delete VPN connection" })],
    toolbar: { download: "vpn-config" },
    vpcScoped: true,
  },
  {
    type: "client-vpn", slug: "client-vpn-endpoints", label: "Client VPN endpoints", noun: "Client VPN endpoint", prefix: "cvpn-endpoint",
    arnType: "client-vpn-endpoint", createLabel: "Create client VPN endpoint", deleteLabel: "Delete Client VPN endpoint",
    banner: "Client VPN endpoints use OpenVPN. Download the client configuration and import it into any OpenVPN-compatible client.",
    intro: "Lets people connect to your VPC from their own devices with an OpenVPN client.",
    fields: [
      nameField,
      { key: "description", label: "Description", kind: "text" },
      { key: "clientCidr", label: "Client IPv4 CIDR", kind: "text", required: true, placeholder: "172.16.0.0/22",
        hint: "Addresses given to connected clients. /12 to /22, and not overlapping the VPC." },
      { key: "serverCertificateArn", label: "Server certificate ARN", kind: "text", required: true, placeholder: "arn:rivan:acm:…" },
      { key: "authType", label: "Authentication", kind: "radio", default: "mutual", options: [
        { value: "mutual", label: "Mutual authentication", hint: "Clients present a certificate." },
        { value: "user", label: "User-based authentication", hint: "Clients sign in with a directory or SAML user." },
      ] },
      vpcField(),
      sgField,
      { key: "transport", label: "Transport protocol", kind: "radio", default: "udp", options: [{ value: "udp", label: "UDP" }, { value: "tcp", label: "TCP" }] },
      { key: "vpnPort", label: "VPN port", kind: "radio", default: "443", options: [{ value: "443", label: "443" }, { value: "1194", label: "1194" }] },
      { key: "splitTunnel", label: "Enable split-tunnel", kind: "checkbox", default: true, hint: "Only traffic for the VPC goes through the VPN." },
      { key: "dnsServers", label: "DNS server IP addresses", kind: "text", validate: "ip-list", placeholder: "10.0.0.2" },
    ],
    actions: [
      { id: "associate", label: "Associate target network", kind: "form", fields: [
        { key: "subnetId", label: "Subnet", kind: "select", source: "subnets", vpcField: "vpcId", required: true },
      ] },
      { id: "authorize", label: "Add authorization rule", kind: "form", fields: [
        { key: "destination", label: "Destination network to enable access", kind: "text", required: true, placeholder: "10.0.0.0/16" },
        { key: "group", label: "Grant access to", kind: "radio", default: "all", options: [
          { value: "all", label: "All users" }, { value: "group", label: "Users in a specific access group" },
        ] },
        { key: "groupId", label: "Access group ID", kind: "text", required: true, showIf: (v) => v.group === "group" },
      ] },
      rename,
      del({ deleteLabel: "Delete Client VPN endpoint" }),
    ],
    toolbar: { download: "client-vpn" },
    vpcScoped: true,
  },
  {
    type: "nfw-rule-group", slug: "network-firewall-rule-groups", label: "Network Firewall rule groups", noun: "rule group",
    prefix: "nfw-rg", arnType: "stateful-rulegroup", createLabel: "Create rule group", deleteLabel: "Delete rule group",
    description: "Rule groups hold the rules a firewall policy applies. Stateless rules look at single packets; stateful rules follow whole connections.",
    intro: "Choose the rule group type and how you want to write its rules. Capacity can't be changed later.",
    fields: [
      { key: "ruleGroupType", label: "Rule group type", kind: "radio", default: "STATEFUL", options: [
        { value: "STATEFUL", label: "Stateful rule group", hint: "Inspects connections in context, like a traditional firewall." },
        { value: "STATELESS", label: "Stateless rule group", hint: "Inspects each packet on its own, in priority order." },
      ] },
      requiredName("Name", "Up to 128 letters, numbers and hyphens. Can't be changed later."),
      { key: "description", label: "Description", kind: "text" },
      { key: "capacity", label: "Capacity", kind: "number", required: true, default: 100, min: 1, max: 30000,
        hint: "The most rules (or domains) this group can ever hold." },
      { key: "format", label: "Rule group format", kind: "radio", default: "standard", showIf: (v) => v.ruleGroupType === "STATEFUL", options: [
        { value: "standard", label: "Standard stateful rules", hint: "Protocol, source, destination and ports, like a classic firewall." },
        { value: "domain-list", label: "Domain list", hint: "Allow or deny HTTP and HTTPS traffic by domain name." },
        { value: "suricata", label: "Suricata compatible rule string", hint: "Write rules in Suricata syntax." },
      ] },
      { key: "statelessRules", label: "Stateless rules", kind: "textarea", showIf: (v) => v.ruleGroupType === "STATELESS",
        placeholder: "10 drop TCP 0.0.0.0/0 ANY 10.0.0.0/16 23\n20 forward ALL 0.0.0.0/0 ANY 0.0.0.0/0 ANY",
        hint: "One rule per line: priority action protocol source source-port destination destination-port. Actions: pass, drop, forward. Ports: ANY, 443 or 1024:65535." },
      { key: "standardRules", label: "Rules", kind: "textarea", showIf: (v) => v.ruleGroupType === "STATEFUL" && v.format === "standard",
        placeholder: "drop TCP ANY ANY -> 10.0.0.0/16 22\npass TCP 10.0.0.0/16 ANY <> ANY 443",
        hint: "One rule per line: action protocol source port direction destination port. Actions: pass, drop, alert, reject. Direction: -> or <>." },
      { key: "domainAction", label: "Action", kind: "radio", default: "DENYLIST", showIf: (v) => v.ruleGroupType === "STATEFUL" && v.format === "domain-list",
        options: [{ value: "ALLOWLIST", label: "Allow", hint: "Only these domains are allowed." }, { value: "DENYLIST", label: "Deny", hint: "These domains are blocked." }] },
      { key: "domains", label: "Domain names", kind: "textarea", showIf: (v) => v.ruleGroupType === "STATEFUL" && v.format === "domain-list",
        placeholder: ".example.com\nupdates.example.org", hint: "One per line. Start with a dot to include every subdomain." },
      { key: "inspectHttp", label: "Inspect HTTP host header", kind: "checkbox", default: true, showIf: (v) => v.ruleGroupType === "STATEFUL" && v.format === "domain-list" },
      { key: "inspectTls", label: "Inspect TLS SNI", kind: "checkbox", default: true, showIf: (v) => v.ruleGroupType === "STATEFUL" && v.format === "domain-list" },
      { key: "suricataRules", label: "Suricata rules", kind: "textarea", showIf: (v) => v.ruleGroupType === "STATEFUL" && v.format === "suricata",
        placeholder: 'drop tls $HOME_NET any -> $EXTERNAL_NET any (tls.sni; content:"evil.example"; msg:"block evil"; sid:1000001; rev:1;)',
        hint: "One rule per line. Every rule needs a unique sid." },
    ],
    actions: [
      { id: "rules", label: "Edit rules", kind: "form", fields: [
        { key: "statelessRules", label: "Stateless rules", kind: "textarea", showIf: (v) => v.ruleGroupType === "STATELESS",
          hint: "priority action protocol source source-port destination destination-port" },
        { key: "standardRules", label: "Rules", kind: "textarea", showIf: (v) => v.format === "standard",
          hint: "action protocol source port direction destination port" },
        { key: "domainAction", label: "Action", kind: "radio", showIf: (v) => v.format === "domain-list",
          options: [{ value: "ALLOWLIST", label: "Allow" }, { value: "DENYLIST", label: "Deny" }] },
        { key: "domains", label: "Domain names", kind: "textarea", showIf: (v) => v.format === "domain-list",
          hint: "One per line. Start with a dot to include every subdomain." },
        { key: "inspectHttp", label: "Inspect HTTP host header", kind: "checkbox", showIf: (v) => v.format === "domain-list" },
        { key: "inspectTls", label: "Inspect TLS SNI", kind: "checkbox", showIf: (v) => v.format === "domain-list" },
        { key: "suricataRules", label: "Suricata rules", kind: "textarea", showIf: (v) => v.format === "suricata" },
      ] },
      { id: "test", label: "Test traffic", kind: "form", keepOpen: true,
        when: (r) => r.data.ruleGroupType === "STATELESS" || r.data.format === "standard" || r.data.format === "domain-list",
        description: "See which rule a connection would match.",
        fields: [
          { key: "protocol", label: "Protocol", kind: "select", default: "TCP", options: ["TCP", "UDP", "ICMP"].map((p) => ({ value: p, label: p })) },
          { key: "source", label: "Source IP", kind: "text", required: true, validate: "ip", placeholder: "10.0.1.15" },
          { key: "destination", label: "Destination IP", kind: "text", required: true, validate: "ip", placeholder: "93.184.216.34" },
          { key: "port", label: "Destination port", kind: "number", default: 443, validate: "port", required: true },
          { key: "host", label: "Domain (HTTP host or TLS SNI)", kind: "text", placeholder: "www.example.com", validate: "domain" },
        ] },
      del({ deleteLabel: "Delete rule group" }),
    ],
    toolbar: { copyArns: false },
  },
  {
    type: "tls-inspection", slug: "tls-inspection-configurations", label: "TLS inspection configurations", noun: "TLS inspection configuration",
    prefix: "tls", arnType: "tls-configuration", createLabel: "Create TLS inspection configuration", deleteLabel: "Delete",
    description: "Decrypt, inspect and re-encrypt TLS traffic so stateful rules can see inside it. Use one in a firewall policy.",
    intro: "Inbound inspection uses your servers' certificates. Outbound inspection uses a CA certificate to sign new ones on the fly.",
    fields: [
      requiredName("Name", "Up to 128 letters, numbers and hyphens. Can't be changed later."),
      { key: "description", label: "Description", kind: "text" },
      { key: "certificateArns", label: "Server certificates for inbound inspection", kind: "textarea", placeholder: "arn:rivan:acm:ap-southeast-1:123456789012:certificate/abc",
        hint: "One certificate ARN per line." },
      { key: "caCertificateArn", label: "CA certificate for outbound inspection", kind: "text", placeholder: "arn:rivan:acm:…",
        hint: "Set at least one server certificate or a CA certificate." },
      { key: "sourceCidrs", label: "Source IP ranges", kind: "text", required: true, default: "0.0.0.0/0", hint: "CIDR blocks, separated by commas." },
      { key: "destinationCidrs", label: "Destination IP ranges", kind: "text", required: true, default: "0.0.0.0/0" },
      { key: "destinationPorts", label: "Destination ports", kind: "text", required: true, default: "443", hint: "Ports or ranges like 443 or 8443:8444." },
      { key: "revocationCheck", label: "Check certificate revocation status", kind: "checkbox", default: false },
      { key: "revokedAction", label: "Action for revoked certificates", kind: "select", default: "DROP", showIf: (v) => v.revocationCheck === true,
        options: ["DROP", "REJECT", "PASS"].map((p) => ({ value: p, label: p.charAt(0) + p.slice(1).toLowerCase() })) },
      { key: "unknownAction", label: "Action for unknown status", kind: "select", default: "PASS", showIf: (v) => v.revocationCheck === true,
        options: ["DROP", "REJECT", "PASS"].map((p) => ({ value: p, label: p.charAt(0) + p.slice(1).toLowerCase() })) },
    ],
    actions: [
      { id: "scope", label: "Edit scope", kind: "form", fields: [
        { key: "sourceCidrs", label: "Source IP ranges", kind: "text", required: true },
        { key: "destinationCidrs", label: "Destination IP ranges", kind: "text", required: true },
        { key: "destinationPorts", label: "Destination ports", kind: "text", required: true },
      ] },
      { id: "certificates", label: "Edit certificates", kind: "form", fields: [
        { key: "certificateArns", label: "Server certificates for inbound inspection", kind: "textarea", hint: "One certificate ARN per line." },
        { key: "caCertificateArn", label: "CA certificate for outbound inspection", kind: "text" },
      ] },
      del({ deleteLabel: "Delete" }),
    ],
    toolbar: { copyArns: false },
  },
  {
    type: "nfw-resource-group", slug: "network-firewall-resource-groups", label: "Network Firewall resource groups", noun: "resource group",
    prefix: "nfw-res", arnType: "resource-group", createLabel: "Create resource group", deleteLabel: "Delete resource group",
    description: "A resource group collects resources by tag, so firewall rules can follow them as they change.",
    intro: "Resources join the group automatically when they carry every tag you list here.",
    fields: [
      requiredName("Name", "Up to 128 letters, numbers and hyphens. Can't be changed later."),
      { key: "description", label: "Description", kind: "text" },
      { key: "tagFilters", label: "Tag filters", kind: "textarea", required: true, placeholder: "Environment=prod\nTeam=payments\nOwner=*",
        hint: "One per line as Key=Value. Use Key=* to match any value. A resource must match every filter." },
      { key: "includeInstances", label: "EC2 instances", kind: "checkbox", default: true },
      { key: "includeSubnets", label: "Subnets", kind: "checkbox", default: false },
      { key: "includeEndpoints", label: "VPC endpoints (network interfaces)", kind: "checkbox", default: false },
    ],
    actions: [
      { id: "filters", label: "Edit tag filters", kind: "form", fields: [
        { key: "tagFilters", label: "Tag filters", kind: "textarea", required: true, hint: "One per line as Key=Value. Use Key=* to match any value." },
        { key: "includeInstances", label: "EC2 instances", kind: "checkbox" },
        { key: "includeSubnets", label: "Subnets", kind: "checkbox" },
        { key: "includeEndpoints", label: "VPC endpoints (network interfaces)", kind: "checkbox" },
      ] },
      del({ deleteLabel: "Delete resource group" }),
    ],
    toolbar: { copyArns: false },
  },
  {
    type: "vpc-endpoint-association", slug: "vpc-endpoint-associations", label: "VPC endpoint associations", noun: "VPC endpoint association",
    prefix: "vpce-assoc", arnType: "vpc-endpoint-association", createLabel: "Create VPC endpoint association", deleteLabel: "Delete",
    description: "Use one firewall in more VPCs. Each association adds a firewall endpoint to a subnet in another VPC.",
    intro: "The firewall keeps its policy. Route the other VPC's traffic through the new endpoint to inspect it.",
    fields: [
      { key: "firewallId", label: "Firewall", kind: "select", source: "firewalls", required: true },
      vpcField("A VPC other than the firewall's own."),
      { key: "subnetId", label: "Subnet", kind: "select", source: "subnets", vpcField: "vpcId", required: true,
        hint: "Use a subnet that holds only firewall endpoints." },
      { key: "description", label: "Description", kind: "text" },
    ],
    actions: [
      { id: "describe", label: "Edit description", kind: "form", fields: [{ key: "description", label: "Description", kind: "text" }] },
      del({ deleteLabel: "Delete" }),
    ],
    vpcScoped: true,
  },
  // ---------------- Rivan Verified Access ----------------
  {
    type: "va-instance", slug: "verified-access-instances", label: "Verified Access instances", noun: "Verified Access instance",
    prefix: "vai", arnType: "verified-access-instance", createLabel: "Create Verified Access instance", deleteLabel: "Delete Verified Access instance",
    description: "Verified Access gives people access to your applications without a VPN, after checking who they are and what device they use.",
    fields: [
      nameField,
      { key: "description", label: "Description", kind: "text" },
      { key: "fips", label: "Enable FIPS 140-2 compliant endpoints", kind: "checkbox", default: false },
      { key: "trustProviderIds", label: "Trust providers", kind: "multiselect", source: "trustProviders", hint: "Optional. You can attach them later." },
    ],
    actions: [
      { id: "providers", label: "Attach or detach trust providers", kind: "form", fields: [
        { key: "trustProviderIds", label: "Trust providers", kind: "multiselect", source: "trustProviders" },
      ] },
      rename,
      del({ deleteLabel: "Delete Verified Access instance" }),
    ],
  },
  {
    type: "va-trust-provider", slug: "verified-access-trust-providers", label: "Verified Access trust providers", noun: "trust provider",
    prefix: "vatp", arnType: "verified-access-trust-provider", createLabel: "Create Verified Access trust provider", deleteLabel: "Delete trust provider",
    description: "A trust provider tells Verified Access who a user is, or how healthy their device is.",
    fields: [
      nameField,
      { key: "policyReference", label: "Policy reference name", kind: "text", required: true, placeholder: "idp",
        hint: "The name your access policies use, like context.idp. Letters, numbers and underscores." },
      { key: "providerType", label: "Trust provider type", kind: "radio", default: "user", options: [
        { value: "user", label: "User trust provider", hint: "Checks identity, like an OIDC sign-in." },
        { value: "device", label: "Device trust provider", hint: "Checks device posture, like a managed laptop." },
      ] },
      { key: "userProvider", label: "User trust provider type", kind: "select", default: "oidc", showIf: (v) => v.providerType === "user",
        options: [{ value: "oidc", label: "OpenID Connect (OIDC)" }, { value: "identity-center", label: "Rivan IAM Identity Center" }] },
      { key: "issuer", label: "Issuer URL", kind: "text", required: true, placeholder: "https://login.example.com",
        showIf: (v) => v.providerType === "user" && v.userProvider === "oidc" },
      { key: "clientId", label: "Client ID", kind: "text", required: true, showIf: (v) => v.providerType === "user" && v.userProvider === "oidc" },
      { key: "deviceProvider", label: "Device trust provider type", kind: "select", default: "jamf", showIf: (v) => v.providerType === "device",
        options: [{ value: "jamf", label: "Jamf" }, { value: "crowdstrike", label: "CrowdStrike" }, { value: "jumpcloud", label: "JumpCloud" }] },
    ],
    actions: [rename, del({ deleteLabel: "Delete trust provider" })],
  },
  {
    type: "va-group", slug: "verified-access-groups", label: "Verified Access groups", noun: "Verified Access group",
    prefix: "vagr", arnType: "verified-access-group", createLabel: "Create Verified Access group", deleteLabel: "Delete Verified Access group",
    description: "Groups endpoints with the same security needs under one access policy.",
    fields: [
      nameField,
      { key: "instanceId", label: "Verified Access instance", kind: "select", source: "vaInstances", required: true },
      { key: "policy", label: "Access policy", kind: "textarea", placeholder: 'permit(principal, action, resource)\nwhen { context.idp.email.address like "*@example.com" };',
        hint: "Optional. Written in Cedar. Without a policy, every request is denied." },
    ],
    actions: [
      { id: "policy", label: "Modify Verified Access group policy", kind: "form", fields: [{ key: "policy", label: "Access policy", kind: "textarea" }] },
      rename,
      del({ deleteLabel: "Delete Verified Access group" }),
    ],
  },
  {
    type: "va-endpoint", slug: "verified-access-endpoints", label: "Verified Access endpoints", noun: "Verified Access endpoint",
    prefix: "vae", arnType: "verified-access-endpoint", createLabel: "Create Verified Access endpoint", deleteLabel: "Delete Verified Access endpoint",
    description: "An application that people reach through Verified Access.",
    fields: [
      nameField,
      { key: "groupId", label: "Verified Access group", kind: "select", source: "vaGroups", required: true },
      { key: "applicationDomain", label: "Application domain", kind: "text", required: true, validate: "domain", placeholder: "app.example.com" },
      { key: "endpointType", label: "Endpoint type", kind: "radio", default: "load-balancer", options: [
        { value: "load-balancer", label: "Load balancer" }, { value: "network-interface", label: "Network interface" }, { value: "rds", label: "RDS database" },
      ] },
      vpcField(),
      subnetsField(),
      sgField,
      { key: "protocol", label: "Protocol", kind: "select", default: "https", options: [{ value: "https", label: "HTTPS" }, { value: "http", label: "HTTP" }, { value: "tcp", label: "TCP" }] },
      { key: "port", label: "Port", kind: "number", default: 443, validate: "port", required: true },
    ],
    actions: [rename, del({ deleteLabel: "Delete Verified Access endpoint" })],
    vpcScoped: true,
  },
  // ---------------- Transit gateways ----------------
  {
    type: "tgw", slug: "transit-gateways", label: "Transit gateways", noun: "transit gateway", prefix: "tgw",
    arnType: "transit-gateway", createLabel: "Create transit gateway", deleteLabel: "Delete transit gateway",
    description: "A transit gateway is a hub that connects your VPCs and VPN connections. Billed per hour and per attachment.",
    fields: [
      nameField,
      { key: "description", label: "Description", kind: "text" },
      { key: "asn", label: "Rivan side Autonomous System Number (ASN)", kind: "number", default: 64512, validate: "asn", required: true },
      { key: "dnsSupport", label: "DNS support", kind: "checkbox", default: true },
      { key: "vpnEcmp", label: "VPN ECMP support", kind: "checkbox", default: true },
      { key: "defaultAssociation", label: "Default route table association", kind: "checkbox", default: true },
      { key: "defaultPropagation", label: "Default route table propagation", kind: "checkbox", default: true },
      { key: "multicast", label: "Multicast support", kind: "checkbox", default: false },
    ],
    actions: [
      { id: "modify", label: "Modify transit gateway", kind: "form", fields: [
        { key: "description", label: "Description", kind: "text" },
        { key: "dnsSupport", label: "DNS support", kind: "checkbox" },
        { key: "vpnEcmp", label: "VPN ECMP support", kind: "checkbox" },
      ] },
      rename,
      del({ deleteLabel: "Delete transit gateway" }),
    ],
  },
  {
    type: "tgw-attachment", slug: "transit-gateway-attachments", label: "Transit gateway attachments", noun: "transit gateway attachment",
    prefix: "tgw-attach", arnType: "transit-gateway-attachment", createLabel: "Create transit gateway attachment", deleteLabel: "Delete transit gateway attachment",
    fields: [
      nameField,
      { key: "tgwId", label: "Transit gateway ID", kind: "select", source: "transitGateways", required: true },
      { key: "attachmentType", label: "Attachment type", kind: "radio", default: "vpc", options: [
        { value: "vpc", label: "VPC" }, { value: "vpn", label: "VPN" }, { value: "peering", label: "Peering connection" },
      ] },
      { ...vpcField(), showIf: (v) => v.attachmentType === "vpc" },
      { ...subnetsField(), hint: "One subnet per Availability Zone the transit gateway should reach.", showIf: (v) => v.attachmentType === "vpc" },
      { key: "cgwId", label: "Customer gateway", kind: "select", source: "customerGateways", required: true, showIf: (v) => v.attachmentType === "vpn" },
      { key: "peerTgwId", label: "Peer transit gateway", kind: "select", source: "transitGateways", required: true, showIf: (v) => v.attachmentType === "peering" },
    ],
    actions: [rename, del({ deleteLabel: "Delete transit gateway attachment" })],
    vpcScoped: true,
  },
  {
    type: "tgw-policy-table", slug: "transit-gateway-policy-tables", label: "Transit gateway policy tables", noun: "policy table",
    prefix: "tgw-ptb", arnType: "transit-gateway-policy-table", createLabel: "Create transit gateway policy table", deleteLabel: "Delete policy table",
    description: "Policy tables route traffic between attachments based on rules, for example for a Cloud WAN core network.",
    fields: [nameField, { key: "tgwId", label: "Transit gateway ID", kind: "select", source: "transitGateways", required: true }],
    actions: [rename, del({ deleteLabel: "Delete policy table" })],
  },
  {
    type: "tgw-route-table", slug: "transit-gateway-route-tables", label: "Transit gateway route tables", noun: "transit gateway route table",
    prefix: "tgw-rtb", arnType: "transit-gateway-route-table", createLabel: "Create transit gateway route table", deleteLabel: "Delete transit gateway route table",
    fields: [nameField, { key: "tgwId", label: "Transit gateway ID", kind: "select", source: "transitGateways", required: true }],
    actions: [
      { id: "routes", label: "Edit static routes", kind: "form", fields: [
        { key: "routes", label: "Routes", kind: "textarea", placeholder: "10.20.0.0/16 tgw-attach-0123456789abcdef0\n0.0.0.0/0 blackhole",
          hint: "One per line: destination CIDR, then an attachment ID or blackhole." },
      ] },
      { id: "associations", label: "Edit associations", kind: "form", fields: [
        { key: "attachmentIds", label: "Associated attachments", kind: "multiselect", source: "tgwAttachments" },
      ] },
      rename,
      del({ deleteLabel: "Delete transit gateway route table" }, (r) => !r.data.default),
    ],
  },
  {
    type: "tgw-multicast", slug: "transit-gateway-multicast", label: "Transit gateway multicast domains", noun: "multicast domain",
    prefix: "tgw-mcast-domain", arnType: "transit-gateway-multicast-domain", createLabel: "Create transit gateway multicast domain",
    deleteLabel: "Delete multicast domain",
    fields: [
      nameField,
      { key: "tgwId", label: "Transit gateway ID", kind: "select", source: "transitGateways", required: true,
        hint: "The transit gateway needs multicast support turned on." },
      { key: "igmpv2", label: "IGMPv2 support", kind: "checkbox", default: false },
      { key: "staticSources", label: "Static sources support", kind: "checkbox", default: false },
      { key: "groupAddresses", label: "Group addresses", kind: "text", placeholder: "224.0.0.251", hint: "Optional. Multicast group IPs, separated by commas.", validate: "ip-list" },
    ],
    actions: [rename, del({ deleteLabel: "Delete multicast domain" })],
  },
  {
    type: "tgw-metering", slug: "metering-policies", label: "Metering policies", noun: "metering policy", prefix: "tgw-mp",
    arnType: "transit-gateway-metering-policy", createLabel: "Create metering policy", deleteLabel: "Delete metering policy",
    description: "Decide which account pays for data sent through a transit gateway: the sender, the receiver, or the gateway owner.",
    fields: [
      nameField,
      { key: "tgwId", label: "Transit gateway ID", kind: "select", source: "transitGateways", required: true },
      { key: "payer", label: "Data processing charged to", kind: "radio", default: "source", options: [
        { value: "source", label: "Source attachment owner" }, { value: "destination", label: "Destination attachment owner" },
        { value: "owner", label: "Transit gateway owner" },
      ] },
    ],
    actions: [rename, del({ deleteLabel: "Delete metering policy" })],
  },
  // ---------------- Traffic Mirroring ----------------
  {
    type: "mirror-filter", slug: "mirror-filters", label: "Traffic mirror filters", noun: "traffic mirror filter", prefix: "tmf",
    arnType: "traffic-mirror-filter", createLabel: "Create traffic mirror filter", deleteLabel: "Delete traffic mirror filter",
    description: "Filters decide which traffic a mirror session copies.",
    fields: [
      nameField,
      { key: "description", label: "Description", kind: "text" },
      { key: "mirrorDns", label: "Mirror Rivan DNS traffic", kind: "checkbox", default: false },
      { key: "inboundRules", label: "Inbound rules", kind: "textarea", placeholder: "100 accept TCP 0.0.0.0/0 10.0.0.0/16 443",
        hint: "One per line: rule-number accept|reject protocol source destination [port]." },
      { key: "outboundRules", label: "Outbound rules", kind: "textarea", placeholder: "100 accept ALL 10.0.0.0/16 0.0.0.0/0" },
    ],
    actions: [
      { id: "rules", label: "Edit rules", kind: "form", fields: [
        { key: "inboundRules", label: "Inbound rules", kind: "textarea", hint: "rule-number accept|reject protocol source destination [port]" },
        { key: "outboundRules", label: "Outbound rules", kind: "textarea" },
      ] },
      rename,
      del({ deleteLabel: "Delete traffic mirror filter" }),
    ],
  },
  {
    type: "mirror-target", slug: "mirror-targets", label: "Traffic mirror targets", noun: "traffic mirror target", prefix: "tmt",
    arnType: "traffic-mirror-target", createLabel: "Create traffic mirror target", deleteLabel: "Delete traffic mirror target",
    description: "Where mirrored traffic goes: a network interface running your analysis tools, or a load balancer in front of them.",
    fields: [
      nameField,
      { key: "description", label: "Description", kind: "text" },
      { key: "targetType", label: "Target type", kind: "radio", default: "network-interface", options: [
        { value: "network-interface", label: "Network interface" }, { value: "nlb", label: "Network Load Balancer" },
        { value: "gwlb-endpoint", label: "Gateway Load Balancer endpoint" },
      ] },
      { key: "target", label: "Target", kind: "select", source: "interfaceEndpoints", required: true, showIf: (v) => v.targetType !== "nlb",
        hint: "Interface endpoints for now. EC2 network interfaces appear here once EC2 is available." },
      { key: "loadBalancer", label: "Load balancer name", kind: "text", required: true, validate: "group-name", showIf: (v) => v.targetType === "nlb" },
    ],
    actions: [rename, del({ deleteLabel: "Delete traffic mirror target" })],
  },
  {
    type: "mirror-session", slug: "mirror-sessions", label: "Traffic mirror sessions", noun: "traffic mirror session", prefix: "tms",
    arnType: "traffic-mirror-session", createLabel: "Create traffic mirror session", deleteLabel: "Delete traffic mirror session",
    description: "Copies traffic from a source network interface to a target, through a filter.",
    fields: [
      nameField,
      { key: "description", label: "Description", kind: "text" },
      { key: "source", label: "Mirror source", kind: "select", source: "interfaceEndpoints", required: true, hint: "The network interface to copy traffic from." },
      { key: "targetId", label: "Mirror target", kind: "select", source: "mirrorTargets", required: true },
      { key: "filterId", label: "Filter", kind: "select", source: "mirrorFilters", required: true },
      { key: "sessionNumber", label: "Session number", kind: "number", default: 1, min: 1, max: 32766, required: true,
        hint: "Lower numbers win when a source has several sessions." },
      { key: "vni", label: "VNI", kind: "number", min: 0, max: 16777215, hint: "Optional. Rivan picks a random one if you leave it empty." },
      { key: "packetLength", label: "Packet length", kind: "number", min: 1, max: 8947, hint: "Optional. Bytes to copy from each packet. Empty means the whole packet." },
    ],
    actions: [rename, del({ deleteLabel: "Delete traffic mirror session" })],
  },
  // ---------------- RDS ----------------
  {
    type: "rds-snapshot", service: "rds", slug: "snapshots", label: "Snapshots", noun: "snapshot", prefix: "rds-snap",
    arnType: "snapshot", createLabel: "Take snapshot", deleteLabel: "Delete snapshot",
    intro: "A snapshot is a full copy of a DB instance's databases. You can restore it to a new DB instance at any time.",
    fields: [
      { key: "instanceId", label: "DB instance", kind: "select", source: "rdsInstances", required: true },
      requiredName("Snapshot name", "1 to 255 lowercase letters, numbers and hyphens, starting with a letter."),
    ],
    actions: [
      { id: "restore", label: "Restore snapshot", kind: "form", description: "Creates a new DB instance with this snapshot's data.", fields: [
        { key: "identifier", label: "DB instance identifier", kind: "text", required: true, placeholder: "restored-database" },
        { key: "instanceClass", label: "DB instance class", kind: "select", default: "db.t3.micro",
          options: RDS_CLASSES.map((c) => ({ value: c.id, label: `${c.id} (${c.vcpu} vCPUs, ${c.memGiB} GiB)` })) },
        { key: "password", label: "Master password", kind: "text", required: true, hint: "The restored instance keeps the snapshot's master username. Set its new password here." },
        { key: "subnetGroupId", label: "DB subnet group", kind: "select", source: "rdsSubnetGroups", required: true },
        { key: "public", label: "Public access", kind: "checkbox", hint: "Reachable from outside the VPC on a port of the Rivan server." },
      ] },
      del({ deleteLabel: "Delete snapshot" }),
    ],
    toolbar: { copyArns: false },
  },
  {
    type: "rds-subnet-group", service: "rds", slug: "subnet-groups", label: "Subnet groups", noun: "DB subnet group", prefix: "rds-sng",
    arnType: "subgrp", createLabel: "Create DB subnet group", deleteLabel: "Delete",
    intro: "A DB subnet group is the set of subnets RDS can place DB instances in. Cover at least two Availability Zones.",
    fields: [
      requiredName("Name", "Letters, numbers, spaces, hyphens, underscores and periods. Can't be changed later."),
      { key: "description", label: "Description", kind: "text", required: true, default: "Created from the Rivan RDS console" },
      vpcField(),
      { ...subnetsField(), hint: "Choose subnets in at least two Availability Zones." },
    ],
    actions: [
      { id: "edit", label: "Edit", kind: "form", fields: [
        { key: "description", label: "Description", kind: "text", required: true },
        { ...subnetsField(), hint: "Choose subnets in at least two Availability Zones." },
      ] },
      del({ deleteLabel: "Delete" }),
    ],
    toolbar: { copyArns: false, deleteButton: true },
  },
  {
    type: "rds-param-group", service: "rds", slug: "parameter-groups", label: "Parameter groups", noun: "parameter group", prefix: "rds-pg",
    arnType: "pg", createLabel: "Create parameter group", deleteLabel: "Delete",
    intro: "Engine settings for DB instances. Changes apply after the instance reboots.",
    fields: [
      requiredName("Parameter group name", "Letters, numbers and hyphens, starting with a letter."),
      { key: "description", label: "Description", kind: "text", required: true },
      { key: "family", label: "Engine family", kind: "select", required: true, default: RDS_FAMILIES[0],
        options: RDS_FAMILIES.map((f) => ({ value: f, label: f })) },
      { key: "groupType", label: "Type", kind: "radio", default: "db", options: [{ value: "db", label: "DB Parameter Group" }] },
    ],
    actions: [
      { id: "parameters", label: "Edit parameters", kind: "form",
        description: "Instances using this group show Pending reboot until you reboot them.",
        fields: [{ key: "parameters", label: "Parameters", kind: "textarea", hint: "One per line as name=value. Lines you remove go back to the default." }] },
      del({ deleteLabel: "Delete" }),
    ],
    toolbar: { copyArns: false },
  },
  {
    type: "rds-option-group", service: "rds", slug: "option-groups", label: "Option groups", noun: "option group", prefix: "rds-og",
    arnType: "og", createLabel: "Create group", deleteLabel: "Delete option group",
    intro: "Extra features for MySQL and MariaDB DB instances.",
    fields: [
      requiredName("Name", "Letters, numbers and hyphens, starting with a letter."),
      { key: "description", label: "Description", kind: "text", required: true },
      { key: "engine", label: "Engine", kind: "select", default: "mysql", options: [{ value: "mysql", label: "MySQL Community" }, { value: "mariadb", label: "MariaDB" }] },
      { key: "major", label: "Major engine version", kind: "select", default: "8.4",
        options: ["8.4", "8.0", "11.4", "10.11"].map((v) => ({ value: v, label: v })), hint: "8.4 and 8.0 are MySQL; 11.4 and 10.11 are MariaDB." },
    ],
    actions: [
      { id: "add-option", label: "Add option", kind: "form", fields: [
        { key: "option", label: "Option", kind: "select", required: true,
          options: [{ value: "", label: "Choose an option" }, { value: "MARIADB_AUDIT_PLUGIN", label: "MARIADB_AUDIT_PLUGIN" }, { value: "MEMCACHED", label: "MEMCACHED" }] },
      ] },
      { id: "delete-option", label: "Delete option", kind: "form", when: (r) => ((r.data.options as unknown[]) ?? []).length > 0, fields: [
        { key: "option", label: "Option", kind: "select", required: true,
          options: [{ value: "", label: "Choose an option" }, { value: "MARIADB_AUDIT_PLUGIN", label: "MARIADB_AUDIT_PLUGIN" }, { value: "MEMCACHED", label: "MEMCACHED" }] },
      ] },
      del({ deleteLabel: "Delete option group" }, (r) => !r.data.default),
    ],
    toolbar: { copyArns: false },
  },
  {
    type: "rds-proxy", service: "rds", slug: "proxies", label: "Proxies", noun: "proxy", prefix: "prx",
    arnType: "db-proxy", createLabel: "Create proxy", deleteLabel: "Delete proxy",
    intro: "A proxy pools and shares database connections, so apps that open many short connections don't overload the database.",
    fields: [
      requiredName("Proxy identifier", "Lowercase letters, numbers and hyphens, starting with a letter."),
      { key: "engineFamily", label: "Engine family", kind: "radio", default: "MYSQL", options: [
        { value: "MYSQL", label: "MariaDB and MySQL" }, { value: "POSTGRESQL", label: "PostgreSQL" },
      ] },
      { key: "targetInstanceId", label: "Database", kind: "select", source: "rdsInstances", required: true },
      { key: "idleTimeout", label: "Idle client connection timeout (minutes)", kind: "number", default: 30, min: 1, max: 480, required: true },
      { key: "requireTls", label: "Require Transport Layer Security", kind: "checkbox", default: true },
      { key: "iamAuth", label: "Rivan IAM database authentication", kind: "checkbox", default: false },
    ],
    actions: [
      { id: "modify", label: "Modify", kind: "form", fields: [
        { key: "idleTimeout", label: "Idle client connection timeout (minutes)", kind: "number", min: 1, max: 480, required: true },
        { key: "requireTls", label: "Require Transport Layer Security", kind: "checkbox" },
      ] },
      del({ deleteLabel: "Delete proxy" }),
    ],
    toolbar: { copyArns: false },
  },
  {
    type: "rds-capacity", service: "rds", slug: "capacity-reservations", label: "Capacity reservations", noun: "capacity reservation",
    prefix: "rds-cr", arnType: "capacity-reservation", createLabel: "Create capacity reservation", deleteLabel: "Cancel reservation",
    deleteWord: "cancel",
    description: "Reserved capacity holds DB instance capacity for a set time, for an engine and instance class you choose.",
    fields: [
      requiredName("Name", "A name to recognize the reservation by."),
      { key: "engine", label: "Engine", kind: "select", default: "mysql", options: [
        { value: "mysql", label: "MySQL Community" }, { value: "mariadb", label: "MariaDB" }, { value: "postgres", label: "PostgreSQL" },
      ] },
      { key: "instanceClass", label: "DB instance class", kind: "select", default: "db.t3.micro", options: RDS_CLASSES.map((c) => ({ value: c.id, label: c.id })) },
      { key: "countPerAz", label: "Reserved capacity per AZ", kind: "number", default: 1, min: 1, max: 10, required: true },
      { key: "durationDays", label: "Duration (days)", kind: "number", default: 30, min: 1, max: 1095, required: true },
    ],
    actions: [del({ deleteLabel: "Cancel reservation" }, (r) => r.state === "active")],
    toolbar: { copyArns: false },
  },
  {
    type: "rds-event-sub", service: "rds", slug: "event-subscriptions", label: "Event subscriptions", noun: "event subscription", prefix: "rds-es",
    arnType: "es", createLabel: "Create event subscription", deleteLabel: "Delete",
    intro: "Get an email when something happens to your databases, like a failure or a finished backup.",
    fields: [
      requiredName("Name", "Letters, numbers and hyphens."),
      { key: "email", label: "Email address", kind: "text", required: true, validate: "email", placeholder: "ops@example.com",
        hint: "In the lab, emails arrive in the Rivan Mail inbox." },
      { key: "sourceType", label: "Source type", kind: "select", default: "all", options: [
        { value: "all", label: "All sources" }, { value: "db-instance", label: "Instances" }, { value: "db-snapshot", label: "Snapshots" },
      ] },
      { key: "sourceIds", label: "Specific sources", kind: "text", hint: "Optional. DB instance identifiers, separated by commas. Empty means all." },
      { key: "categories", label: "Event categories", kind: "multiselect", source: "rdsEventCategories", hint: "Leave all unchecked to get every category." },
      { key: "enabled", label: "Enabled", kind: "checkbox", default: true },
    ],
    actions: [
      { id: "modify", label: "Edit", kind: "form", fields: [
        { key: "email", label: "Email address", kind: "text", required: true, validate: "email" },
        { key: "categories", label: "Event categories", kind: "multiselect", source: "rdsEventCategories" },
        { key: "enabled", label: "Enabled", kind: "checkbox" },
      ] },
      del({ deleteLabel: "Delete" }),
    ],
    toolbar: { copyArns: false },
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

// ---------------- DNS Firewall ----------------

export type DnsRule = {
  priority: number;
  name: string;
  domainListId: string;
  action: "ALLOW" | "ALERT" | "BLOCK" | "AUTO_ALLOWLIST";
  blockResponse?: "NODATA" | "NXDOMAIN" | "OVERRIDE";
  overrideDomain?: string;
};

/** Domain lists Rivan maintains. IDs are stable per region; the domains are a small lab sample. */
export const MANAGED_DOMAIN_LISTS: { name: string; key: string; description: string; domains: string[] }[] = [
  { name: "RivanManagedDomainsAggregateThreatList", key: "agg", description: "Every domain in the other Rivan managed lists.",
    domains: ["malware.test", "*.botnet-c2.test", "phish-login.test", "*.coinminer.test", "evil-updates.test"] },
  { name: "RivanManagedDomainsThreatDetectionList", key: "td", description: "Domains flagged by Rivan threat detection.",
    domains: ["phish-login.test", "*.coinminer.test"] },
  { name: "RivanManagedDomainsBotnetCommandandControl", key: "c2", description: "Known botnet command-and-control domains.",
    domains: ["*.botnet-c2.test"] },
  { name: "RivanManagedDomainsMalwareDomainList", key: "mal", description: "Domains that host or spread malware.",
    domains: ["malware.test", "evil-updates.test"] },
];

/** Stable 17-hex-digit ID for a managed list in a region. */
export function managedListId(region: string, key: string) {
  let a = 2166136261;
  let b = 5381;
  for (const ch of `${region}:${key}`) {
    a = Math.imul(a ^ ch.charCodeAt(0), 16777619) >>> 0;
    b = (Math.imul(b, 33) + ch.charCodeAt(0)) >>> 0;
  }
  return `rslvr-fdl-${(a.toString(16).padStart(8, "0") + b.toString(16).padStart(9, "0")).slice(0, 17)}`;
}

/** Does `domain` match a list entry? "*.example.com" matches subdomains; "example.com" only itself. */
export function domainMatches(entry: string, domain: string) {
  const e = entry.toLowerCase().replace(/\.$/, "");
  const d = domain.toLowerCase().replace(/\.$/, "");
  if (e === "*") return true;
  if (e.startsWith("*.")) return d.endsWith(e.slice(1));
  return d === e;
}
