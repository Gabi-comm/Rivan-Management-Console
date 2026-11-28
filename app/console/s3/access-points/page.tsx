import { AccessPointsClient } from "@/components/s3/AccessPointsClient";
import { Breadcrumbs } from "@/components/vpc/ui";
import { REGIONS } from "@/lib/regions";
import { bucketNamesForAccount } from "@/lib/s3-store";
import { requireAccount } from "@/lib/session";
import { parentRegion } from "@/lib/vpc-plan";
import { listResources } from "@/lib/vpc-store";

export const metadata = { title: "Access Points — Amazon S3" };

export default async function AccessPointsPage({
  searchParams,
}: PageProps<"/console/s3/access-points">) {
  const sp = await searchParams;
  const account = await requireAccount();
  const buckets = bucketNamesForAccount(account);
  const defaultRegion = parentRegion(account.region);
  const vpcs = REGIONS.flatMap((r) =>
    listResources(account.id, r.code, "vpc").map((v) => ({
      id: v.id,
      name: v.name,
      region: v.region,
    })),
  );

  return (
    <div>
      <Breadcrumbs
        items={[
          { label: "Amazon S3", href: "/console/s3" },
          { label: "Access Points" },
        ]}
      />
      <AccessPointsClient
        buckets={buckets}
        vpcs={vpcs}
        accountId={account.accountId}
        defaultRegion={defaultRegion}
        autoCreate={sp.create === "1"}
      />
    </div>
  );
}
