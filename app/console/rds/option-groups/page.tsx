import { NetworkResourcePage } from "@/components/vpc/NetworkResourcePage";
import { NETWORK_SPECS } from "@/lib/network-specs";

export const metadata = { title: NETWORK_SPECS["rds-option-group"].label };

export default async function Page() {
  return <NetworkResourcePage type="rds-option-group" />;
}
