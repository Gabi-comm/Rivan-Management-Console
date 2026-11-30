import { headers } from "next/headers";
import { Breadcrumbs } from "@/components/vpc/ui";
import { EksDashboard, type EksVersionSupportRow } from "@/components/eks/EksDashboard";
import { getCostSummary } from "@/lib/console-data";
import { EKS_ADDONS, EKS_DEFAULT_VERSION, EKS_VERSIONS, versionInfo } from "@/lib/eks-catalog";
import { getAvailability, getLimits, listClusters, listNodeGroups } from "@/lib/eks-store";
import { REGIONS } from "@/lib/regions";
import { requireAccount } from "@/lib/session";
import { parentRegion } from "@/lib/vpc-plan";

export const metadata = { title: "Amazon EKS dashboard" };

/** Known AWS EKS support dates; other versions derive deterministically (+4 months per minor). */
const KNOWN_SUPPORT_DATES: Record<string, { standardEnd: string; extendedEnd: string }> = {
  "1.31": { standardEnd: "Nov 26, 2025", extendedEnd: "Nov 26, 2026" },
  "1.32": { standardEnd: "Mar 23, 2026", extendedEnd: "Mar 23, 2027" },
  "1.33": { standardEnd: "Jul 12, 2026", extendedEnd: "Jul 12, 2027" },
};

function supportDatesFor(version: string): { standardEnd: string; extendedEnd: string } {
  const known = KNOWN_SUPPORT_DATES[version];
  if (known) return known;
  const match = /^1\.(\d+)$/.exec(version);
  const minor = match ? Number(match[1]) : 33;
  const offsetMonths = (minor - 31) * 4;
  const baseStandard = new Date(Date.UTC(2025, 10, 26));
  baseStandard.setUTCMonth(baseStandard.getUTCMonth() + offsetMonths);
  const baseExtended = new Date(baseStandard.getTime());
  baseExtended.setUTCFullYear(baseExtended.getUTCFullYear() + 1);
  const fmt = new Intl.DateTimeFormat("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
    timeZone: "UTC",
  });
  return {
    standardEnd: fmt.format(baseStandard),
    extendedEnd: fmt.format(baseExtended),
  };
}

export default async function EksDashboardPage() {
  const account = await requireAccount();
  const region = parentRegion(account.region);
  const h = await headers();
  const publicHost =
    process.env.EKS_PUBLIC_HOST ||
    process.env.RDS_PUBLIC_HOST ||
    (h.get("x-forwarded-host") ?? h.get("host") ?? "localhost")
      .split(",")[0]
      .trim()
      .replace(/:\d+$/, "");

  const [clusters, availability] = await Promise.all([
    listClusters(account, region, { publicHost }),
    getAvailability(),
  ]);

  const nodeGroupLists = await Promise.all(
    clusters.map((c) => listNodeGroups(account, region, c.name).catch(() => [])),
  );
  const nodeGroups = nodeGroupLists.flat();

  const limits = getLimits(account.id);
  const catalogVersions = versionInfo(region);
  const latestVersion = EKS_VERSIONS.at(-1)?.version ?? EKS_DEFAULT_VERSION;

  const versions: EksVersionSupportRow[] = catalogVersions.map((v) => {
    const dates = supportDatesFor(v.version);
    return {
      version: v.version,
      supportType: v.supportType,
      hourlyRate: v.hourlyRate,
      isDefault: v.default,
      standardSupportEnd: dates.standardEnd,
      extendedSupportEnd: dates.extendedEnd,
      clusterCount: clusters.filter((c) => c.version === v.version).length,
    };
  });

  const reg = REGIONS.find((r) => r.code === region);
  const regionName = reg ? `${reg.group} (${reg.name})` : region;

  const cost = getCostSummary(account.id);
  const costBars = cost.history.map((b) => ({
    label: b.label,
    v: Number(b["Elastic Kubernetes Service"] ?? 0),
  }));

  return (
    <div>
      <Breadcrumbs items={[{ label: "EKS", href: "/console/eks" }, { label: "Dashboard" }]} />
      <EksDashboard
        region={region}
        regionName={regionName}
        clusters={clusters}
        nodeGroups={nodeGroups}
        versions={versions}
        latestVersion={latestVersion}
        addonCatalog={EKS_ADDONS}
        limits={limits}
        availability={availability}
        costBars={costBars}
      />
    </div>
  );
}
