import { RoleDetails } from "@/components/iam/Roles";
import { requireAccount } from "@/lib/session";

export async function generateMetadata({ params }: PageProps<"/console/iam/roles/[name]">) {
  const { name } = await params;
  return { title: decodeURIComponent(name) };
}

export default async function Page({ params }: PageProps<"/console/iam/roles/[name]">) {
  const account = await requireAccount();
  const { name } = await params;
  const decoded = decodeURIComponent(name);
  return <RoleDetails key={decoded} name={decoded} accountId={account.accountId} />;
}
