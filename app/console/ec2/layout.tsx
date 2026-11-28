import { Suspense } from "react";
import { Ec2Shell } from "@/components/ec2/Ec2Shell";
import { recordVisit } from "@/lib/console-data";
import { requireAccount } from "@/lib/session";

export default async function Ec2Layout({ children }: LayoutProps<"/console/ec2">) {
  const account = await requireAccount();
  recordVisit(account.id, "ec2");
  return (
    <Suspense>
      <Ec2Shell>{children}</Ec2Shell>
    </Suspense>
  );
}
