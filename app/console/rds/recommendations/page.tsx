import Link from "next/link";
import { RdsPage } from "@/components/rds/RdsStaticPages";
import { recommendationsFor, syncInstances } from "@/lib/rds";
import { requireAccount } from "@/lib/session";
import { parentRegion } from "@/lib/vpc-plan";

export const metadata = { title: "Recommendations" };

const COLOR = { High: "text-[#db0000]", Medium: "text-[#8a4b00]", Low: "text-[#414d5c]" };

export default async function RecommendationsPage() {
  const account = await requireAccount();
  const region = parentRegion(account.region);
  await syncInstances(account, region);
  const recs = recommendationsFor(account.id, region);
  return (
    <RdsPage crumb="Recommendations">
      <section className="rounded-2xl border border-line bg-white px-5 py-4 shadow-sm">
        <h1 className="text-xl font-bold">Recommendations <span className="font-normal text-muted">({recs.length})</span></h1>
        <p className="mt-0.5 text-sm text-[#414d5c]">Checks of your DB instances against good practice for backups, security and settings.</p>
        <div className="mt-3 overflow-x-auto">
          <table className="w-full min-w-[720px] text-sm">
            <thead>
              <tr className="border-b border-[#c6c6cd] text-left">
                {["Severity", "Recommendation", "DB instance", "Details", ""].map((c) => <th key={c} className="px-3 py-2 font-bold">{c}</th>)}
              </tr>
            </thead>
            <tbody>
              {recs.map((r, i) => (
                <tr key={i} className="border-b border-line last:border-0">
                  <td className={`px-3 py-2 font-bold ${COLOR[r.severity]}`}>{r.severity}</td>
                  <td className="px-3 py-2 font-semibold">{r.title}</td>
                  <td className="px-3 py-2"><Link href={`/console/rds/databases/${r.id}`} className="text-link underline">{r.instance}</Link></td>
                  <td className="px-3 py-2">{r.detail}</td>
                  <td className="px-3 py-2">
                    <Link href={`/console/rds/databases/${r.id}/modify`} className="whitespace-nowrap font-bold text-link hover:underline">Apply</Link>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {recs.length === 0 && <p className="py-8 text-center text-sm font-bold">No recommendations. Your databases follow the checks.</p>}
        </div>
      </section>
    </RdsPage>
  );
}
