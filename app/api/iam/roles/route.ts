import { body, iamRoute } from "@/lib/iam-api";
import { createRole, listRoles } from "@/lib/iam-store";

export const runtime = "nodejs";

export async function GET() {
  return iamRoute((a) => ({ roles: listRoles(a) }));
}

export async function POST(req: Request) {
  return iamRoute(async (a) => createRole(a, (await body(req)) as Parameters<typeof createRole>[1]), 201);
}
