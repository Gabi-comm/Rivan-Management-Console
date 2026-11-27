import { Suspense } from "react";
import { VpcShell } from "@/components/vpc/VpcShell";
import { recordVisit } from "@/lib/console-data";
import { requireAccount } from "@/lib/session";
import { parentRegion } from "@/lib/vpc-plan";
import { listResources } from "@/lib/vpc-store";

export default async function VpcLayout({ children }: LayoutProps<"/console/vpc">) {
  const account = await requireAccount();
  recordVisit(account.id, "vpc");
  const vpcs = listResources(account.id, parentRegion(account.region), "vpc").map((v) => ({ id: v.id, name: v.name }));
  return (
    <Suspense>
      <VpcShell vpcs={vpcs}>{children}</VpcShell>
    </Suspense>
  );
}
