export type Region = { code: string; name: string; group: string };
export type LocalZone = { code: string; name: string; parent: string };

export const REGIONS: Region[] = [
  { group: "United States", name: "N. Virginia", code: "us-east-1" },
  { group: "United States", name: "Ohio", code: "us-east-2" },
  { group: "United States", name: "N. California", code: "us-west-1" },
  { group: "United States", name: "Oregon", code: "us-west-2" },
  { group: "Asia Pacific", name: "Mumbai", code: "ap-south-1" },
  { group: "Asia Pacific", name: "Osaka", code: "ap-northeast-3" },
  { group: "Asia Pacific", name: "Seoul", code: "ap-northeast-2" },
  { group: "Asia Pacific", name: "Singapore", code: "ap-southeast-1" },
  { group: "Asia Pacific", name: "Sydney", code: "ap-southeast-2" },
  { group: "Asia Pacific", name: "Tokyo", code: "ap-northeast-1" },
  { group: "Canada", name: "Central", code: "ca-central-1" },
  { group: "Europe", name: "Frankfurt", code: "eu-central-1" },
  { group: "Europe", name: "Ireland", code: "eu-west-1" },
  { group: "Europe", name: "London", code: "eu-west-2" },
  { group: "Europe", name: "Paris", code: "eu-west-3" },
  { group: "Europe", name: "Stockholm", code: "eu-north-1" },
  { group: "South America", name: "São Paulo", code: "sa-east-1" },
];

export const LOCAL_ZONES: LocalZone[] = [
  { code: "us-east-1-bos-1a", name: "Boston", parent: "us-east-1" },
  { code: "us-east-1-mia-1a", name: "Miami", parent: "us-east-1" },
  { code: "us-west-2-lax-1a", name: "Los Angeles", parent: "us-west-2" },
  { code: "us-west-2-den-1a", name: "Denver", parent: "us-west-2" },
  { code: "ap-southeast-1-mnl-1a", name: "Manila", parent: "ap-southeast-1" },
  { code: "ap-southeast-1-bkk-1a", name: "Bangkok", parent: "ap-southeast-1" },
  { code: "ap-northeast-1-tpe-1a", name: "Taipei", parent: "ap-northeast-1" },
  { code: "ap-south-1-del-1a", name: "Delhi", parent: "ap-south-1" },
  { code: "ap-southeast-2-per-1a", name: "Perth", parent: "ap-southeast-2" },
  { code: "eu-central-1-ham-1a", name: "Hamburg", parent: "eu-central-1" },
  { code: "eu-north-1-cph-1a", name: "Copenhagen", parent: "eu-north-1" },
];

export const DEFAULT_REGION = "ap-southeast-1";

export function isValidLocation(code: string): boolean {
  return REGIONS.some((r) => r.code === code) || LOCAL_ZONES.some((z) => z.code === code);
}

/** Header label, e.g. "Asia Pacific (Singapore)" or "Manila Local Zone". */
export function locationLabel(code: string): string {
  const r = REGIONS.find((x) => x.code === code);
  if (r) return `${r.group} (${r.name})`;
  const z = LOCAL_ZONES.find((x) => x.code === code);
  if (z) return `${z.name} (Local Zone)`;
  return code;
}
