/**
 * AWS managed policies available in every Rivan account. Documents follow the real
 * AWS policies, trimmed to the services Rivan runs where the original lists hundreds.
 */
import type { IamPolicyType, PolicyStatement } from "./iam-types";

export type AwsManagedPolicy = {
  name: string;
  path: string;
  type: IamPolicyType;
  description: string;
  statements: PolicyStatement[];
};

const all = (actions: string[], resource: string | string[] = "*"): PolicyStatement => ({ Effect: "Allow", Action: actions, Resource: resource });
const read = (svc: string) => [`${svc}:Describe*`, `${svc}:Get*`, `${svc}:List*`].filter((a) => !(svc === "s3" && a === "s3:Describe*"));

export const AWS_MANAGED_POLICIES: AwsManagedPolicy[] = [
  { name: "AdministratorAccess", path: "/", type: "AWS managed - job function", description: "Provides full access to AWS services and resources.", statements: [all(["*"])] },
  {
    name: "PowerUserAccess", path: "/", type: "AWS managed - job function",
    description: "Provides full access to AWS services and resources, but does not allow management of Users and groups.",
    statements: [
      { Effect: "Allow", NotAction: ["iam:*", "organizations:*", "account:*"], Resource: "*" },
      all(["iam:CreateServiceLinkedRole", "iam:DeleteServiceLinkedRole", "iam:ListRoles", "organizations:DescribeOrganization", "account:GetAccountInformation", "account:ListRegions"]),
    ],
  },
  {
    name: "ReadOnlyAccess", path: "/", type: "AWS managed - job function",
    description: "Provides read-only access to AWS services and resources.",
    statements: [all([...read("ec2"), ...read("s3"), ...read("rds"), ...read("iam"), ...read("eks"), ...read("cloudwatch"), "sts:GetCallerIdentity", "logs:Describe*", "logs:Get*"])],
  },
  { name: "IAMFullAccess", path: "/", type: "AWS managed", description: "Provides full access to IAM via the AWS Management Console.", statements: [all(["iam:*", "organizations:DescribeAccount", "organizations:DescribeOrganization", "organizations:DescribeOrganizationalUnit", "organizations:DescribePolicy", "organizations:ListChildren", "organizations:ListParents", "organizations:ListPoliciesForTarget", "organizations:ListRoots", "organizations:ListPolicies", "organizations:ListTargetsForPolicy"])] },
  { name: "IAMReadOnlyAccess", path: "/", type: "AWS managed", description: "Provides read only access to IAM via the AWS Management Console.", statements: [all(["iam:GenerateCredentialReport", "iam:GenerateServiceLastAccessedDetails", "iam:Get*", "iam:List*", "iam:SimulateCustomPolicy", "iam:SimulatePrincipalPolicy"])] },
  { name: "IAMUserChangePassword", path: "/", type: "AWS managed", description: "Provides the ability for an IAM user to change their own password.", statements: [all(["iam:ChangePassword"], "arn:aws:iam::*:user/${aws:username}"), all(["iam:GetAccountPasswordPolicy"])] },
  { name: "AmazonS3FullAccess", path: "/", type: "AWS managed", description: "Provides full access to all buckets via the AWS Management Console.", statements: [all(["s3:*", "s3-object-lambda:*"])] },
  { name: "AmazonS3ReadOnlyAccess", path: "/", type: "AWS managed", description: "Provides read only access to all buckets via the AWS Management Console.", statements: [all(["s3:Get*", "s3:List*", "s3:Describe*", "s3-object-lambda:Get*", "s3-object-lambda:List*"])] },
  {
    name: "AmazonEC2FullAccess", path: "/", type: "AWS managed", description: "Provides full access to Amazon EC2 via the AWS Management Console.",
    statements: [
      all(["ec2:*", "elasticloadbalancing:*", "cloudwatch:*", "autoscaling:*"]),
      { Effect: "Allow", Action: "iam:CreateServiceLinkedRole", Resource: "*", Condition: { StringEquals: { "iam:AWSServiceName": ["autoscaling.amazonaws.com", "ec2scheduled.amazonaws.com", "elasticloadbalancing.amazonaws.com"] } } },
    ],
  },
  { name: "AmazonEC2ReadOnlyAccess", path: "/", type: "AWS managed", description: "Provides read only access to Amazon EC2 via the AWS Management Console.", statements: [all(["ec2:Describe*", "ec2:GetSecurityGroupsForVpc", "elasticloadbalancing:Describe*", "cloudwatch:ListMetrics", "cloudwatch:GetMetricStatistics", "cloudwatch:Describe*", "autoscaling:Describe*"])] },
  { name: "AmazonVPCFullAccess", path: "/", type: "AWS managed", description: "Provides full access to Amazon VPC via the AWS Management Console.", statements: [all(["ec2:*Vpc*", "ec2:*Subnet*", "ec2:*Gateway*", "ec2:*Route*", "ec2:*Address*", "ec2:*SecurityGroup*", "ec2:*NetworkAcl*", "ec2:*DhcpOptions*", "ec2:*FlowLogs*", "ec2:*PrefixList*", "ec2:*NetworkInterface*", "ec2:DescribeAvailabilityZones", "ec2:DescribeInstances", "ec2:DescribeTags", "ec2:CreateTags", "ec2:DeleteTags"])] },
  { name: "AmazonVPCReadOnlyAccess", path: "/", type: "AWS managed", description: "Provides read only access to Amazon VPC via the AWS Management Console.", statements: [all(["ec2:DescribeVpc*", "ec2:DescribeSubnets", "ec2:DescribeRouteTables", "ec2:DescribeInternetGateways", "ec2:DescribeNatGateways", "ec2:DescribeSecurityGroup*", "ec2:DescribeNetworkAcls", "ec2:DescribeAddresses", "ec2:DescribeFlowLogs", "ec2:DescribeNetworkInterfaces", "ec2:DescribePrefixLists", "ec2:DescribeTags"])] },
  { name: "AmazonRDSFullAccess", path: "/", type: "AWS managed", description: "Provides full access to Amazon RDS via the AWS Management Console.", statements: [all(["rds:*", "cloudwatch:DescribeAlarms", "cloudwatch:GetMetricStatistics", "cloudwatch:ListMetrics", "ec2:DescribeAccountAttributes", "ec2:DescribeAvailabilityZones", "ec2:DescribeSecurityGroups", "ec2:DescribeSubnets", "ec2:DescribeVpcs", "ec2:DescribeVpcAttribute", "logs:DescribeLogStreams", "logs:GetLogEvents"])] },
  { name: "AmazonRDSReadOnlyAccess", path: "/", type: "AWS managed", description: "Provides read only access to Amazon RDS via the AWS Management Console.", statements: [all(["rds:Describe*", "rds:ListTagsForResource", "ec2:DescribeAccountAttributes", "ec2:DescribeAvailabilityZones", "ec2:DescribeInternetGateways", "ec2:DescribeSecurityGroups", "ec2:DescribeSubnets", "ec2:DescribeVpcAttribute", "ec2:DescribeVpcs", "cloudwatch:GetMetricStatistics", "cloudwatch:ListMetrics", "cloudwatch:GetMetricData", "logs:DescribeLogStreams", "logs:GetLogEvents"])] },
  { name: "AmazonEKSClusterPolicy", path: "/", type: "AWS managed", description: "This policy provides Kubernetes the permissions it requires to manage resources on your behalf.", statements: [all(["autoscaling:DescribeAutoScalingGroups", "autoscaling:UpdateAutoScalingGroup", "ec2:AttachVolume", "ec2:AuthorizeSecurityGroupIngress", "ec2:CreateRoute", "ec2:CreateSecurityGroup", "ec2:CreateTags", "ec2:CreateVolume", "ec2:DeleteRoute", "ec2:DeleteSecurityGroup", "ec2:DeleteVolume", "ec2:Describe*", "ec2:DetachVolume", "ec2:ModifyInstanceAttribute", "ec2:ModifyVolume", "ec2:RevokeSecurityGroupIngress", "elasticloadbalancing:*", "kms:DescribeKey"])] },
  { name: "AmazonEKSWorkerNodePolicy", path: "/", type: "AWS managed", description: "This policy allows Amazon EKS worker nodes to connect to Amazon EKS Clusters.", statements: [all(["ec2:DescribeInstances", "ec2:DescribeInstanceTypes", "ec2:DescribeRouteTables", "ec2:DescribeSecurityGroups", "ec2:DescribeSubnets", "ec2:DescribeVolumes", "ec2:DescribeVolumesModifications", "ec2:DescribeVpcs", "eks:DescribeCluster", "eks-auth:AssumeRoleForPodIdentity"])] },
  { name: "AmazonEKSServiceRolePolicy", path: "/", type: "AWS managed", description: "Permissions used by the EKS service-linked role.", statements: [all(["ec2:CreateNetworkInterface", "ec2:DeleteNetworkInterface", "ec2:DetachNetworkInterface", "ec2:Describe*", "ec2:ModifyNetworkInterfaceAttribute", "iam:GetRole", "iam:ListAttachedRolePolicies"])] },
  { name: "AmazonRDSServiceRolePolicy", path: "/aws-service-role/", type: "AWS managed", description: "Allows Amazon RDS to manage AWS resources on your behalf.", statements: [all(["ec2:AuthorizeSecurityGroupIngress", "ec2:CreateNetworkInterface", "ec2:CreateSecurityGroup", "ec2:DeleteNetworkInterface", "ec2:DeleteSecurityGroup", "ec2:Describe*", "ec2:ModifyNetworkInterfaceAttribute", "ec2:RevokeSecurityGroupIngress", "cloudwatch:PutMetricData", "logs:CreateLogGroup", "logs:CreateLogStream", "logs:PutLogEvents"])] },
  { name: "CloudWatchReadOnlyAccess", path: "/", type: "AWS managed", description: "Provides read only access to CloudWatch.", statements: [all(["cloudwatch:Describe*", "cloudwatch:Get*", "cloudwatch:List*", "logs:Get*", "logs:List*", "logs:Describe*", "logs:FilterLogEvents", "logs:StartQuery", "logs:StopQuery", "logs:TestMetricFilter", "sns:Get*", "sns:List*"])] },
  { name: "CloudWatchAgentServerPolicy", path: "/", type: "AWS managed", description: "Permissions required to use AmazonCloudWatchAgent on servers.", statements: [all(["cloudwatch:PutMetricData", "ec2:DescribeVolumes", "ec2:DescribeTags", "logs:PutLogEvents", "logs:DescribeLogStreams", "logs:DescribeLogGroups", "logs:CreateLogStream", "logs:CreateLogGroup"])] },
  { name: "AmazonSSMManagedInstanceCore", path: "/", type: "AWS managed", description: "The policy for Amazon EC2 Role to enable AWS Systems Manager service core functionality.", statements: [all(["ssm:DescribeAssociation", "ssm:GetDeployablePatchSnapshotForInstance", "ssm:GetDocument", "ssm:DescribeDocument", "ssm:GetManifest", "ssm:GetParameter", "ssm:GetParameters", "ssm:ListAssociations", "ssm:ListInstanceAssociations", "ssm:PutInventory", "ssm:PutComplianceItems", "ssm:PutConfigurePackageResult", "ssm:UpdateAssociationStatus", "ssm:UpdateInstanceAssociationStatus", "ssm:UpdateInstanceInformation", "ssmmessages:CreateControlChannel", "ssmmessages:CreateDataChannel", "ssmmessages:OpenControlChannel", "ssmmessages:OpenDataChannel", "ec2messages:AcknowledgeMessage", "ec2messages:DeleteMessage", "ec2messages:FailMessage", "ec2messages:GetEndpoint", "ec2messages:GetMessages", "ec2messages:SendReply"])] },
  { name: "Billing", path: "/job-function/", type: "AWS managed - job function", description: "Grants permissions for billing and cost management.", statements: [all(["aws-portal:*", "ce:*", "cur:*", "budgets:*", "pricing:*"])] },
  { name: "NetworkAdministrator", path: "/job-function/", type: "AWS managed - job function", description: "Grants full access permissions to AWS services and actions required to set up and configure AWS network resources.", statements: [all(["ec2:*Vpc*", "ec2:*Subnet*", "ec2:*Gateway*", "ec2:*Route*", "ec2:*Address*", "ec2:*NetworkAcl*", "ec2:*NetworkInterface*", "ec2:*SecurityGroup*", "ec2:*FlowLogs*", "ec2:Describe*", "ec2:CreateTags", "ec2:DeleteTags", "route53:*", "cloudwatch:GetMetricData", "logs:Describe*"])] },
  { name: "SystemAdministrator", path: "/job-function/", type: "AWS managed - job function", description: "Grants full access permissions necessary for resources required for application and development operations.", statements: [all(["ec2:*", "rds:*", "s3:*", "cloudwatch:*", "logs:*", "eks:Describe*", "eks:List*", "iam:GetRole", "iam:ListRoles", "iam:PassRole", "iam:ListInstanceProfiles"])] },
  { name: "DatabaseAdministrator", path: "/job-function/", type: "AWS managed - job function", description: "Grants full access permissions to AWS services and actions required to set up and configure AWS database services.", statements: [all(["rds:*", "cloudwatch:*", "logs:*", "ec2:DescribeSecurityGroups", "ec2:DescribeSubnets", "ec2:DescribeVpcs", "s3:CreateBucket", "s3:GetObject", "s3:ListBucket", "s3:PutObject", "iam:GetRole", "iam:ListRoles", "iam:PassRole"])] },
];

export const managedPolicyArn = (p: Pick<AwsManagedPolicy, "name" | "path">) => `arn:aws:iam::aws:policy${p.path}${p.name}`;
export const AWS_POLICY_EPOCH = Date.UTC(2015, 1, 6, 18, 39, 46);
