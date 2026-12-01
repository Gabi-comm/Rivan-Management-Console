import { iamRoute } from "@/lib/iam-api";
import { listInstanceProfiles } from "@/lib/iam-store";

export const runtime = "nodejs";

export async function GET() {
  return iamRoute((a) => ({ profiles: listInstanceProfiles(a) }));
}
