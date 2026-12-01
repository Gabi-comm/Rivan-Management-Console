import { InfoLink } from "@/components/console/InfoLink";
import Link from "next/link";
import { Breadcrumbs, CopyButton } from "@/components/vpc/ui";
import { btnPrimary } from "@/components/vpc/styles";
import { AMIS } from "@/lib/ec2-catalog";
import { requireAccount } from "@/lib/session";

export const metadata = { title: "AMI Catalog" };

export default async function AmiCatalogPage() {
  await requireAccount();

  return (
    <div>
      <Breadcrumbs items={[{ label: "EC2", href: "/console/ec2" }, { label: "AMI Catalog" }]} />
      <div className="px-4 pb-10 pt-4 sm:px-6">
        <div className="mb-4">
          <h1 className="text-2xl font-bold">
            AMI Catalog <InfoLink topic="ami-catalog" />
          </h1>
          <p className="mt-1 text-sm text-[#414d5c]">
            Quick Start Amazon Machine Images (AMIs) pre-configured for the Rivan Console lab.
          </p>
        </div>

        <div className="grid gap-4 md:grid-cols-2">
          {AMIS.map((ami) => (
            <section
              key={ami.id}
              className="flex flex-col justify-between rounded-2xl border border-line bg-white p-5 shadow-sm"
            >
              <div>
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <h2 className="text-lg font-bold text-[#0f141a]">{ami.name}</h2>
                  {ami.freeTier && (
                    <span className="rounded bg-[#e6f4ea] px-2 py-0.5 text-xs font-bold text-[#00802f]">
                      Free tier eligible
                    </span>
                  )}
                </div>
                <p className="mt-1 text-sm text-[#414d5c]">{ami.description}</p>

                <dl className="mt-4 grid grid-cols-2 gap-x-4 gap-y-2 border-t border-line pt-3 text-xs">
                  <div>
                    <dt className="font-bold text-[#414d5c]">AMI ID</dt>
                    <dd className="mt-0.5 inline-flex items-center gap-1.5 font-mono">
                      <CopyButton value={ami.id} label="" />
                      {ami.id}
                    </dd>
                  </div>
                  <div>
                    <dt className="font-bold text-[#414d5c]">Platform</dt>
                    <dd className="mt-0.5">{ami.platform}</dd>
                  </div>
                  <div>
                    <dt className="font-bold text-[#414d5c]">Architecture</dt>
                    <dd className="mt-0.5 font-mono">{ami.architecture}</dd>
                  </div>
                  <div>
                    <dt className="font-bold text-[#414d5c]">Default user</dt>
                    <dd className="mt-0.5 font-mono">{ami.defaultUser}</dd>
                  </div>
                  <div>
                    <dt className="font-bold text-[#414d5c]">Root device</dt>
                    <dd className="mt-0.5 font-mono">{ami.rootDevice}</dd>
                  </div>
                  <div>
                    <dt className="font-bold text-[#414d5c]">Minimum volume size</dt>
                    <dd className="mt-0.5">{ami.minVolumeGiB} GiB</dd>
                  </div>
                </dl>
              </div>

              <div className="mt-5 flex justify-end border-t border-line pt-4">
                <Link
                  href={`/console/ec2/instances/launch?ami=${encodeURIComponent(ami.id)}`}
                  className={btnPrimary}
                >
                  Launch instance with AMI
                </Link>
              </div>
            </section>
          ))}
        </div>
      </div>
    </div>
  );
}
