import { NetworkResourcePage } from "@/components/vpc/NetworkResourcePage";
import { NETWORK_SPECS } from "@/lib/network-specs";

export const metadata = { title: NETWORK_SPECS["mirror-session"].label };

export default async function Page({ searchParams }: { searchParams: Promise<{ vpc?: string | string[] }> }) {
  const { vpc } = await searchParams;
  return <NetworkResourcePage type="mirror-session" vpcFilter={typeof vpc === "string" ? vpc : undefined} />;
}
