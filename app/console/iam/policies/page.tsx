import { PoliciesList } from "@/components/iam/Policies";

export const metadata = { title: "Policies" };

export default async function Page({ searchParams }: PageProps<"/console/iam/policies">) {
  const { created } = await searchParams;
  return <PoliciesList created={typeof created === "string" ? created : undefined} />;
}
