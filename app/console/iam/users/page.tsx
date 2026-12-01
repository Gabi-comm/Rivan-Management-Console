import { UsersList } from "@/components/iam/Users";

export const metadata = { title: "Users" };

export default async function Page({ searchParams }: PageProps<"/console/iam/users">) {
  const { created } = await searchParams;
  return <UsersList created={typeof created === "string" ? created : undefined} />;
}
