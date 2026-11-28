import { NetworkResourcePage } from "@/components/vpc/NetworkResourcePage";
import { NETWORK_SPECS } from "@/lib/network-specs";

export const metadata = { title: NETWORK_SPECS["eip"].label };

/** Same resources as the VPC console's page, shown inside the EC2 console. */
export default async function Page({ searchParams }: { searchParams: Promise<{ vpc?: string | string[] }> }) {
  const { vpc } = await searchParams;
  return <NetworkResourcePage type="eip" frame="ec2" vpcFilter={typeof vpc === "string" ? vpc : undefined} />;
}
