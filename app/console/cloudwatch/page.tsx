import { CloudWatchOverview } from "@/components/cloudwatch/CloudWatchOverview";
import { recordVisit } from "@/lib/console-data";
import { requireAccount } from "@/lib/session";

export const metadata = { title: "CloudWatch" };

export default async function CloudWatchPage() {
  const account = await requireAccount();
  recordVisit(account.id, "cloudwatch");
  return <CloudWatchOverview />;
}
