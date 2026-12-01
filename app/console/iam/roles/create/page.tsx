import { CreateRole } from "@/components/iam/Roles";
import { requireAccount } from "@/lib/session";

export const metadata = { title: "Create role" };

export default async function Page() {
  const account = await requireAccount();
  return <CreateRole accountId={account.accountId} />;
}
