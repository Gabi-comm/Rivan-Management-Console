/** The services the console knows about. Safe for client and server. */

export type ServiceInfo = {
  slug: string;
  name: string;
  short: string;
  description: string;
  category: string;
  color: string; // icon tile background
  keywords: string[];
};

export const SERVICES: ServiceInfo[] = [
  {
    slug: "vpc",
    name: "VPC",
    short: "VPC",
    description: "Isolated cloud networks: CIDR blocks, subnets, route tables, gateways",
    category: "Networking & Content Delivery",
    color: "#8c4fff",
    keywords: ["network", "subnet", "route", "cidr", "igw", "nat", "security group"],
  },
  {
    slug: "ec2",
    name: "EC2",
    short: "EC2",
    description: "Virtual servers in the cloud",
    category: "Compute",
    color: "#ed7100",
    keywords: ["instance", "server", "vm", "compute", "ami", "key pair"],
  },
  {
    slug: "rds",
    name: "RDS",
    short: "RDS",
    description: "Managed relational databases: MySQL, PostgreSQL, MariaDB",
    category: "Database",
    color: "#c925d1",
    keywords: ["database", "mysql", "postgres", "sql", "db"],
  },
  {
    slug: "eks",
    name: "EKS",
    short: "EKS",
    description: "Managed Kubernetes clusters you can reach with kubectl",
    category: "Containers",
    color: "#ed7100",
    keywords: ["kubernetes", "k8s", "kubectl", "cluster", "container", "node group", "pods"],
  },
  {
    slug: "s3",
    name: "S3",
    short: "S3",
    description: "Object storage built to store and retrieve any amount of data",
    category: "Storage",
    color: "#7aa116",
    keywords: ["storage", "bucket", "object", "files"],
  },
  {
    slug: "iam",
    name: "IAM",
    short: "IAM",
    description: "Manage access to AWS resources: users, groups, roles and policies",
    category: "Security, Identity, & Compliance",
    color: "#dd344c",
    keywords: ["identity", "access", "user", "role", "policy", "permissions", "group", "sts", "credentials"],
  },
  {
    slug: "cloudwatch",
    name: "CloudWatch",
    short: "CloudWatch",
    description: "Monitor resources and applications: metrics, alarm states and Database Insights",
    category: "Management & Governance",
    color: "#e7157b",
    keywords: ["monitoring", "metrics", "alarms", "dashboard", "insights", "observability", "cpu"],
  },
  {
    slug: "billing",
    name: "Billing and Cost Management",
    short: "Billing",
    description: "View your bill, cost forecast and usage by service",
    category: "Cloud Financial Management",
    color: "#2ea597",
    keywords: ["cost", "bill", "invoice", "forecast", "usage"],
  },
];

export function findService(slug: string): ServiceInfo | undefined {
  return SERVICES.find((s) => s.slug === slug);
}

export function searchServices(q: string): ServiceInfo[] {
  const query = q.trim().toLowerCase();
  if (!query) return SERVICES;
  return SERVICES.filter(
    (s) =>
      s.name.toLowerCase().includes(query) ||
      s.description.toLowerCase().includes(query) ||
      s.keywords.some((k) => k.includes(query) || query.includes(k)),
  );
}
