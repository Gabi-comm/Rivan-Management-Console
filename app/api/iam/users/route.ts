import { body, iamRoute } from "@/lib/iam-api";
import { createUser, listUsers } from "@/lib/iam-store";

export const runtime = "nodejs";

export async function GET() {
  return iamRoute((a) => ({ users: listUsers(a) }));
}

export async function POST(req: Request) {
  return iamRoute(async (a) => createUser(a, (await body(req)) as Parameters<typeof createUser>[1]), 201);
}
