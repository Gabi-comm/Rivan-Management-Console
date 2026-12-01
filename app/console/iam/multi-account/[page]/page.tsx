import { notFound } from "next/navigation";
import { InfoPage } from "@/components/iam/Pages";

const PAGES: Record<string, { title: string; description: string; empty: string; text: string }> = {
  "account-access-manager": {
    title: "Account access manager",
    description: "Manage which accounts in your organization can be accessed, and by whom, from one place.",
    empty: "No organization",
    text: "This Rivan account isn't part of an AWS Organization. Each student account is a standalone lab account.",
  },
  "organization-activity": {
    title: "Organization activity",
    description: "See when services were last accessed by the accounts and organizational units in your organization.",
    empty: "No organization",
    text: "Organization activity is available only to the management account of an organization.",
  },
  "service-control-policies": {
    title: "Service control policies (SCPs)",
    description: "SCPs set the maximum permissions for the IAM users and roles in an organization's member accounts.",
    empty: "No service control policies",
    text: "SCPs require AWS Organizations. In this lab, use permissions boundaries to cap what users and roles can do.",
  },
  "resource-control-policies": {
    title: "Resource control policies (RCPs)",
    description: "RCPs set the maximum permissions on resources in an organization's member accounts.",
    empty: "No resource control policies",
    text: "RCPs require AWS Organizations. In this lab, use S3 bucket policies and role trust policies to control resource access.",
  },
  "identity-center": {
    title: "IAM Identity Center",
    description: "Sign in workforce users once and give them access to multiple AWS accounts and applications.",
    empty: "Identity Center isn't enabled",
    text: "This lab uses IAM users and roles in a single account. Identity Center needs AWS Organizations.",
  },
  organizations: {
    title: "AWS Organizations",
    description: "Centrally manage and govern multiple AWS accounts.",
    empty: "No organization",
    text: "Each Rivan account is standalone. Organizations, SCPs and RCPs aren't available in the lab.",
  },
};

export async function generateMetadata({ params }: PageProps<"/console/iam/multi-account/[page]">) {
  const { page } = await params;
  return { title: PAGES[page]?.title ?? "Not found" };
}

export default async function Page({ params }: PageProps<"/console/iam/multi-account/[page]">) {
  const { page } = await params;
  const p = PAGES[page];
  if (!p) notFound();
  return <InfoPage title={p.title} crumbs={[{ label: "Multi-account access" }, { label: p.title }]} description={p.description} empty={p.empty} emptyText={p.text} />;
}
