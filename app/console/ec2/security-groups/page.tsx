import { NetworkResourcePage } from "@/components/vpc/NetworkResourcePage";
import { NETWORK_SPECS } from "@/lib/network-specs";

export const metadata = { title: NETWORK_SPECS["sg"].label };

/** Same resources as the VPC console's page, shown inside the EC2 console. */
export default async function Page({ searchParams }: { searchParams: Promise<{ vpc?: string | string[] }> }) {
  const { vpc } = await searchParams;
  return <NetworkResourcePage type="sg" frame="ec2" vpcFilter={typeof vpc === "string" ? vpc : undefined} />;
}
