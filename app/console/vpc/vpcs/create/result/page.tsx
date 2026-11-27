import { notFound } from "next/navigation";
import { Breadcrumbs } from "@/components/vpc/ui";
import { WorkflowResult, type Step } from "@/components/vpc/WorkflowResult";
import { requireAccount } from "@/lib/session";
import { getResource, type WorkflowStep } from "@/lib/vpc-store";

export const metadata = { title: "Create VPC workflow" };

const LIST_FOR: Record<string, string> = {
  subnet: "subnets",
  rtb: "route-tables",
  igw: "internet-gateways",
  nat: "nat-gateways",
  eipalloc: "elastic-ips",
  vpce: "endpoints",
};

export default async function WorkflowPage({ searchParams }: PageProps<"/console/vpc/vpcs/create/result">) {
  const { vpcId } = await searchParams;
  if (typeof vpcId !== "string") notFound();
  const account = await requireAccount();
  const vpc = getResource(account.id, vpcId);
  if (!vpc || vpc.type !== "vpc") notFound();

  const steps: Step[] = ((vpc.data.workflow as WorkflowStep[]) ?? [{ label: "Create VPC", resourceId: vpc.id }]).map((s) => {
    if (!s.resourceId) return s;
    const prefix = s.resourceId.split("-")[0];
    const href =
      prefix === "vpc"
        ? `/console/vpc/vpcs/${s.resourceId}`
        : prefix === "vpcec"
          ? "/console/vpc/vpcs?tab=encryption"
          : LIST_FOR[prefix]
            ? `/console/vpc/${LIST_FOR[prefix]}?vpc=${vpc.id}`
            : undefined;
    return { ...s, href };
  });

  return (
    <div>
      <Breadcrumbs
        items={[
          { label: "VPC", href: "/console/vpc" },
          { label: "Your VPCs", href: "/console/vpc/vpcs" },
          { label: "Create VPC", href: "/console/vpc/vpcs/create" },
          { label: "Create VPC resources" },
        ]}
      />
      <WorkflowResult vpcId={vpc.id} steps={steps} />
    </div>
  );
}
