import { GroupDetails } from "@/components/iam/Groups";
import { requireAccount } from "@/lib/session";

export async function generateMetadata({ params }: PageProps<"/console/iam/groups/[name]">) {
  const { name } = await params;
  return { title: decodeURIComponent(name) };
}

export default async function Page({ params }: PageProps<"/console/iam/groups/[name]">) {
  const account = await requireAccount();
  const { name } = await params;
  const decoded = decodeURIComponent(name);
  return <GroupDetails key={decoded} name={decoded} accountId={account.accountId} />;
}
