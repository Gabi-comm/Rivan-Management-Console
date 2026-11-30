import type { CreateEksAnywhereSubscriptionInput } from "@/components/eks/eks-anywhere-types";
import {
  EksAnywhereError,
  createSubscription,
  listSubscriptions,
} from "@/lib/eks-anywhere-store";
import { getAccount } from "@/lib/session";
import { parentRegion } from "@/lib/vpc-plan";

export async function GET() {
  const account = await getAccount();
  if (!account) {
    return Response.json({ error: "Unauthorized", code: "AccessDeniedException" }, { status: 401 });
  }
  return Response.json(
    { subscriptions: listSubscriptions(account.id) },
    { headers: { "Cache-Control": "no-store" } },
  );
}

export async function POST(req: Request) {
  const account = await getAccount();
  if (!account) {
    return Response.json({ error: "Unauthorized", code: "AccessDeniedException" }, { status: 401 });
  }
  const raw = (await req.json().catch(() => null)) as CreateEksAnywhereSubscriptionInput | null;
  const input = (raw && typeof raw === "object" ? raw : {}) as CreateEksAnywhereSubscriptionInput;
  try {
    const subscription = createSubscription(account, parentRegion(account.region), input);
    return Response.json({ subscription }, { status: 201 });
  } catch (err) {
    if (err instanceof EksAnywhereError) {
      return Response.json(
        { error: err.message, errors: err.errors, code: err.code },
        { status: err.status },
      );
    }
    console.error("[eks-anywhere-create]", err);
    return Response.json(
      { error: "Something went wrong. Try again.", code: "ServerException" },
      { status: 500 },
    );
  }
}
