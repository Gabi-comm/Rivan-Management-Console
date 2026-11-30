import { Suspense } from "react";
import { RdsShell } from "@/components/rds/RdsShell";
import { recordVisit } from "@/lib/console-data";
import { recommendationsFor } from "@/lib/rds";
import { requireAccount } from "@/lib/session";
import { parentRegion } from "@/lib/vpc-plan";

export default async function RdsLayout({ children }: LayoutProps<"/console/rds">) {
  const account = await requireAccount();
  recordVisit(account.id, "rds");
  const recommendations = recommendationsFor(account.id, parentRegion(account.region)).length;
  return (
    <Suspense>
      <RdsShell recommendations={recommendations}>{children}</RdsShell>
    </Suspense>
  );
}
