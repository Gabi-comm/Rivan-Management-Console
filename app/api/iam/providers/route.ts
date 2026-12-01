import { body, iamRoute } from "@/lib/iam-api";
import { createProvider, deleteProvider, listProviders } from "@/lib/iam-store";

export const runtime = "nodejs";

export async function GET() {
  return iamRoute((a) => ({ providers: listProviders(a) }));
}

export async function POST(req: Request) {
  return iamRoute(async (a) => createProvider(a, (await body(req)) as Parameters<typeof createProvider>[1]), 201);
}

export async function DELETE(req: Request) {
  return iamRoute((a) => deleteProvider(a, new URL(req.url).searchParams.get("name") ?? ""));
}
