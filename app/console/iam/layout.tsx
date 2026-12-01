import { Suspense } from "react";
import { IamShell } from "@/components/iam/IamShell";
import { recordVisit } from "@/lib/console-data";
import { requireAccount } from "@/lib/session";

export const metadata = { title: { template: "%s | IAM | Rivan Console", default: "IAM | Rivan Console" } };

export default async function IamLayout({ children }: LayoutProps<"/console/iam">) {
  const account = await requireAccount();
  recordVisit(account.id, "iam");
  return (
    <Suspense>
      <IamShell>{children}</IamShell>
    </Suspense>
  );
}
