/** IAM console navigation (client safe). */
export type IamNavItem = { label: string; href: string; badge?: string; children?: IamNavItem[]; external?: boolean };
export type IamNavSection = { title: string; items: IamNavItem[] };

export const IAM_NAV: IamNavSection[] = [
  {
    title: "Access management",
    items: [
      { label: "User groups", href: "/console/iam/groups" },
      { label: "Users", href: "/console/iam/users" },
      { label: "Roles", href: "/console/iam/roles" },
      { label: "Policies", href: "/console/iam/policies" },
      { label: "Identity providers", href: "/console/iam/identity-providers" },
      { label: "Account settings", href: "/console/iam/account-settings" },
      { label: "Root access management", href: "/console/iam/root-access-management", badge: "New" },
      { label: "Temporary delegation requests", href: "/console/iam/temporary-delegation" },
      { label: "Credential Broker", href: "/console/iam/credential-broker", badge: "Preview" },
    ],
  },
  {
    title: "Access reports",
    items: [
      {
        label: "Access Analyzer",
        href: "/console/iam/access-analyzer",
        children: [
          { label: "Resource analysis", href: "/console/iam/access-analyzer/resource-analysis" },
          { label: "Unused access", href: "/console/iam/access-analyzer/unused-access" },
          { label: "Analyzer settings", href: "/console/iam/access-analyzer/settings" },
        ],
      },
      { label: "Policy simulator", href: "/console/iam/policy-simulator" },
      { label: "Credential report", href: "/console/iam/credential-report" },
    ],
  },
  {
    title: "Multi-account access",
    items: [
      { label: "Account access manager", href: "/console/iam/multi-account/account-access-manager" },
      { label: "Organization activity", href: "/console/iam/multi-account/organization-activity" },
      { label: "Service control policies", href: "/console/iam/multi-account/service-control-policies" },
      { label: "Resource control policies", href: "/console/iam/multi-account/resource-control-policies" },
    ],
  },
];

export const IAM_RELATED = [
  { label: "IAM Identity Center", href: "/console/iam/multi-account/identity-center" },
  { label: "AWS Organizations", href: "/console/iam/multi-account/organizations" },
  { label: "My security credentials", href: "/console/security-credentials" },
];
