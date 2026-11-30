import { DatabaseInsights } from "@/components/cloudwatch/DatabaseInsights";
import { recordVisit } from "@/lib/console-data";
import { requireAccount } from "@/lib/session";

export const metadata = { title: "Database Insights" };

export default async function DatabaseInsightsPage() {
  const account = await requireAccount();
  recordVisit(account.id, "cloudwatch");
  return <DatabaseInsights />;
}
