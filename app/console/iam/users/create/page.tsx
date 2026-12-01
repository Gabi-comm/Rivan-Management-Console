import { CreateUser } from "@/components/iam/Users";
import { requireAccount } from "@/lib/session";

export const metadata = { title: "Create user" };

export default async function Page() {
  const account = await requireAccount();
  return <CreateUser accountId={account.accountId} />;
}
