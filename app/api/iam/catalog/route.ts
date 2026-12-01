import { globalConditionKeys, listServices } from "@/lib/iam-catalog";
import { iamRoute } from "@/lib/iam-api";

export const runtime = "nodejs";

/** Every service in the IAM action catalog (for the policy editor's service picker). */
export async function GET() {
  return iamRoute(() => ({ services: listServices(), globalConditions: globalConditionKeys() }));
}
