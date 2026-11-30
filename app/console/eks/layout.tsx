import { Suspense, type ReactNode } from "react";
import { EksShell } from "@/components/eks/EksShell";
import { recordVisit } from "@/lib/console-data";
import { requireAccount } from "@/lib/session";

export default async function EksLayout({ children }: { children: ReactNode }) {
  const account = await requireAccount();
  recordVisit(account.id, "eks");
  return (
    <Suspense>
      <EksShell>{children}</EksShell>
    </Suspense>
  );
}
