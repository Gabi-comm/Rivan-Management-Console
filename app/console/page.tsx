import type { Metadata } from "next";
import { CostAndUsage } from "@/components/console/CostAndUsage";
import { PageInfo } from "@/components/console/PageInfo";
import { RecentlyVisited } from "@/components/console/RecentlyVisited";
import { getCostSummary, recentVisits } from "@/lib/console-data";
import { requireAccount } from "@/lib/session";

export const metadata: Metadata = { title: "Console Home" };

export default async function ConsoleHome() {
  const account = await requireAccount();
  const visits = recentVisits(account.id);
  const cost = getCostSummary(account.id);

  return (
    <div className="mx-auto max-w-[1400px] px-4 py-6 sm:px-6">
      <PageInfo title="Console Home">
        Your starting point: services you used recently and what your lab resources cost. Pick a service from the
        search bar (Alt+S) or the services menu. Resources live in the Region shown at the top right.
      </PageInfo>
      <div className="grid gap-5 lg:grid-cols-2">
        <RecentlyVisited visits={visits} />
        <CostAndUsage summary={cost} />
      </div>
    </div>
  );
}
