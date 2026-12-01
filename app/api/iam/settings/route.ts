import { body, iamRoute } from "@/lib/iam-api";
import { getSettings, updateSettings } from "@/lib/iam-store";

export const runtime = "nodejs";

export async function GET() {
  return iamRoute((a) => getSettings(a));
}

export async function PATCH(req: Request) {
  return iamRoute(async (a) => updateSettings(a, await body(req)));
}
