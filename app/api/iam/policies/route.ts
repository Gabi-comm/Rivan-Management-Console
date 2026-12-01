import { body, iamRoute } from "@/lib/iam-api";
import { createPolicy, listPolicies } from "@/lib/iam-store";

export const runtime = "nodejs";

export async function GET() {
  return iamRoute((a) => ({ policies: listPolicies(a) }));
}

export async function POST(req: Request) {
  return iamRoute(async (a) => {
    const b = await body(req);
    return createPolicy(a, { name: b.name, description: b.description, document: b.document, path: b.path, tags: b.tags });
  }, 201);
}
