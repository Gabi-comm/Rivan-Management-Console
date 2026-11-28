import { SecurityCredentials } from "@/components/console/SecurityCredentials";
import { Breadcrumbs } from "@/components/vpc/ui";
import { headers } from "next/headers";
import { requireAccount } from "@/lib/session";

export const metadata = { title: "Security credentials" };

export default async function SecurityCredentialsPage() {
  const account = await requireAccount();
  // The S3 REST endpoint is the same VM host on port 9000 (path-style, plain HTTP like the console).
  const host = (await headers()).get("host") ?? "<vm-ip>";
  const hostname = host.startsWith("[") ? host.slice(0, host.indexOf("]") + 1) : host.split(":")[0];
  const endpoint = process.env.S3_PUBLIC_ENDPOINT || `http://${hostname}:9000`;
  return (
    <div>
      <Breadcrumbs items={[{ label: "IAM" }, { label: "Security credentials" }]} />
      <SecurityCredentials accountId={account.accountId} region={account.region} endpoint={endpoint} />
    </div>
  );
}
