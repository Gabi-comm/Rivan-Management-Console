import { CloudWatchOverview } from "@/components/cloudwatch/CloudWatchOverview";
import { recordVisit } from "@/lib/console-data";
import { s3Metrics } from "@/lib/s3-store";
import { requireAccount } from "@/lib/session";

export const metadata = { title: "CloudWatch" };

export default async function CloudWatchPage() {
  const account = await requireAccount();
  recordVisit(account.id, "cloudwatch");
  const s3 = s3Metrics(account);
  return <CloudWatchOverview s3Metrics={s3} />;
}
