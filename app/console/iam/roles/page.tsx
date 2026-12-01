import { RolesList } from "@/components/iam/Roles";

export const metadata = { title: "Roles" };

export default async function Page({ searchParams }: PageProps<"/console/iam/roles">) {
  const { created } = await searchParams;
  return <RolesList created={typeof created === "string" ? created : undefined} />;
}
