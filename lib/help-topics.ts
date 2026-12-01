/**
 * Help panel content: what an "Info" link opens. Topics are looked up by key; components
 * that render generic lists pass their title, which is normalised into a key.
 * Client and server safe.
 */
export type HelpTopic = {
  title: string;
  body: string[];
  bullets?: string[];
  learnMore?: { label: string; href: string }[];
};

const DOCS = "https://docs.aws.amazon.com";
const t = (title: string, body: string | string[], extra: Partial<HelpTopic> = {}): HelpTopic => ({
  title,
  body: Array.isArray(body) ? body : [body],
  ...extra,
});

export const HELP_TOPICS: Record<string, HelpTopic> = {
  // Console
  "console-home": t("Console Home", "Console Home shows the services you visited recently and what your resources cost this month. Cost is metered from the resources you create and starts at $0.00."),

  // EC2
  instances: t("Instances", [
    "An instance is a virtual server in the cloud. Each instance runs a machine image (AMI) on an instance type that sets its vCPU and memory.",
    "Use the Instance state menu to stop, start, reboot or terminate. You pay for running instances by the hour; stopped instances only cost for their EBS volumes.",
  ], { learnMore: [{ label: "Amazon EC2 instances", href: `${DOCS}/AWSEC2/latest/UserGuide/Instances.html` }] }),
  "launch-an-instance": t("Launch an instance", [
    "Choose a name, an AMI, an instance type, a key pair and network settings, then launch. The summary on the right shows what will be created.",
    "To connect with SSH, pick a key pair whose private key you have and allow SSH (port 22) in the security group.",
  ], { learnMore: [{ label: "Launch an instance", href: `${DOCS}/AWSEC2/latest/UserGuide/ec2-launch-instance-wizard.html` }] }),
  "key-pairs": t("Key pairs", [
    "A key pair is a public key that Rivan stores and a private key that you keep. Instances put the public key in authorized_keys, so only the holder of the private key can sign in with SSH.",
    "Create a key pair here (the private key downloads once) or import the public key of a key you already have, for example one made in SecureCRT.",
  ], { learnMore: [{ label: "Amazon EC2 key pairs", href: `${DOCS}/AWSEC2/latest/UserGuide/ec2-key-pairs.html` }] }),
  volumes: t("Volumes", "An EBS volume is block storage attached to an instance, like a virtual disk. Root volumes are created at launch; with Delete on termination they are removed together with the instance.", { learnMore: [{ label: "Amazon EBS volumes", href: `${DOCS}/ebs/latest/userguide/ebs-volumes.html` }] }),
  "ami-catalog": t("AMI Catalog", "An Amazon Machine Image (AMI) is the template an instance boots from: the operating system and its default user. Pick one here or in the launch wizard.", { learnMore: [{ label: "Amazon Machine Images", href: `${DOCS}/AWSEC2/latest/UserGuide/AMIs.html` }] }),
  "instance-types": t("Instance types", "The instance type sets the vCPU, memory and network performance of an instance. t-family types are burstable and cheap; m, c and r families are general purpose, compute and memory optimized.", { learnMore: [{ label: "Instance types", href: `${DOCS}/AWSEC2/latest/UserGuide/instance-types.html` }] }),
  "security-groups": t("Security groups", [
    "A security group is a stateful virtual firewall for instances and databases. Inbound rules say which traffic may reach the resource; replies to allowed traffic are allowed automatically.",
    "A rule source can be a CIDR, a prefix list, or another security group, which allows every resource that uses that group.",
  ], { learnMore: [{ label: "Security groups", href: `${DOCS}/vpc/latest/userguide/vpc-security-groups.html` }] }),
  "elastic-ips": t("Elastic IP addresses", "An Elastic IP is a static public IPv4 address. Associate it with an instance so its public address stays the same across stop and start. Public IPv4 addresses are billed by the hour, attached or not.", { learnMore: [{ label: "Elastic IP addresses", href: `${DOCS}/AWSEC2/latest/UserGuide/elastic-ip-addresses-eip.html` }] }),

  // RDS
  "welcome-to-rivan-rds": t("Amazon RDS", "RDS runs relational databases for you: MySQL, MariaDB and PostgreSQL. Rivan starts each DB instance as a real database server, so you can connect with mysql or psql.", { learnMore: [{ label: "What is Amazon RDS?", href: `${DOCS}/AmazonRDS/latest/UserGuide/Welcome.html` }] }),
  "automated-backups": t("Automated backups", "Automated backups and snapshots let you restore a DB instance to an earlier point. Snapshots you take manually stay until you delete them.", { learnMore: [{ label: "Backing up and restoring", href: `${DOCS}/AmazonRDS/latest/UserGuide/CHAP_CommonTasks.BackupRestore.html` }] }),
  "exports-in-amazon-s3": t("Exports in Amazon S3", "Export a DB snapshot to an S3 bucket to analyze it or keep it outside the database service.", { learnMore: [{ label: "Exporting snapshot data to S3", href: `${DOCS}/AmazonRDS/latest/UserGuide/USER_ExportSnapshot.html` }] }),

  // S3
  "general-purpose-buckets": t("Buckets", [
    "A bucket is a container for objects. Bucket names are global, so pick a name nobody else uses.",
    "Block Public Access is on by default. Grant access with bucket policies and IAM policies instead of making objects public.",
  ], { learnMore: [{ label: "Buckets overview", href: `${DOCS}/AmazonS3/latest/userguide/UsingBucket.html` }] }),
  objects: t("Objects", "Objects are the files stored in a bucket. Folders are only key prefixes. Upload, download, copy, or share an object with a presigned URL that expires.", { learnMore: [{ label: "Working with objects", href: `${DOCS}/AmazonS3/latest/userguide/uploading-downloading-objects.html` }] }),
  "create-bucket": t("Create bucket", "Name the bucket, pick its Region, and choose ownership, Block Public Access, versioning and encryption. You can change most settings later; the name and Region are fixed.", { learnMore: [{ label: "Creating a bucket", href: `${DOCS}/AmazonS3/latest/userguide/create-bucket-overview.html` }] }),

  // VPC
  "create-vpc": t("Create VPC", [
    "A VPC is your private network in a Region. Choose an IPv4 CIDR block (for example 10.0.0.0/16) that doesn't overlap networks you want to connect.",
    "\"VPC and more\" also creates subnets, route tables and gateways for a common layout.",
  ], { learnMore: [{ label: "Create a VPC", href: `${DOCS}/vpc/latest/userguide/create-vpc.html` }] }),
  "create-subnet": t("Create subnet", "A subnet is a range of addresses in one Availability Zone. Its CIDR must sit inside the VPC CIDR and not overlap other subnets. Rivan, like AWS, reserves the first four and the last address.", { learnMore: [{ label: "Subnets for your VPC", href: `${DOCS}/vpc/latest/userguide/configure-subnets.html` }] }),
  "create-route-table": t("Create route table", "A route table decides where traffic from its subnets goes. A subnet is public when its route table sends 0.0.0.0/0 to an internet gateway.", { learnMore: [{ label: "Route tables", href: `${DOCS}/vpc/latest/userguide/VPC_Route_Tables.html` }] }),
  "your-vpcs": t("Your VPCs", "Each Region has a default VPC plus the VPCs you create. Select a VPC to see its CIDR blocks, DNS settings, resource map and flow logs.", { learnMore: [{ label: "How Amazon VPC works", href: `${DOCS}/vpc/latest/userguide/how-it-works.html` }] }),
  "resource-map": t("Resource map", "The resource map draws how the VPC's subnets, route tables and gateways connect, so you can check which subnets reach the internet."),
  "resources-by-region": t("Resources by Region", "Counts of your VPC resources in each Region. Select a Region to switch to it."),
  "vpc-encryption-controls": t("VPC encryption controls", "Encryption controls audit or enforce that traffic inside a VPC is encrypted in transit."),
  subnets: t("Subnets", "Subnets split a VPC's address range across Availability Zones. Public subnets route to an internet gateway; private subnets don't.", { learnMore: [{ label: "Subnets", href: `${DOCS}/vpc/latest/userguide/configure-subnets.html` }] }),
  "route-tables": t("Route tables", "Each subnet is associated with one route table. The most specific route that matches a destination wins; the local route keeps traffic inside the VPC.", { learnMore: [{ label: "Route tables", href: `${DOCS}/vpc/latest/userguide/VPC_Route_Tables.html` }] }),
  "internet-gateways": t("Internet gateways", "An internet gateway connects a VPC to the internet. Attach it to the VPC, then route 0.0.0.0/0 to it from a public subnet's route table.", { learnMore: [{ label: "Internet gateways", href: `${DOCS}/vpc/latest/userguide/VPC_Internet_Gateway.html` }] }),
  "nat-gateways": t("NAT gateways", "A NAT gateway in a public subnet lets instances in private subnets start connections to the internet without being reachable from it. NAT gateways are billed per hour and per GB.", { learnMore: [{ label: "NAT gateways", href: `${DOCS}/vpc/latest/userguide/vpc-nat-gateway.html` }] }),
  "network-acls": t("Network ACLs", "A network ACL is a stateless firewall for a subnet. Rules are evaluated in number order and need matching inbound and outbound rules.", { learnMore: [{ label: "Network ACLs", href: `${DOCS}/vpc/latest/userguide/vpc-network-acls.html` }] }),
  endpoints: t("VPC endpoints", "An endpoint reaches a service privately from the VPC. A gateway endpoint for S3 adds a prefix-list route to your route tables and has no hourly charge.", { learnMore: [{ label: "VPC endpoints", href: `${DOCS}/vpc/latest/privatelink/concepts.html` }] }),
  "peering-connections": t("Peering connections", "A peering connection routes traffic between two VPCs using private addresses. CIDRs must not overlap, and each side needs routes to the other.", { learnMore: [{ label: "VPC peering", href: `${DOCS}/vpc/latest/peering/what-is-vpc-peering.html` }] }),
  "flow-logs": t("Flow logs", "Flow logs record IP traffic for a VPC, subnet or network interface and deliver it to S3. Rivan writes a lab-generated sample derived from your configuration."),

  // IAM
  "iam-dashboard": t("IAM Dashboard", "IAM controls who can do what in your account. The dashboard shows security recommendations and how many users, groups, roles and policies you have.", { learnMore: [{ label: "What is IAM?", href: `${DOCS}/IAM/latest/UserGuide/introduction.html` }] }),
  roles: t("Roles", [
    "An IAM role is an identity with specific permissions whose credentials are temporary. Roles are assumed by entities you trust: an AWS service such as EC2, another account, or federated users.",
    "The trust policy says who may assume the role; permissions policies say what the role may do.",
  ], { learnMore: [{ label: "IAM roles", href: `${DOCS}/IAM/latest/UserGuide/id_roles.html` }] }),
  "select-trusted-entity": t("Select trusted entity", "The trusted entity is who can assume the role. For an EC2 instance, choose AWS service and the EC2 use case; Rivan then creates an instance profile with the same name.", { learnMore: [{ label: "Creating a role", href: `${DOCS}/IAM/latest/UserGuide/id_roles_create.html` }] }),
  "add-permissions": t("Add permissions", "By default, a role has no permissions. You can choose to attach an existing permissions policy or create a new policy. The policy defines the permissions that you want anyone who assumes the role to have.", { learnMore: [{ label: "IAM roles", href: `${DOCS}/IAM/latest/UserGuide/id_roles.html` }] }),
  "permissions-boundary": t("Permissions boundary", "A permissions boundary is a managed policy that sets the most permissions an identity can have. The identity can only do what both its policies and its boundary allow.", { learnMore: [{ label: "Permissions boundaries", href: `${DOCS}/IAM/latest/UserGuide/access_policies_boundaries.html` }] }),
  policies: t("Policies", [
    "A policy is a JSON document that allows or denies actions on resources. AWS managed policies are maintained for you; customer managed policies are yours to edit.",
    "Attach policies to users, groups and roles. An explicit Deny always wins over an Allow.",
  ], { learnMore: [{ label: "Policies and permissions", href: `${DOCS}/IAM/latest/UserGuide/access_policies.html` }] }),
  "specify-permissions": t("Specify permissions", [
    "Build statements with the visual editor or write JSON. Each statement has an Effect, the Actions, the Resources they apply to and optional Conditions.",
    "Switching between Visual and JSON keeps your work.",
  ], { learnMore: [{ label: "IAM JSON policy reference", href: `${DOCS}/IAM/latest/UserGuide/reference_policies.html` }] }),
  "review-and-create": t("Review and create", "Name the policy and check the summary: for each service, the access level it grants, which resources and under which conditions."),
  "permissions-defined-in-this-policy": t("Permissions defined in this policy", "The summary groups the policy by service. \"Full access\" means every action of the service is allowed; \"Limited\" lists the access levels that are partly allowed.", { learnMore: [{ label: "Policy summaries", href: `${DOCS}/IAM/latest/UserGuide/access_policies_understand.html` }] }),
  "add-tags": t("Add tags", "Tags are key-value pairs that help you find, organize and control access to resources. A resource can have up to 50 tags."),
  users: t("IAM users", "An IAM user is a long-term identity for a person or an application. Give users permissions through groups, and give programs access keys only when a role can't be used.", { learnMore: [{ label: "IAM users", href: `${DOCS}/IAM/latest/UserGuide/id_users.html` }] }),
  "user-groups": t("User groups", "A user group is a collection of users. Policies attached to the group apply to every member, which is easier than attaching policies to each user.", { learnMore: [{ label: "IAM user groups", href: `${DOCS}/IAM/latest/UserGuide/id_groups.html` }] }),
  "identity-providers": t("Identity providers", "An identity provider lets users from outside the account (OIDC or SAML 2.0) assume roles without IAM users.", { learnMore: [{ label: "Identity providers and federation", href: `${DOCS}/IAM/latest/UserGuide/id_roles_providers.html` }] }),
  "account-settings": t("Account settings", "Set the password policy for IAM users and choose which Regions STS issues temporary credentials in."),
  "access-analyzer": t("Access Analyzer", "Access Analyzer finds resources shared outside your account and access that nobody uses, so you can remove it.", { learnMore: [{ label: "IAM Access Analyzer", href: `${DOCS}/IAM/latest/UserGuide/what-is-access-analyzer.html` }] }),
  "policy-simulator": t("Policy simulator", "The simulator evaluates the policies that you choose and determines the effective permissions for each of the actions that you specify. It uses the same evaluation as real requests."),
  "credential-report": t("Credential report", "A CSV listing every user in the account and the status of their credentials: passwords, access keys and when they were last used."),
  "security-credentials": t("Security credentials", "Access keys let programs such as the AWS CLI sign requests. You can have two keys so you can rotate: create the new key, switch over, then deactivate and delete the old one.", { learnMore: [{ label: "Managing access keys", href: `${DOCS}/IAM/latest/UserGuide/id_credentials_access-keys.html` }] }),
};

/** "Your VPCs (3)" → "your-vpcs". */
export const topicKey = (title: string) =>
  title.toLowerCase().replace(/\(.*?\)/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");

export function helpTopic(key: string, fallbackTitle?: string): HelpTopic {
  const found = HELP_TOPICS[key] ?? HELP_TOPICS[key.replace(/s$/, "")] ?? HELP_TOPICS[`${key}s`];
  if (found) return found;
  const title = fallbackTitle ?? key.replace(/-/g, " ").replace(/^\w/, (c) => c.toUpperCase());
  return t(title, `This page lists your ${title.toLowerCase()} in the current Region. Select one to see its details, or use Actions to change it.`);
}
