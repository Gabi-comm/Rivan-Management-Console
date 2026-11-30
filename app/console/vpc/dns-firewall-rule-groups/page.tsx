import { NetworkResourcePage } from "@/components/vpc/NetworkResourcePage";

export const metadata = { title: "DNS Firewall rule groups" };

type Search = { vpc?: string | string[]; list?: string | string[]; create?: string | string[] };

export default async function Page({ searchParams }: { searchParams: Promise<Search> }) {
  const { vpc, list, create } = await searchParams;
  return (
    <NetworkResourcePage
      type="dns-rule-group"
      vpcFilter={typeof vpc === "string" ? vpc : undefined}
      showList={list === "1" || create === "1"}
    />
  );
}
