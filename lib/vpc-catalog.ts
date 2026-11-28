/** VPC console navigation and dashboard layout (client + server safe). */

export type VpcType =
  | "vpc" | "subnet" | "route-table" | "igw" | "eigw" | "dhcp-options" | "eip" | "endpoint" | "eice"
  | "endpoint-service" | "nat" | "pcx" | "nacl" | "sg" | "cgw" | "vgw" | "vpn" | "instance"
  | "encryption-control" | "prefix-list";

export type DashboardCard = { label: string; type: VpcType; href: string };

export const DASHBOARD_LEFT: DashboardCard[] = [
  { label: "VPCs", type: "vpc", href: "/console/vpc/vpcs" },
  { label: "Subnets", type: "subnet", href: "/console/vpc/subnets" },
  { label: "Route Tables", type: "route-table", href: "/console/vpc/route-tables" },
  { label: "Internet Gateways", type: "igw", href: "/console/vpc/internet-gateways" },
  { label: "Egress-only Internet Gateways", type: "eigw", href: "/console/vpc/egress-only-internet-gateways" },
  { label: "DHCP option sets", type: "dhcp-options", href: "/console/vpc/dhcp-option-sets" },
  { label: "Elastic IPs", type: "eip", href: "/console/vpc/elastic-ips" },
  { label: "Endpoints", type: "endpoint", href: "/console/vpc/endpoints" },
  { label: "Instance Connect Endpoints", type: "eice", href: "/console/vpc/instance-connect-endpoints" },
];

export const DASHBOARD_RIGHT: DashboardCard[] = [
  { label: "Endpoint Services", type: "endpoint-service", href: "/console/vpc/endpoint-services" },
  { label: "NAT Gateways", type: "nat", href: "/console/vpc/nat-gateways" },
  { label: "VPC Peering Connections", type: "pcx", href: "/console/vpc/peering-connections" },
  { label: "Network ACLs", type: "nacl", href: "/console/vpc/network-acls" },
  { label: "Security Groups", type: "sg", href: "/console/vpc/security-groups" },
  { label: "Customer Gateways", type: "cgw", href: "/console/vpc/customer-gateways" },
  { label: "Virtual Private Gateways", type: "vgw", href: "/console/vpc/virtual-private-gateways" },
  { label: "Site-to-Site VPN Connections", type: "vpn", href: "/console/vpc/vpn-connections" },
  { label: "Running Instances", type: "instance", href: "/console/ec2/instances" },
];

export type NavItem = { label: string; slug: string; type?: VpcType; badge?: string };
export type NavSection = { title: string; items: NavItem[] };

export const VPC_NAV: NavSection[] = [
  {
    title: "Virtual private cloud",
    items: [
      { label: "Your VPCs", slug: "vpcs", type: "vpc" },
      { label: "Subnets", slug: "subnets", type: "subnet" },
      { label: "Route tables", slug: "route-tables", type: "route-table" },
      { label: "Internet gateways", slug: "internet-gateways", type: "igw" },
      { label: "Egress-only internet gateways", slug: "egress-only-internet-gateways", type: "eigw" },
      { label: "DHCP option sets", slug: "dhcp-option-sets", type: "dhcp-options" },
      { label: "Elastic IPs", slug: "elastic-ips", type: "eip" },
      { label: "Managed prefix lists", slug: "managed-prefix-lists", type: "prefix-list" },
      { label: "NAT gateways", slug: "nat-gateways", type: "nat" },
      { label: "Peering connections", slug: "peering-connections", type: "pcx" },
      { label: "Route servers", slug: "route-servers" },
    ],
  },
  {
    title: "Security",
    items: [
      { label: "Network ACLs", slug: "network-acls", type: "nacl" },
      { label: "Security groups", slug: "security-groups", type: "sg" },
    ],
  },
  {
    title: "PrivateLink and Lattice",
    items: [
      { label: "Getting started", slug: "privatelink-getting-started" },
      { label: "Endpoints", slug: "endpoints", type: "endpoint" },
      { label: "Endpoint services", slug: "endpoint-services", type: "endpoint-service" },
      { label: "Service networks", slug: "service-networks" },
      { label: "Lattice services", slug: "lattice-services" },
      { label: "Resource configurations", slug: "resource-configurations" },
      { label: "Resource gateways", slug: "resource-gateways" },
      { label: "Target groups", slug: "target-groups" },
      { label: "Domain verifications", slug: "domain-verifications", badge: "New" },
    ],
  },
  {
    title: "DNS firewall",
    items: [
      { label: "Rule groups", slug: "dns-firewall-rule-groups" },
      { label: "Domain lists", slug: "dns-firewall-domain-lists" },
    ],
  },
  {
    title: "Network Firewall",
    items: [
      { label: "Firewalls", slug: "firewalls" },
      { label: "Firewall policies", slug: "firewall-policies" },
      { label: "Network Firewall rule groups", slug: "network-firewall-rule-groups" },
      { label: "TLS inspection configurations", slug: "tls-inspection-configurations" },
      { label: "Network Firewall resource groups", slug: "network-firewall-resource-groups" },
      { label: "VPC endpoint associations", slug: "vpc-endpoint-associations" },
      { label: "Container associations", slug: "container-associations" },
    ],
  },
  {
    title: "Virtual private network (VPN)",
    items: [
      { label: "Customer gateways", slug: "customer-gateways", type: "cgw" },
      { label: "Virtual private gateways", slug: "virtual-private-gateways", type: "vgw" },
      { label: "Site-to-Site VPN Concentrators", slug: "vpn-concentrators" },
      { label: "Site-to-Site VPN connections", slug: "vpn-connections", type: "vpn" },
      { label: "Client VPN endpoints", slug: "client-vpn-endpoints" },
    ],
  },
  {
    title: "Rivan Verified Access",
    items: [
      { label: "Verified Access instances", slug: "verified-access-instances" },
      { label: "Verified Access trust providers", slug: "verified-access-trust-providers" },
      { label: "Verified Access groups", slug: "verified-access-groups" },
      { label: "Verified Access endpoints", slug: "verified-access-endpoints" },
    ],
  },
  {
    title: "Transit gateways",
    items: [
      { label: "Transit gateways", slug: "transit-gateways" },
      { label: "Transit gateway attachments", slug: "transit-gateway-attachments" },
      { label: "Transit gateway policy tables", slug: "transit-gateway-policy-tables" },
      { label: "Transit gateway route tables", slug: "transit-gateway-route-tables" },
      { label: "Transit gateway multicast", slug: "transit-gateway-multicast" },
      { label: "Metering policies", slug: "metering-policies" },
    ],
  },
  {
    title: "Traffic Mirroring",
    items: [
      { label: "Mirror sessions", slug: "mirror-sessions" },
      { label: "Mirror targets", slug: "mirror-targets" },
      { label: "Mirror filters", slug: "mirror-filters" },
    ],
  },
];

export function findNavItem(slug: string): NavItem | undefined {
  for (const s of VPC_NAV) {
    const item = s.items.find((i) => i.slug === slug);
    if (item) return item;
  }
}
