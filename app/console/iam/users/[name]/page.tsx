import { UserDetails } from "@/components/iam/Users";
import { requireAccount } from "@/lib/session";

export async function generateMetadata({ params }: PageProps<"/console/iam/users/[name]">) {
  const { name } = await params;
  return { title: decodeURIComponent(name) };
}

export default async function Page({ params }: PageProps<"/console/iam/users/[name]">) {
  const account = await requireAccount();
  const { name } = await params;
  const decoded = decodeURIComponent(name);
  return <UserDetails key={decoded} name={decoded} accountId={account.accountId} />;
}
