import { GroupsList } from "@/components/iam/Groups";

export const metadata = { title: "User groups" };

export default async function Page({ searchParams }: PageProps<"/console/iam/groups">) {
  const { created } = await searchParams;
  return <GroupsList created={typeof created === "string" ? created : undefined} />;
}
