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
      <PageInfo title="Console Home" topic="console-home" />
      <div className="grid gap-5 lg:grid-cols-2">
        <RecentlyVisited visits={visits} />
        <CostAndUsage summary={cost} />
      </div>
    </div>
  );
}
