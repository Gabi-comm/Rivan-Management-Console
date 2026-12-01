import { CreatePolicy } from "@/components/iam/Policies";
import { requireAccount } from "@/lib/session";

export const metadata = { title: "Create policy" };

export default async function Page() {
  const account = await requireAccount();
  return <CreatePolicy accountId={account.accountId} />;
}
