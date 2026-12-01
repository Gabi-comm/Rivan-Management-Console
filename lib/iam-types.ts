/** IAM shapes shared by the server and the console (client safe). */

export const ACCESS_LEVELS = ["List", "Read", "Write", "Permissions management", "Tagging"] as const;
export type AccessLevel = (typeof ACCESS_LEVELS)[number];

/** n: name, l: index into ACCESS_LEVELS, d: description, r: resource types ("name?" = optional), c: condition keys. */
export type CatalogAction = { n: string; l: number; d: string; r: string[]; c: string[] };
export type ConditionKeyInfo = { k: string; t: string; d: string };
export type CatalogService = {
  name: string;
  actions: CatalogAction[];
  /** resource type → ARN template, e.g. arn:${Partition}:ec2:${Region}:${Account}:instance/${InstanceId} */
  resources: Record<string, string>;
  conditions: ConditionKeyInfo[];
};
export type CatalogServiceSummary = { prefix: string; name: string; count: number };

export type ConditionBlock = Record<string, Record<string, string | number | boolean | (string | number | boolean)[]>>;
export type PolicyStatement = {
  Sid?: string;
  Effect: "Allow" | "Deny";
  Action?: string | string[];
  NotAction?: string | string[];
  Resource?: string | string[];
  NotResource?: string | string[];
  Principal?: "*" | Record<string, string | string[]>;
  NotPrincipal?: "*" | Record<string, string | string[]>;
  Condition?: ConditionBlock;
};
export type PolicyDocument = { Version?: string; Id?: string; Statement: PolicyStatement | PolicyStatement[] };

export type IamTag = { key: string; value: string };

export type IamEntityType = "user" | "group" | "role";
export type IamPolicyType = "AWS managed" | "AWS managed - job function" | "Customer managed";

export type PolicyVersionView = { versionId: string; isDefault: boolean; createdAt: number; document: string };

export type ManagedPolicyView = {
  id: string;
  name: string;
  arn: string;
  path: string;
  type: IamPolicyType;
  description: string;
  createdAt: number;
  updatedAt: number;
  attachmentCount: number;
  usedAs: "Permissions policy" | "Permissions boundary" | "Permissions policy, Permissions boundary" | "None";
  defaultVersionId: string;
  document: string;
  tags: IamTag[];
};

export type InlinePolicy = { name: string; document: string };

export type UserView = {
  id: string;
  name: string;
  arn: string;
  path: string;
  createdAt: number;
  groups: string[];
  attachedPolicies: string[]; // policy ARNs
  inlinePolicies: InlinePolicy[];
  boundary: string | null;
  tags: IamTag[];
  consolePassword: boolean;
  lastActivity: number | null;
  accessKeyCount: number;
};

export type GroupView = {
  id: string;
  name: string;
  arn: string;
  path: string;
  createdAt: number;
  members: string[];
  attachedPolicies: string[];
  inlinePolicies: InlinePolicy[];
};

export type RoleView = {
  id: string;
  name: string;
  arn: string;
  path: string;
  description: string;
  createdAt: number;
  trustPolicy: string;
  trustedEntities: string;
  serviceLinked: boolean;
  maxSessionDuration: number;
  attachedPolicies: string[];
  inlinePolicies: InlinePolicy[];
  boundary: string | null;
  tags: IamTag[];
  lastActivity: { at: number; region: string } | null;
  instanceProfileArn: string | null;
};

export type ProviderView = {
  id: string;
  name: string;
  arn: string;
  type: "OpenID Connect" | "SAML";
  createdAt: number;
  audiences: string[];
  thumbprints: string[];
};

export type IamAccountSettings = {
  alias: string | null;
  passwordPolicy: {
    minimumLength: number;
    requireUppercase: boolean;
    requireLowercase: boolean;
    requireNumbers: boolean;
    requireSymbols: boolean;
    allowUsersToChange: boolean;
    maxAgeDays: number | null;
    reusePrevention: number | null;
  } | null;
  stsRegions: Record<string, boolean>;
  rootCredentialsManagement: boolean;
  analyzer: { name: string; createdAt: number; unusedAccessDays: number } | null;
};

/** Evaluation result for the policy simulator. */
export type SimulationResult = {
  action: string;
  resource: string;
  decision: "allowed" | "explicitDeny" | "implicitDeny";
  matchedStatements: { source: string; sid: string | null; effect: "Allow" | "Deny" }[];
};
