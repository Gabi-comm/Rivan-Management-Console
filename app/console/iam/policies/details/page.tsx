import { PolicyDetails } from "@/components/iam/Policies";
import { requireAccount } from "@/lib/session";

export const metadata = { title: "Policy details" };

export default async function Page({ searchParams }: PageProps<"/console/iam/policies/details">) {
  const account = await requireAccount();
  const { arn, tab } = await searchParams;
  return <PolicyDetails key={String(arn)} arn={String(arn ?? "")} accountId={account.accountId} initialTab={typeof tab === "string" ? tab : "permissions"} />;
}
