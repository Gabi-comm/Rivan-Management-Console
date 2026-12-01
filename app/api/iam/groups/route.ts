import { body, iamRoute } from "@/lib/iam-api";
import { createGroup, listGroups } from "@/lib/iam-store";

export const runtime = "nodejs";

export async function GET() {
  return iamRoute((a) => ({ groups: listGroups(a) }));
}

export async function POST(req: Request) {
  return iamRoute(async (a) => createGroup(a, (await body(req)) as Parameters<typeof createGroup>[1]), 201);
}
