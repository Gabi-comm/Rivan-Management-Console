import Link from "next/link";
import { Breadcrumbs } from "@/components/vpc/ui";
import { EncryptionControls } from "@/components/vpc/EncryptionControls";
import { VpcList } from "@/components/vpc/VpcList";
import { requireAccount } from "@/lib/session";
import { bucketNamesForAccount } from "@/lib/s3-store";
import { parentRegion } from "@/lib/vpc-plan";
import { listResources, namesById } from "@/lib/vpc-store";
import { listVpcViews } from "@/lib/vpc-views";

export const metadata = { title: "Your VPCs" };

export default async function YourVpcsPage({ searchParams }: PageProps<"/console/vpc/vpcs">) {
  const sp = await searchParams;
  const tab = sp.tab === "encryption" ? "encryption" : "vpcs";
  const filterVpc = typeof sp.vpc === "string" ? sp.vpc : undefined;
  const account = await requireAccount();
  const region = parentRegion(account.region);
  const vpcs = listVpcViews(account.id, region);
  const s3Buckets = bucketNamesForAccount(account);

  return (
    <div>
      <Breadcrumbs items={[{ label: "VPC", href: "/console/vpc" }, { label: "Your VPCs" }]} />
      <div className="px-4 pt-3 sm:px-6">
        <h1 className="text-2xl font-bold">Your VPCs</h1>
        <div role="tablist" className="mt-3 flex border-b border-[#c6c6cd]">
          {[
            ["vpcs", "VPCs", "/console/vpc/vpcs"],
            ["encryption", "VPC encryption controls", "/console/vpc/vpcs?tab=encryption"],
          ].map(([id, label, href], i) => (
            <div key={id} className="flex items-center">
              {i > 0 && <span className="h-5 w-px bg-[#c6c6cd]" />}
              <Link
                href={href}
                role="tab"
                aria-selected={tab === id}
                className={`whitespace-nowrap border-b-[3px] px-5 pb-2 pt-2.5 text-sm font-bold ${
                  tab === id ? "border-link text-link" : "border-transparent hover:text-link"
                }`}
              >
                {label}
              </Link>
            </div>
          ))}
        </div>
      </div>
      <div className="mt-4">
        {tab === "vpcs" ? (
          <VpcList key={filterVpc ?? "all"} vpcs={vpcs} filterVpc={filterVpc} s3Buckets={s3Buckets} />
        ) : (
          <EncryptionTab accountUuid={account.id} region={region} vpcs={vpcs.map((v) => ({ id: v.id, name: v.name, hasControl: !!v.encryptionControlId }))} />
        )}
      </div>
    </div>
  );
}

function EncryptionTab({
  accountUuid,
  region,
  vpcs,
}: {
  accountUuid: string;
  region: string;
  vpcs: { id: string; name: string; hasControl: boolean }[];
}) {
  const names = namesById(accountUuid);
  const controls = listResources(accountUuid, region, "encryption-control").map((c) => ({
    id: c.id,
    name: c.name,
    vpcId: c.vpcId ?? "",
    vpcName: names.get(c.vpcId ?? "") ?? "",
    mode: String(c.data.mode),
    state: c.state,
    exclusions: String(c.data.exclusions ?? "None"),
  }));
  return <EncryptionControls controls={controls} vpcs={vpcs} />;
}
